// Animated OpenUSD export (openflow3d/usd): frame k must hold exactly what the
// engine and the view's own code give at t = start + k / fps; loads hidden
// before they enter and after they leave; the USDZ zip stored and 64-byte
// aligned; the same bytes every time; and the size limit.
import { Color, Euler, InstancedMesh, Matrix4, Mesh, type Object3D, Quaternion, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { recordStates, scenarioTimeline, type StateSegment } from '../src/core/index.js';
import { Timeline } from '../src/core/timeline.js';
import { defaultRenderers, defaultTheme, materialCache, writeMatrix, type EquipmentVisual } from '../src/three/index.js';
import { floorCheck } from '../src/three/obstacles.js';
import { USDZ_ALIGN, estimateAnimatedUSD, exportAnimatedUSD, exportAnimatedUSDZ, packUSDZ } from '../src/usd/index.js';
import { crc32 } from '../src/usd/zip.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';
import { nums, readUsda, valueAt, type UsdaPrim, type UsdaStage } from './helpers/usda.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync, mkdtempSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

// Each test runs the simulation to its frames: give them room on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const scenario = (f: string) => JSON.parse(readFileSync(new URL(`../examples/scenarios/${f}.json`, import.meta.url), 'utf8'));
const GTP = scenario('goods-to-person'); // an aisle (shuttles, lifts), conveyors, stations
const DC = scenario('distribution-centre'); // a fleet of vehicles, docks, sorter

const loadsAt = (stage: UsdaStage) => [...stage.prims.values()].filter((p) => p.path.startsWith('/World/Loads/'));
const shownAt = (p: UsdaPrim, k: number) => (valueAt(p.attrs.get('visibility'), k) ?? '"inherited"') === '"inherited"';
const tc = (stage: UsdaStage, key: string) => Number(new RegExp(`\\b${key} = ([\\d.]+)`).exec(stage.meta)![1]);

/** Every mesh (and instance) of a visual in world space, keyed and named as the exporter does. */
function partsOf(v: EquipmentVisual): Map<string, { visible: boolean; m: Matrix4 }> {
  const out = new Map<string, { visible: boolean; m: Matrix4 }>();
  let no = 0;
  const visit = (o: Object3D, shown: boolean) => {
    const vis = shown && o.visible;
    if (o instanceof Mesh && (o.geometry.getAttribute('position')?.count ?? 0) >= 3) {
      const base = `${(o.name.split(':').pop() || (o instanceof InstancedMesh ? 'part' : 'mesh')).replace(/[^A-Za-z0-9_]/g, '_')}_${no++}`;
      if (o instanceof InstancedMesh)
        for (let i = 0; i < o.instanceMatrix.count; i++) {
          const m = new Matrix4().multiplyMatrices(o.matrixWorld, o.getMatrixAt(i, new Matrix4()));
          out.set(`${base}_${i}`, { visible: vis && i < o.count && Math.abs(m.determinant()) >= 1e-15, m });
        }
      else out.set(base, { visible: vis, m: o.matrixWorld.clone() });
    }
    for (const ch of o.children) visit(ch, vis);
  };
  visit(v.object, true);
  return out;
}

/** The moving visuals of a fresh run at time t, updated as FlowView does each frame. */
function visualsAt(spec: object, t: number) {
  const tl = scenarioTimeline(spec);
  const ctx = { theme: defaultTheme, material: materialCache(), blocked: floorCheck(tl.sim) };
  const vs: [string, EquipmentVisual][] = [];
  for (const node of tl.sim.nodes)
    for (const r of defaultRenderers) {
      const v = r(node, ctx);
      if (v) {
        if (v.update) vs.push([node.id, v]);
        break;
      }
    }
  const sim = tl.seek(t);
  for (const [id, v] of vs) {
    v.update!(sim.node(id), sim);
    v.object.updateMatrixWorld(true);
  }
  return vs;
}

describe('exportAnimatedUSD: frame-exact', () => {
  const opts = { start: 100, end: 103, fps: 10, precision: 'full' as const };
  const r = exportAnimatedUSD(GTP, opts);
  const stage = readUsda(r.usda);

  it('writes a stage with time codes, fps and the simulation start', () => {
    expect(r.frames).toBe(31);
    expect(r.start).toBe(100);
    expect(r.end).toBe(103);
    expect(tc(stage, 'timeCodesPerSecond')).toBe(10);
    expect(tc(stage, 'framesPerSecond')).toBe(10);
    expect(tc(stage, 'startTimeCode')).toBe(0);
    expect(tc(stage, 'endTimeCode')).toBe(30);
    expect(stage.meta).toContain('double simulationStart = 100');
    expect(stage.meta).toContain('upAxis = "Y"');
    expect(r.loads).toBeGreaterThan(20);
    expect(r.moving).toBeGreaterThan(0);
  });

  it('load poses at frame k are the engine\'s at start + k / fps, exactly, and place the box as the view does', () => {
    for (const k of [0, 7, 19, 30]) {
      const sim = scenarioTimeline(GTP).seek(100 + k / 10);
      const seen = new Set<number>();
      let n = 0;
      sim.forEachLoad((load, pose) => {
        n++;
        const p = stage.prims.get(`/World/Loads/load_${load.id}`)!;
        expect(p, `load ${load.id} at frame ${k}`).toBeDefined();
        expect(shownAt(p, k)).toBe(true);
        seen.add(load.id);
        const t = nums(valueAt(p.attrs.get('xformOp:translate'), k)!);
        expect(t).toEqual([pose.x, pose.y, pose.z]);
        const q = new Quaternion().setFromEuler(new Euler(0, -pose.yaw, pose.pitch, 'YZX'));
        const [w, x, y, z] = nums(valueAt(p.attrs.get('xformOp:orient'), k)!);
        expect([w, x, y, z]).toEqual([q.w, q.x, q.y, q.z]);
        const s = nums(valueAt(p.attrs.get('xformOp:scale'), k)!);
        // translate · orient · scale is the matrix the view's LoadLayer gives the instance.
        const m = new Matrix4().compose(new Vector3(...t), new Quaternion(x, y, z, w), new Vector3(...s));
        expect(m.elements).toEqual(writeMatrix(load, pose, new Matrix4()).elements);
      });
      expect(n).toBeGreaterThan(0);
      // And nothing else is shown.
      for (const p of loadsAt(stage)) if (shownAt(p, k)) expect(seen.has(Number(p.path.split('_').pop()))).toBe(true);
    }
  });

  it('moving parts at frame k are where the renderers put them at start + k / fps', () => {
    for (const k of [0, 13, 30]) {
      let checked = 0;
      for (const [id, v] of visualsAt(GTP, 100 + k / 10)) {
        for (const [name, part] of partsOf(v)) {
          const p = stage.prims.get(`/World/Equipment/${id}/${name}`) ?? stage.prims.get(`/World/Layout/${id}/${name}`);
          if (!part.visible) {
            if (p) expect(shownAt(p, k)).toBe(false);
            continue;
          }
          expect(p, `${id}/${name}`).toBeDefined();
          expect(shownAt(p!, k)).toBe(true);
          const pos = new Vector3();
          const q = new Quaternion();
          const sc = new Vector3();
          part.m.decompose(pos, q, sc);
          expect(nums(valueAt(p!.attrs.get('xformOp:translate'), k)!)).toEqual(pos.toArray());
          expect(nums(valueAt(p!.attrs.get('xformOp:orient'), k)!)).toEqual([q.w, q.x, q.y, q.z]);
          expect(nums(valueAt(p!.attrs.get('xformOp:scale'), k)!)).toEqual(sc.toArray());
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(5);
    }
    // The shuttles and lifts did move.
    const moving = [...stage.prims.values()].filter((p) => p.path.startsWith('/World/Equipment/') && (p.attrs.get('xformOp:translate')?.samples?.size ?? 0) > 2);
    expect(moving.length).toBeGreaterThan(0);
  });

  it('vehicles of a fleet are frame-exact too, and their state colours follow the recorded states', () => {
    // Forklift 1 drives from about 260 s; forklift 2 stands by, and is written all the same.
    const o = { start: 262, end: 272, fps: 5, precision: 'full' as const, states: true, include: ['equipment' as const] };
    const st = readUsda(exportAnimatedUSD(DC, o).usda);
    const fleet = [...st.prims.values()].filter((p) => /\/bodies_\d+_\d+$/.test(p.path));
    expect(fleet).toHaveLength(2);
    // States from a fresh run with a recorder from time 0.
    const tl = scenarioTimeline(DC);
    const rec = recordStates(tl.sim);
    tl.seek(272);
    const segs = rec.log().segments;
    const stateAt = (res: string, t: number) => segs.filter((s: StateSegment) => s.resource === res && s.from <= t + 1e-9).pop()?.state ?? 'idle';
    // The palette (linear RGB, as written): busy, travel, idle, … from the Gantt chart.
    const PALETTE: Record<string, number> = { busy: 0x257de0, blocked: 0xf47230, travel: 0x00b894, starved: 0xf2a600, off: 0xee7fac, idle: 0x6a4ce2, down: 0xec4647 };
    const expected = (state: string) => {
      const c = new Color(PALETTE[state]);
      return `[(${c.r}, ${c.g}, ${c.b})]`;
    };
    const states = new Set<string>();
    for (let k = 0; k <= 50; k += 2) {
      const t = 262 + k / 5;
      for (const [id, v] of visualsAt(DC, t))
        for (const [name, part] of partsOf(v)) {
          if (!name.startsWith('bodies_') || !part.visible) continue;
          const p = st.prims.get(`/World/Equipment/${id}/${name}`)!;
          expect(p).toBeDefined();
          expect(nums(valueAt(p.attrs.get('xformOp:translate'), k)!)).toEqual(new Vector3().setFromMatrixPosition(part.m).toArray());
          const res = JSON.parse(p.attrs.get('openflow3d:resource')!.value!);
          expect(res).toMatch(new RegExp(`^${id}/vehicle/\\d+$`));
          const state = stateAt(res, t);
          states.add(state);
          expect(valueAt(p.attrs.get('primvars:displayColor'), k), `${res} at frame ${k} (${state})`).toBe(expected(state));
        }
    }
    // The stretch has a forklift working and one standing by.
    expect(states.size).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it('with a Timeline as the source it seeks it (backwards too) and gives the same stage', () => {
    const tl = scenarioTimeline(GTP);
    tl.seek(500);
    const again = exportAnimatedUSD(tl as Timeline<unknown>, opts);
    expect(again.usda).toBe(r.usda);
    expect(tl.time).toBeCloseTo(103, 6);
  });
});

describe('exportAnimatedUSD: loads come and go', () => {
  // Pallets arrive by truck and leave on the forklifts and at the sink.
  const r = exportAnimatedUSD(DC, { start: 240, end: 300, fps: 2 });
  const stage = readUsda(r.usda);
  const presence = (k: number) => {
    const ids = new Set<number>();
    scenarioTimeline(DC)
      .seek(240 + k / 2)
      .forEachLoad((l) => ids.add(l.id));
    return ids;
  };

  it('a load is invisible before it enters and after it leaves', () => {
    const first = presence(0);
    const mid = presence(60);
    const last = presence(120);
    const entered = [...mid].filter((id) => !first.has(id));
    const left = [...first].filter((id) => !mid.has(id) && !last.has(id));
    expect(entered.length).toBeGreaterThan(0);
    expect(left.length).toBeGreaterThan(0);
    for (const id of entered) {
      const p = stage.prims.get(`/World/Loads/load_${id}`)!;
      const vis = p.attrs.get('visibility')!;
      expect(vis.samples!.get(0)).toBe('"invisible"');
      expect(shownAt(p, 0)).toBe(false);
      expect(shownAt(p, 60)).toBe(true);
      // It becomes visible on the first frame the engine has it.
      const appear = [...vis.samples!].find(([, v]) => v === '"inherited"')![0];
      expect(presence(appear).has(id)).toBe(true);
      expect(presence(appear - 1).has(id)).toBe(false);
    }
    for (const id of left) {
      const p = stage.prims.get(`/World/Loads/load_${id}`)!;
      expect(shownAt(p, 0)).toBe(true);
      expect(shownAt(p, 120)).toBe(false);
      const gone = [...p.attrs.get('visibility')!.samples!].find(([, v]) => v === '"invisible"')![0];
      expect(presence(gone).has(id)).toBe(false);
      expect(presence(gone - 1).has(id)).toBe(true);
    }
  });

  it('every frame: the visible loads are exactly the loads in the system', () => {
    const loads = loadsAt(stage);
    for (const k of [1, 33, 77, 120]) {
      const shown = new Set(loads.filter((p) => shownAt(p, k)).map((p) => Number(p.path.split('_').pop())));
      expect(shown).toEqual(presence(k));
    }
  });

  it('loads reference one shared box (instanceable) and carry their id, kind and colour', () => {
    const p = loadsAt(stage)[0]!;
    expect(p.meta).toContain('instanceable = true');
    expect(p.meta).toContain('prepend references = </Prototypes/shape0>');
    expect(p.attrs.get('openflow3d:kind')!.value).toMatch(/^"/);
    expect(p.attrs.get('primvars:displayColor')!.samples!.size).toBeGreaterThan(0);
    expect(stage.prims.get('/Prototypes')!.specifier).toBe('class');
    expect(stage.prims.get('/Prototypes/shape0/mesh')!.type).toBe('Mesh');
    // The layout is written once, without time samples.
    const layout = [...stage.prims.values()].filter((x) => x.path.startsWith('/World/Layout/') && x.attrs.has('xformOp:translate'));
    expect(layout.length).toBeGreaterThan(50);
    for (const x of layout) expect(x.attrs.get('xformOp:translate')!.samples).toBeUndefined();
    // Shapes are shared: far fewer prototypes than prims.
    expect(r.prototypes).toBeLessThan((r.loads + r.still + r.moving) / 5);
  });
});

describe('exportAnimatedUSD: options, determinism, size', () => {
  it('same scenario and options, same bytes (usda and usdz)', () => {
    const o = { start: 30, end: 33, fps: 8, states: true };
    expect(exportAnimatedUSD(GTP, o).usda).toBe(exportAnimatedUSD(GTP, o).usda);
    expect(exportAnimatedUSDZ(DC, o)).toEqual(exportAnimatedUSDZ(DC, o));
  });

  it('include picks what is written; precision rounds', () => {
    const loads = exportAnimatedUSD(GTP, { start: 30, end: 31, include: ['loads'], precision: 2 });
    expect(loads.still + loads.moving).toBe(0);
    expect(loads.usda).not.toContain('def Xform "Layout"');
    expect(loads.usda).not.toMatch(/\d\.\d{3}/);
    const eq = exportAnimatedUSD(GTP, { start: 30, end: 31, include: ['equipment'] });
    expect(eq.loads).toBe(0);
    expect(eq.usda).not.toContain('def Xform "Layout"');
    expect(eq.usda).toContain('def Xform "Equipment"');
  });

  it('refuses a file over maxBytes, early when clearly over, and the estimate says so', () => {
    const o = { start: 240, end: 260, fps: 30 };
    const full = exportAnimatedUSD(DC, o);
    const est = estimateAnimatedUSD(DC, o);
    expect(Math.abs(est.bytes - full.bytes) / full.bytes).toBeLessThan(0.1);
    expect(est.overLimit).toBe(false);
    // Clearly over: stops part-way, with how far it got and the size it would have.
    expect(() => exportAnimatedUSD(DC, { ...o, maxBytes: full.bytes * 0.4 })).toThrow(/larger than maxBytes .*at frame \d+ of 601, and the whole file would be about [\d.]+ MiB/);
    // Just over: the finished text is measured exactly.
    expect(() => exportAnimatedUSD(DC, { ...o, maxBytes: full.bytes - 1 })).toThrow(/would be [\d.]+ MiB, larger than maxBytes/);
    expect(estimateAnimatedUSD(DC, { ...o, maxBytes: full.bytes * 0.8 }).overLimit).toBe(true);
    expect(exportAnimatedUSD(DC, { ...o, maxBytes: full.bytes }).usda).toBe(full.usda);
  }, 120_000);

  it('bad options are errors that name the problem', () => {
    expect(() => exportAnimatedUSD(GTP, { fps: 0 })).toThrow(/fps must be a number from 1 to 240/);
    expect(() => exportAnimatedUSD(GTP, { start: 10, end: 5 })).toThrow(/end must be a time in seconds after start/);
    expect(() => exportAnimatedUSD(GTP, { include: ['lods' as never] })).toThrow(/include must be a non-empty list/);
    expect(() => exportAnimatedUSD(GTP, { precision: 13 })).toThrow(/precision must be a whole number/);
    expect(() => exportAnimatedUSD(GTP, { maxBytes: 0 })).toThrow(/maxBytes must be/);
    expect(() => exportAnimatedUSD(GTP, { fsp: 10 } as never)).toThrow(/unknown option "fsp" \(did you mean "fps"\?\)/);
    expect(() => exportAnimatedUSD(GTP, { start: 0, end: 10_000, fps: 240 })).toThrow(/more than 1000000/);
    expect(() => exportAnimatedUSD(null as never)).toThrow(/source must be a scenario/);
    expect(() => exportAnimatedUSD({ version: 1, nodes: 'x' })).toThrow();
    expect(() => exportAnimatedUSD(scenarioTimeline(GTP) as Timeline<unknown>, { seed: 3 })).toThrow(/seed only applies to a scenario/);
  });
});

/** Read a zip's local headers, central directory and end record. */
function readZip(b: Uint8Array) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const end = b.length - 22;
  expect(dv.getUint32(end, true)).toBe(0x06054b50);
  const count = dv.getUint16(end + 10, true);
  let c = dv.getUint32(end + 16, true);
  const out: { name: string; dataAt: number; size: number; crc: number }[] = [];
  for (let i = 0; i < count; i++) {
    expect(dv.getUint32(c, true)).toBe(0x02014b50);
    const nameLen = dv.getUint16(c + 28, true);
    const extra = dv.getUint16(c + 30, true);
    const at = dv.getUint32(c + 42, true);
    const name = new TextDecoder().decode(b.subarray(c + 46, c + 46 + nameLen));
    // The local header agrees.
    expect(dv.getUint32(at, true)).toBe(0x04034b50);
    expect(dv.getUint16(at + 8, true)).toBe(0); // stored, not compressed
    const size = dv.getUint32(at + 18, true);
    expect(dv.getUint32(at + 22, true)).toBe(size);
    expect(dv.getUint32(at + 14, true)).toBe(dv.getUint32(c + 16, true));
    const dataAt = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true);
    // The extra field is whole sub-fields (a 2-byte id and a 2-byte length, then that many bytes).
    const extraEnd = dataAt;
    for (let x = at + 30 + dv.getUint16(at + 26, true); x < extraEnd; x += 4 + dv.getUint16(x + 2, true)) expect(x + 4 + dv.getUint16(x + 2, true)).toBeLessThanOrEqual(extraEnd);
    out.push({ name, dataAt, size, crc: dv.getUint32(at + 14, true) });
    c += 46 + nameLen + extra;
  }
  return out;
}

describe('USDZ packaging', () => {
  it('the animated .usdz holds the stage, stored, 64-byte aligned, with the right CRC', async () => {
    const o = { start: 10, end: 11, fps: 4 };
    const z = exportAnimatedUSDZ(GTP, o);
    const files = readZip(z);
    expect(files.map((f) => f.name)).toEqual(['scene.usda']);
    const f = files[0]!;
    expect(f.dataAt % 64).toBe(0);
    const data = z.subarray(f.dataAt, f.dataAt + f.size);
    expect(crc32(data)).toBe(f.crc);
    expect(new TextDecoder().decode(data)).toBe(exportAnimatedUSD(GTP, o).usda);
    // A standard zip reader reads it too.
    const { unzipSync, strFromU8 } = await import('three/examples/jsm/libs/fflate.module.js');
    expect(strFromU8(unzipSync(z)['scene.usda']!)).toMatch(/^#usda 1\.0/);
  });

  it('passes the structural USDZ check (and usdchecker where it is installed)', async () => {
    const { checkUsdz } = await import('./helpers/usdz-check.js');
    const z = exportAnimatedUSDZ(DC, { start: 262, end: 265, fps: 4, states: true });
    expect(checkUsdz(z)).toEqual([]);
    const { execSync, execFileSync } = await mod('node:child_process');
    let has = false;
    try {
      execSync('which usdchecker', { stdio: 'ignore' });
      has = true;
    } catch {
      /* not installed: the structural check stands in for it */
    }
    if (has) {
      const { writeFileSync } = await mod('node:fs');
      const file = join(mkdtempSync(join(tmpdir(), 'of3d-usd-')), 'film.usdz');
      writeFileSync(file, z);
      expect(execFileSync('usdchecker', [file], { encoding: 'utf8' })).toMatch(/Success/);
    }
  }, 60_000);

  it('every file is aligned whatever the name lengths and sizes (padding of 1 to 3 bytes included)', async () => {
    const { unzipSync } = await import('three/examples/jsm/libs/fflate.module.js');
    const files: [string, Uint8Array][] = [];
    for (let i = 1; i <= 70; i++) files.push([`${'a'.repeat(i)}.png`, new Uint8Array(i * 7).fill(i)]);
    const z = packUSDZ([['scene.usda', '#usda 1.0\n'], ...files]);
    const read = readZip(z);
    expect(read).toHaveLength(71);
    for (const f of read) {
      expect(f.dataAt % USDZ_ALIGN).toBe(0);
      expect(crc32(z.subarray(f.dataAt, f.dataAt + f.size))).toBe(f.crc);
    }
    // The second file's header ends at every offset modulo 64 once, so every padding (0, 1-3 widened, 4-63) occurs.
    for (let n = 0; n < 64; n++) {
      const two = packUSDZ([['scene.usda', 'x'.repeat(n)], ['b.png', new Uint8Array([1, 2, 3])]]);
      const [a, b] = readZip(two);
      expect([a!.dataAt % 64, b!.dataAt % 64]).toEqual([0, 0]);
      expect([...unzipSync(two)['b.png']!]).toEqual([1, 2, 3]);
    }
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('refuses bad files', () => {
    expect(() => packUSDZ([])).toThrow(/non-empty list/);
    expect(() => packUSDZ([['a.png', new Uint8Array(1)]])).toThrow(/first file .* must be \.usda/);
    expect(() => packUSDZ([['scene.usda', ''], ['scene.usda', '']])).toThrow(/given twice/);
    expect(() => packUSDZ([['../x.usda', '']])).toThrow(/relative path/);
    expect(() => packUSDZ([['x.usda', 5 as never]])).toThrow(/string or a Uint8Array/);
  });
});

describe.skipIf(!distFresh())('openflow3d usd --animate', () => {
  const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
  const gtp = new URL('../examples/scenarios/goods-to-person.json', import.meta.url).pathname;
  const dir: string = mkdtempSync(join(tmpdir(), 'of3d-usd-'));
  const cli = (...a: string[]) => runNode([bin, 'usd', gtp, ...a], { timeout: 55_000 });

  it('writes the .usdz the library writes, and --estimate writes nothing', async () => {
    const out = join(dir, 'film.usdz');
    const r = await cli('--animate', '-o', out, '--start', '10', '--end', '12', '--fps', '5', '--state-colors');
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/11 frames at 5 fps \(10 to 12 s\)/);
    expect(new Uint8Array(readFileSync(out))).toEqual(exportAnimatedUSDZ(GTP, { start: 10, end: 12, fps: 5, states: true }));
    const e = await cli('--animate', '--estimate', '--end', '5', '--max-mb', '0.01');
    expect(e.code).toBe(1);
    expect(e.out).toMatch(/about [\d.]+ MiB for 151 frames/);
    expect(e.err).toMatch(/over the limit/);
  }, 60_000);

  it('errors name the problem', async () => {
    expect((await cli('-o', join(dir, 'a.usdz'))).err).toMatch(/give --animate/);
    expect((await cli('--animate', '-o', join(dir, 'a.glb'))).err).toMatch(/-o must name a \.usdz or \.usda file/);
    expect((await cli('--animate', '-o', join(dir, 'a.usda'), '--include', 'loads,people')).err).toMatch(/--include must be/);
    expect((await cli('--animate', '-o', join(dir, 'a.usda'), '--end', '5', '--max-mb', '0.01')).err).toMatch(/larger than maxBytes/);
    expect((await cli('--animate', '-o', join(dir, 'a.usda'), '--start', '9', '--end', '3')).err).toMatch(/--end \(3 s\) must be after --start/);
  }, 60_000);
});
