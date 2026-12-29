// openflow3d/plan: the 2D plan of a running plant for film renderers. Recording is deterministic, drawing is a pure
// function of t (any order, backwards too) that puts loads where the engine had them, the codec round-trips, and the
// bundle has no clock, no network, no DOM, no three.js and no validator.
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { assembleScenario } from '../src/scenario/assemble.js';
import '../src/standalone/aisle-stages.js';
import { type PlanContext, type PlanTrack, checkPlanScenario, decodePlanTrack, describePlan, drawPlan, encodePlanTrack, planBounds, planView, recordPlan } from '../src/plan/index.js';
import { loopsScenario } from '../bench/plan-scenario.js';
import { buildOperations, runOperations } from '../src/operations/index.js';
import { distFresh } from './helpers/dist.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const root = new URL('..', import.meta.url).pathname;

const LOADS = ['#000001', '#000002'];

/** A context that records every call and property set, and the loads' quads (fills in a load colour) in world units. */
function recorder() {
  const log: unknown[][] = [];
  let path: [number, number][][] = [];
  const quads: { colour: string; x: number; z: number }[] = [];
  const state: Record<string, unknown> = { fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, font: '', textAlign: '', textBaseline: '' };
  const call =
    (name: string, f?: (...a: number[]) => void) =>
    (...a: unknown[]) => {
      log.push([name, ...a]);
      f?.(...(a as number[]));
    };
  const ctx = {
    save: call('save'),
    restore: call('restore'),
    setTransform: call('setTransform'),
    beginPath: call('beginPath', () => (path = [])),
    moveTo: call('moveTo', (x, z) => path.push([[x, z]])),
    lineTo: call('lineTo', (x, z) => path[path.length - 1]!.push([x, z])),
    closePath: call('closePath'),
    rect: call('rect'),
    arc: call('arc'),
    fill: call('fill', () => {
      const c = String(state.fillStyle);
      if (LOADS.includes(c)) for (const p of path) quads.push({ colour: c, x: p.reduce((s, q) => s + q[0], 0) / p.length, z: p.reduce((s, q) => s + q[1], 0) / p.length });
    }),
    stroke: call('stroke'),
    fillText: call('fillText'),
  };
  for (const k of Object.keys(state))
    Object.defineProperty(ctx, k, {
      get: () => state[k],
      set: (v) => {
        state[k] = v;
        log.push(['set', k, v]);
      },
    });
  return { ctx: ctx as unknown as PlanContext, log, quads };
}

const scenario = loopsScenario(2, 20);
const opts = { from: 20, to: 40, sampleEvery: 0.5 };
const track = recordPlan(scenario, opts);
const palette = { loads: LOADS };
const loadsAt = (tr: PlanTrack, k: number) => Array.from({ length: tr.offsets[k + 1]! - tr.offsets[k]! }, (_, i) => tr.offsets[k]! + i);

describe('recordPlan', () => {
  it('is deterministic: two records give identical bytes', () => {
    const again = recordPlan(scenario, opts);
    expect(Buffer.from(encodePlanTrack(again)).equals(Buffer.from(encodePlanTrack(track)))).toBe(true);
    expect(track.times.length).toBe(41);
    expect(track.ids.length).toBeGreaterThan(0);
  });

  it('keeps the layout: conveyor polylines, equipment boxes and their states', () => {
    expect(track.trackIds).toEqual(['loop-0', 'loop-1']);
    expect(track.nodes.map((n) => [n.id, n.type, !!n.box, n.live])).toEqual([
      ['check-0', 'station', true, true],
      ['check-1', 'station', true, true],
    ]);
    expect(track.states.length).toBe(41 * 2);
    expect(planBounds(track)).toEqual([expect.closeTo(-4, 4), expect.closeTo(-1, 6), expect.closeTo(44, 4), expect.closeTo(16, 4)]);
  });

  it('refuses a run over maxLoadSteps, before running when the steps alone are too many', () => {
    expect(() => recordPlan(scenario, { ...opts, maxLoadSteps: 1000 })).toThrow('recordPlan: running to 40 s is 2000 steps, more than maxLoadSteps (1000) even with one load');
    expect(() => recordPlan(scenario, { ...opts, maxLoadSteps: 5000 })).toThrow(/recordPlan: the run passed maxLoadSteps \(5000 load-steps\) at \d+ s, before 40 s/);
    expect(() => recordPlan(scenario, { ...opts, maxLoadSteps: 100_000 })).not.toThrow();
  });

  it('checks the scenario lightly and its options strictly', () => {
    expect(checkPlanScenario({ version: 1, nodes: [{ id: 'a', type: 'sink' }, { id: 'a', type: 'track' }] })).toEqual(['nodes[1]: id "a" is used twice', 'nodes[1] ("a"): path needs a start and segments']);
    expect(checkPlanScenario(null)).toEqual(['the scenario must be an object']);
    expect(() => recordPlan({ version: 2, nodes: [] }, opts)).toThrow('recordPlan: version must be 1');
    expect(() => recordPlan(scenario, { ...opts, sampleEvry: 1 } as never)).toThrow('recordPlan: unknown option "sampleEvry" (did you mean "sampleEvery"?)');
    expect(() => recordPlan(scenario, { ...opts, to: 10 })).toThrow('recordPlan: to must be a time in seconds after from (20), got 10');
    expect(() => recordPlan(scenario, { ...opts, sampleEvery: 0.001 })).toThrow("sampleEvery must be seconds, at least the scenario's step (0.02)");
  });
});

describe('recordPlan with build', () => {
  const read = (f: string) => JSON.parse(readFileSync(`${root}examples/operations/${f}`, 'utf8'));
  it('records the run `build` gives: with an operations file, its booked trucks in place of the docks\' own', () => {
    const sc = read('forklift-dock.json');
    const ops = read('forklift-dock-operations.json');
    const o = { from: 0, to: 2400, sampleEvery: 120 };
    const alone = recordPlan(sc, o);
    const withOps = recordPlan(sc, { ...o, build: (sim, s) => buildOperations(sim, s, ops) });
    // The same run as runOperations: loads done by the last sample, and none before the first booked truck (1200 s).
    expect(withOps.done.at(-1)).toBe(runOperations(sc, ops, { duration: 2400 }).sim.loadsRemoved);
    expect(withOps.done.at(-1)).not.toBe(alone.done.at(-1));
    expect(withOps.offsets[5]).toBe(0);
    expect(alone.offsets[5]).toBeGreaterThan(0);
    expect(encodePlanTrack(recordPlan(sc, { ...o, build: (sim, s) => buildOperations(sim, s, ops) }))).toEqual(encodePlanTrack(withOps));
    expect(() => recordPlan(sc, { ...o, build: 1 as never })).toThrow('recordPlan: build must be a function');
  });
});

describe('drawPlan', () => {
  const draw = (t: number, o = {}) => {
    const r = recorder();
    drawPlan(r.ctx, track, t, { width: 800, height: 400, palette, ...o });
    return r;
  };

  it('sets the fit transform, scaled by devicePixelRatio, and puts loads where the engine had them at each sample', () => {
    const v = planView(track, { width: 800, height: 400 });
    const r = draw(30, { devicePixelRatio: 2 });
    expect(r.log).toContainEqual(['setTransform', 2 * v.scale, 0, 0, 2 * v.scale, 2 * v.offsetX, 2 * v.offsetY]);
    expect(r.log.filter((c) => c[0] === 'setTransform')[0]).toEqual(['setTransform', 2, 0, 0, 2, 0, 0]);
    // The layout fits inside the margin.
    const [x0, z0, x1, z1] = planBounds(track);
    expect(v.offsetX + v.scale * x0).toBeGreaterThanOrEqual(16 - 1e-9);
    expect(v.offsetX + v.scale * x1).toBeLessThanOrEqual(800 - 16 + 1e-9);
    expect(v.offsetY + v.scale * z0).toBeGreaterThanOrEqual(16 - 1e-9);
    expect(v.offsetY + v.scale * z1).toBeLessThanOrEqual(400 - 16 + 1e-9);
    // An independent run of the engine, stopped at sample times.
    const sim = new Simulation({ seed: 7, dt: 0.02 });
    assembleScenario(sim, scenario as never);
    for (const t of [20, 27.5, 40]) {
      sim.advanceTo(t);
      const want: [number, number][] = [];
      sim.forEachLoad((_, p) => want.push([p.x, p.z]));
      const order = (a: [number, number], b: [number, number]) => a[0] - b[0] || a[1] - b[1];
      want.sort(order);
      const got = draw(t).quads.map((q) => [q.x, q.z] as [number, number]).sort(order);
      expect(got.length).toBe(want.length);
      expect(got.length).toBeGreaterThan(10);
      got.forEach((q, i) => {
        expect(q[0]).toBeCloseTo(want[i]![0], 4);
        expect(q[1]).toBeCloseTo(want[i]![1], 4);
      });
    }
  });

  it('interpolates between samples, clamps outside [from, to], and shows a load in only one sample for its half', () => {
    const k = 10; // t = 25
    const a = loadsAt(track, k);
    const b = new Map(loadsAt(track, k + 1).map((e) => [track.ids[e]!, e]));
    const mid = draw(25.25).quads;
    const both = a.filter((e) => b.has(track.ids[e]!));
    expect(both.length).toBeGreaterThan(0);
    const e = both[0]!;
    const f = b.get(track.ids[e]!)!;
    const want = [(track.xz[2 * e]! + track.xz[2 * f]!) / 2, (track.xz[2 * e + 1]! + track.xz[2 * f + 1]!) / 2];
    expect(mid.some((q) => Math.abs(q.x - want[0]!) < 1e-4 && Math.abs(q.z - want[1]!) < 1e-4)).toBe(true);
    // A quarter of the way: a quarter of the move.
    const q1 = draw(25.125).quads;
    const w1 = [track.xz[2 * e]! + (track.xz[2 * f]! - track.xz[2 * e]!) / 4, track.xz[2 * e + 1]! + (track.xz[2 * f + 1]! - track.xz[2 * e + 1]!) / 4];
    expect(q1.some((q) => Math.abs(q.x - w1[0]!) < 1e-4 && Math.abs(q.z - w1[1]!) < 1e-4)).toBe(true);
    // Outside the recording: the first and last samples.
    expect(draw(-5).log).toEqual(draw(20).log);
    expect(draw(1e6).log).toEqual(draw(40).log);
    // Loads that arrive between samples show from halfway.
    const early = recordPlan(scenario, { from: 0, to: 4, sampleEvery: 1 });
    const n = (tr: PlanTrack, k2: number) => tr.offsets[k2 + 1]! - tr.offsets[k2]!;
    const grow = [0, 1, 2, 3].find((k2) => n(early, k2 + 1) > n(early, k2))!;
    const at = (t: number) => {
      const r = recorder();
      drawPlan(r.ctx, early, t, { palette });
      return r.quads.length;
    };
    expect(at(grow + 0.49)).toBe(n(early, grow));
    expect(at(grow + 0.5)).toBe(n(early, grow + 1));
  });

  it('draws the same frame whatever was drawn before: forwards, backwards, shuffled', () => {
    const times = Array.from({ length: 25 }, (_, i) => 20 + i * 0.83);
    const fwd = times.map((t) => JSON.stringify(draw(t, { heat: true }).log));
    const back = [...times].reverse().map((t) => JSON.stringify(draw(t, { heat: true }).log));
    expect(back.reverse()).toEqual(fwd);
  });

  // Two small stations side by side drew their names over each other (the gallery's 2D plan, "in-dock" and "depal").
  it('moves a label that would overlap another below or above its box, or leaves it out', () => {
    const at = (nodes: PlanTrack['nodes']) => {
      const r = recorder();
      drawPlan(r.ctx, { ...track, nodes }, 30, { width: 800, height: 400, palette });
      return r.log.filter((c) => c[0] === 'fillText').map((c) => [c[1], Math.round(c[2] as number), Math.round(c[3] as number)]);
    };
    const box = (id: string, x: number): PlanTrack['nodes'][number] => ({ id, type: 'station', live: false, box: [x, 0, 1, 1, 0] });
    const apart = at([box('station-a', 0), box('station-b', 30)]);
    expect(apart.map((l) => l[2])).toEqual([apart[0]![2], apart[0]![2]]); // both on their boxes
    const [a, b, c] = at([box('station-a', 0), box('station-b', 0.5), box('station-c', 0.25)]);
    expect([a![0], b![0], c![0]]).toEqual(['station-a', 'station-b', 'station-c']);
    expect(b![2] as number).toBeGreaterThan(a![2] as number); // below its box
    expect(c![2] as number).toBeLessThan(a![2] as number); // above
    expect(at([box('station-a', 0), box('station-b', 0.5), box('station-c', 0.25), box('station-d', 0.1)]).map((l) => l[0])).toEqual(['station-a', 'station-b', 'station-c']);
  });

  it('reducedMotion draws the nearest sample; labels, heat and palette are options; unknown options throw', () => {
    expect(draw(25.2, { reducedMotion: true }).quads).toEqual(draw(25).quads);
    expect(draw(25.3, { reducedMotion: true }).quads).toEqual(draw(25.5).quads);
    expect(draw(30).log.filter((c) => c[0] === 'fillText').map((c) => c[1])).toEqual(['check-0', 'check-1']);
    expect(draw(30, { labels: false }).log.some((c) => c[0] === 'fillText')).toBe(false);
    expect(draw(30, { palette: { ...palette, background: null } }).log.some((c) => c[0] === 'rect')).toBe(false);
    expect(draw(30, { palette: { ...palette, track: 'T' } }).log).toContainEqual(['set', 'strokeStyle', 'T']);
    expect(() => draw(30, { colours: {} })).toThrow('drawPlan: unknown option "colours"');
    // Only the allowed context calls.
    const used = new Set(draw(30, { heat: true }).log.map((c) => c[0]));
    expect([...used].every((c) => ['set', 'save', 'restore', 'setTransform', 'beginPath', 'moveTo', 'lineTo', 'closePath', 'rect', 'arc', 'fill', 'stroke', 'fillText'].includes(c as string))).toBe(true);
  });
});

describe('describePlan and the codec', () => {
  it('describes the plan at t in words, the same every time', () => {
    const text = describePlan(track, 30);
    expect(text).toMatch(/^Plan benchmark loops, 0:00:30: \d+ loads in the system; 0 of 2 equipment busy\. No loads left the system since 0:00:20\.$/);
    expect(describePlan(track, 30)).toBe(text);
    const spec = JSON.parse(readFileSync(`${root}docs/cookbook/spur-station.json`, 'utf8'));
    const tr = recordPlan(spec, { from: 0, to: 600, sampleEvery: 10 });
    expect(describePlan(tr, 600)).toBe('Spur to a station, 0:10:00: 6 loads in the system; 1 of 1 equipment busy (pack). 28 loads left the system since 0:00:00, about 168 an hour.');
    expect(describePlan(tr, 0)).toMatch(/: 0 loads in the system; .* 0 loads left the system before this\.$/);
  });

  it('encode and decode round-trip, as bytes and as base64, and draw the same', () => {
    const bytes = encodePlanTrack(track);
    const back = decodePlanTrack(bytes);
    expect(Buffer.from(encodePlanTrack(back)).equals(Buffer.from(bytes))).toBe(true);
    const b64 = encodePlanTrack(track, { base64: true });
    expect(b64).toBe(Buffer.from(bytes).toString('base64'));
    expect(Buffer.from(encodePlanTrack(decodePlanTrack(b64))).equals(Buffer.from(bytes))).toBe(true);
    expect(decodePlanTrack(bytes.slice().buffer).ids).toEqual(track.ids);
    for (const t of [20, 26.3, 40]) {
      const a = recorder();
      const b = recorder();
      drawPlan(a.ctx, track, t, { heat: true });
      drawPlan(b.ctx, back, t, { heat: true });
      expect(b.log).toEqual(a.log);
    }
    expect(describePlan(back, 33)).toBe(describePlan(track, 33));
    expect(() => decodePlanTrack(new Uint8Array(20))).toThrow('decodePlanTrack: not a PlanTrack');
    expect(() => decodePlanTrack(bytes.subarray(0, 200))).toThrow(/decodePlanTrack: cut short/);
  });

  it('refuses damaged bytes at decode, with the reason: a byte flipped either decodes to a track drawPlan and describePlan read, or is refused', () => {
    const bytes = encodePlanTrack(track);
    const json = new DataView(bytes.buffer, bytes.byteOffset).getUint32(8, true);
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const outcomes = new Map<string, number>();
    for (let i = 0; i < 1500; i++) {
      const b = bytes.slice();
      // Half the flips in the header (its JSON), half anywhere.
      for (let m = 1 + Math.floor(rnd() * 4); m > 0; m--) b[Math.floor(rnd() * (rnd() < 0.5 ? 12 + json : b.length))] = Math.floor(rnd() * 256);
      let back: PlanTrack;
      try {
        back = decodePlanTrack(b);
      } catch (e) {
        expect(e).toBeInstanceOf(TypeError);
        expect((e as Error).message).toMatch(/^decodePlanTrack: /);
        const why = (e as Error).message.replace(/[\d[\]]+/g, '#').slice(0, 60);
        outcomes.set(why, (outcomes.get(why) ?? 0) + 1);
        continue;
      }
      for (const t of [20, 33.3, 40]) drawPlan(recorder().ctx, back, t, { heat: true, labels: true });
      expect(describePlan(back, 33)).toMatch(/\d/);
      outcomes.set('decoded', (outcomes.get('decoded') ?? 0) + 1);
    }
    // Both happen, and the header's damage is named.
    expect(outcomes.get('decoded')).toBeGreaterThan(0);
    expect([...outcomes.keys()].some((k) => k.startsWith('decodePlanTrack: damaged: the header is not JSON'))).toBe(true);
    const header = (text: string) => {
      const enc = new TextEncoder().encode(text);
      const b = new Uint8Array(12 + enc.length);
      b.set(bytes.subarray(0, 8));
      new DataView(b.buffer).setUint32(8, enc.length, true);
      b.set(enc, 12);
      return b;
    };
    expect(() => decodePlanTrack(header('{"name":'))).toThrow(/^decodePlanTrack: damaged: the header is not JSON \(/);
    expect(() => decodePlanTrack(header('[]'))).toThrow('decodePlanTrack: damaged: the header is not an object');
    const h = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + json)));
    expect(() => decodePlanTrack(header(JSON.stringify({ ...h, sampleEvery: 0 })))).toThrow('decodePlanTrack: damaged: header sampleEvery is not above 0');
    expect(() => decodePlanTrack(header(JSON.stringify({ ...h, N: h.N + 1 })))).toThrow(`decodePlanTrack: damaged: header N is ${h.N + 1} but ${h.N} nodes are live`);
    expect(() => decodePlanTrack(header(JSON.stringify({ ...h, K: 1e9 })))).toThrow(/^decodePlanTrack: cut short or damaged: times \(1000000000 values\)/);
    const extra = new Uint8Array(bytes.length + 8);
    extra.set(bytes);
    expect(() => decodePlanTrack(extra)).toThrow('decodePlanTrack: damaged: 8 bytes after the last array');
  });
});

describe('the plan bundle', () => {
  const FORBIDDEN = /Math\.random|Date\.now|performance\.now|\bfetch\s*\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|\beval\s*\(|new Function/g;

  it('bundled as DeckTalk flattens it: no clock, randomness, network, storage, DOM, three.js or validator', async () => {
    const { build } = await mod('esbuild');
    const r = await build({ entryPoints: [`${root}src/plan/index.ts`], bundle: true, write: false, format: 'esm', target: 'es2022', platform: 'neutral', minify: false, legalComments: 'inline', metafile: true, logLevel: 'silent', absWorkingDir: root });
    const code: string = r.outputFiles[0].text;
    expect(code.match(FORBIDDEN) ?? []).toEqual([]);
    expect(code).not.toMatch(/\.fetch\(|performance\.now|Date\.now|\bdocument\.|\bwindow\.|from ["']three["']/);
    // Imported modules tree-shaken to nothing (core/timeline.ts, through assemble.ts) do not count.
    const out = Object.values(r.metafile.outputs as Record<string, { inputs: Record<string, { bytesInOutput: number }> }>)[0]!.inputs;
    const inputs = Object.keys(out).filter((f) => out[f]!.bytesInOutput > 0);
    expect(inputs.filter((f) => /^src\/(three|react|r3f|scenario\/(validate|schema|build)\.ts|core\/timeline\.ts)/.test(f) || f.includes('node_modules'))).toEqual([]);
  }, 60_000);

  it.skipIf(!distFresh())('dist/standalone/plan.js: no "performance.now", "Date.now" or ".fetch("; one global, OpenFlow3DPlan', () => {
    const text: string = readFileSync(`${root}dist/standalone/plan.js`, 'utf8');
    for (const s of ['performance.now', 'Date.now', '.fetch(']) expect(text.includes(s), s).toBe(false);
    expect(text.match(FORBIDDEN) ?? []).toEqual([]);
    const g = new Function(`${text}; return OpenFlow3DPlan;`)();
    expect(Object.keys(g).sort()).toEqual(['PLAN_MAX_LOAD_STEPS', 'PLAN_MAX_SAMPLES', 'PLAN_PALETTE', 'PLAN_STATES', 'checkPlanScenario', 'decodePlanTrack', 'describePlan', 'drawPlan', 'encodePlanTrack', 'estimatePlan', 'planBounds', 'planBusyShare', 'planView', 'recordPlan']);
    const tr = g.recordPlan(scenario, opts);
    expect(Buffer.from(g.encodePlanTrack(tr)).equals(Buffer.from(encodePlanTrack(track)))).toBe(true);
  });
});
