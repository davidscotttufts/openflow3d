// @vitest-environment jsdom
// openflow3d/splat: the alignment solver, the sidecar file, the plain file
// formats, crop and caps, and the backdrop in a FlowView (never picked, faded
// in plan view). The splats are an invented hall made here; no real capture
// is used. The renderer package is the real one where Node can run it
// (PackedSplats, SplatMesh) and a stand-in for the parts that need a GPU or a
// Worker (SparkRenderer, decoding .spz/.ksplat).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Object3D, Raycaster, Vector2, Vector3 } from 'three';
import * as realSpark from '@sparkjsdev/spark';
import { Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';
import { FlowView } from '../src/three/index.js';
import {
  type AlignmentPair,
  type SplatData,
  type SplatTransform,
  SPARK_VERSION,
  SplatFileError,
  SplatRendererMissingError,
  SplatRendererVersionError,
  applyTransform,
  decodePly,
  decodeSplat,
  encodeSplatFile,
  invertTransform,
  loadSpark,
  loadSplatBackdrop,
  makeSplatAlignment,
  readSplatAlignment,
  selectSplats,
  solveAlignment,
  splatAlignmentJsonSchema,
  syntheticHall,
  transformMatrix,
  transformSplats,
} from '../src/splat/index.js';
import { missingFromSpark, resetSparkWarnings, setSparkImporter, sparkVersionOk } from '../src/splat/load.js';
import { readPlyHeader } from '../src/splat/data.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
// No Node types in this project's tsconfig: read files through a loose import.
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const cwd: string = (globalThis as Loose).process.cwd();
const read = (path: string): Loose => JSON.parse(readFileSync(`${cwd}/${path}`, 'utf8'));

/** A seeded normal random number. */
function gauss(seed: number) {
  let s = seed >>> 0 || 1;
  const u = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s + 1) / 4294967297;
  };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

const axisAngle = (ax: [number, number, number], deg: number): [number, number, number, number] => {
  const n = Math.hypot(...ax);
  const h = (deg * Math.PI) / 360;
  return [(ax[0] / n) * Math.sin(h), (ax[1] / n) * Math.sin(h), (ax[2] / n) * Math.sin(h), Math.cos(h)];
};

/** The capture's coordinates: z up, scaled 0.42, turned and far from the origin (what a phone app might give). */
const CAPTURE_TO_LAYOUT: SplatTransform = { scale: 1 / 0.42, rotation: axisAngle([0.3, -1, 0.2], 117), translation: [12.5, -0.4, -3.25] };

describe('solveAlignment', () => {
  it('recovers a known transform exactly from 3 and from 6 pairs', () => {
    const t = CAPTURE_TO_LAYOUT;
    const inv = invertTransform(t);
    const layout: [number, number, number][] = [[0, 0, 0], [40, 0, 0], [40, 0, 24], [8, 6, 8], [16, 3, 16], [0, 8, 24]];
    const pairs = layout.map((l) => ({ splat: applyTransform(inv, l), layout: l }));
    for (const ps of [pairs.slice(0, 3), pairs]) {
      const s = solveAlignment(ps);
      expect(s.transform.scale).toBeCloseTo(t.scale, 9);
      const dot = s.transform.rotation.reduce((a, v, i) => a + v * t.rotation[i]!, 0);
      expect(Math.abs(dot)).toBeCloseTo(1, 9);
      for (let i = 0; i < 3; i++) expect(s.transform.translation[i]).toBeCloseTo(t.translation[i]!, 7);
      expect(s.max).toBeLessThan(1e-6);
    }
  });

  it('acceptance: with noisy picked points, the whole hall lines up within 10 cm', () => {
    const hall = syntheticHall({ seed: 7 });
    const inv = invertTransform(CAPTURE_TO_LAYOUT);
    const capture = transformSplats(hall.splats, inv);
    const noise = gauss(42);
    // Six points a person might pick: column feet and corners, with 3 cm of
    // picking error on the splat and 1 cm on the drawing.
    const picks = [hall.corners[0]!, hall.corners[1]!, hall.corners[2]!, hall.columns[0]!, hall.columns.at(-1)!, [hall.width, hall.height, 0] as [number, number, number]];
    const pairs: AlignmentPair[] = picks.map((l) => {
      const s = applyTransform(inv, l);
      return { splat: s.map((v) => v + noise() * 0.03 * 0.42) as [number, number, number], layout: l.map((v) => v + noise() * 0.01) as [number, number, number] };
    });
    const sol = solveAlignment(pairs);
    // The residuals are shown in metres: a few centimetres here.
    expect(sol.rms).toBeGreaterThan(0.001);
    expect(sol.rms).toBeLessThan(0.1);
    // Every splat of the capture, moved by the solved transform, lands within 10 cm of where it is in the hall.
    let worst = 0;
    for (let i = 0; i < capture.count; i++) {
      const p = applyTransform(sol.transform, [capture.positions[i * 3]!, capture.positions[i * 3 + 1]!, capture.positions[i * 3 + 2]!]);
      worst = Math.max(worst, Math.hypot(p[0] - hall.splats.positions[i * 3]!, p[1] - hall.splats.positions[i * 3 + 1]!, p[2] - hall.splats.positions[i * 3 + 2]!));
    }
    expect(worst).toBeLessThan(0.1);
    // Four columns' feet, as a reader of the plan would check.
    for (const c of hall.columns) {
      const p = applyTransform(sol.transform, applyTransform(inv, c));
      expect(Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2])).toBeLessThan(0.1);
    }
  });

  it('a pair matched to the wrong point shows as a large residual on that pair', () => {
    const inv = invertTransform(CAPTURE_TO_LAYOUT);
    const layout: [number, number, number][] = [[0, 0, 0], [40, 0, 0], [40, 0, 24], [0, 0, 24], [8, 0, 8]];
    const pairs = layout.map((l) => ({ splat: applyTransform(inv, l), layout: l }));
    pairs[4] = { ...pairs[4]!, layout: [16, 0, 8] };
    const s = solveAlignment(pairs);
    expect(s.residuals.indexOf(s.max)).toBe(4);
    expect(s.max).toBeGreaterThan(3);
  });

  it('keeps a fixed scale when asked', () => {
    const t: SplatTransform = { scale: 1, rotation: axisAngle([0, 1, 0], 30), translation: [1, 2, 3] };
    const inv = invertTransform(t);
    const pairs = ([[0, 0, 0], [10, 0, 0], [0, 0, 10]] as [number, number, number][]).map((l) => ({ splat: applyTransform(inv, l), layout: l }));
    expect(solveAlignment(pairs, { fixedScale: 1 }).transform.scale).toBe(1);
    expect(solveAlignment(pairs, { fixedScale: 2 }).max).toBeGreaterThan(1);
  });

  it('refuses too few pairs, points in a line and bad input, naming the problem', () => {
    const p = (a: number[], b: number[]) => ({ splat: a as [number, number, number], layout: b as [number, number, number] });
    expect(() => solveAlignment([p([0, 0, 0], [0, 0, 0]), p([1, 0, 0], [1, 0, 0])])).toThrow(/at least 3 point pairs/);
    expect(() => solveAlignment([p([0, 0, 0], [0, 0, 0]), p([1, 0, 0], [0, 1, 0]), p([2, 0, 0], [5, 5, 0])])).toThrow(/splat points are all in one line/);
    expect(() => solveAlignment([p([0, 0, 0], [0, 0, 0]), p([1, 0, 0], [1, 0, 0]), p([0, 1, 0], [2, 0, 0])])).toThrow(/layout points are all in one line/);
    expect(() => solveAlignment([p([0, 0, 0], [0, 0, 0]), p([1, 0, NaN], [1, 0, 0]), p([0, 1, 0], [0, 1, 0])])).toThrow(/pairs\[1\]\.splat must be \[x, y, z\]/);
    expect(() => solveAlignment([p([0, 0, 0], [0, 0, 0]), p([1, 0, 0], [1, 0, 0]), p([0, 1, 0], [0, 1, 0])], { fixedScale: 0 })).toThrow(/fixedScale/);
  });

  it('transformMatrix agrees with applyTransform (as three.js reads it)', () => {
    const m = transformMatrix(CAPTURE_TO_LAYOUT);
    const p = [1.5, -2, 7];
    const v = new Vector3(...p).applyMatrix4(new (Object3D as Loose)().matrix.fromArray(m));
    const q = applyTransform(CAPTURE_TO_LAYOUT, p);
    expect([v.x, v.y, v.z].map((x) => x.toFixed(9))).toEqual(q.map((x) => x.toFixed(9)));
  });
});

describe('the alignment sidecar', () => {
  const hallPairs = (): AlignmentPair[] => {
    const inv = invertTransform(CAPTURE_TO_LAYOUT);
    return ([[0, 0, 0, 'south-west corner'], [40, 0, 0, 'south-east corner'], [40, 0, 24, 'north-east corner'], [8, 0, 8, 'column A1']] as const).map(([x, y, z, label]) => ({ splat: applyTransform(inv, [x, y, z]), layout: [x, y, z] as [number, number, number], label }));
  };

  it('is written from pairs, reads back with residuals, and survives JSON', () => {
    const file = makeSplatAlignment({ pairs: hallPairs(), crop: { min: [-1, -0.5, -1], max: [41, 7, 25] }, opacity: 0.8, splat: 'hall.ply' });
    expect(file.version).toBe(1);
    expect(file.$schema).toMatch(/splat-alignment-v1\.json$/);
    const back = readSplatAlignment(JSON.stringify(file));
    expect(back.rms).toBeLessThan(1e-3);
    expect(back.residuals).toHaveLength(4);
    expect(back.crop).toEqual({ min: [-1, -0.5, -1], max: [41, 7, 25] });
    expect(back.transform.scale).toBeCloseTo(CAPTURE_TO_LAYOUT.scale, 6);
  });

  it('solves the transform when the file has pairs only', () => {
    const back = readSplatAlignment({ version: 1, pairs: hallPairs() });
    expect(back.transform.scale).toBeCloseTo(CAPTURE_TO_LAYOUT.scale, 9);
  });

  it('refuses bad files with an error that names the field', () => {
    const t = { scale: 1, rotation: [0, 0, 0, 1], translation: [0, 0, 0] };
    expect(() => readSplatAlignment('{nope')).toThrow(/not JSON/);
    expect(() => readSplatAlignment({ version: 2, transform: t })).toThrow(/version must be 1.*newer openflow3d/);
    expect(() => readSplatAlignment({ version: 1, transform: t, colour: 'red' })).toThrow(/unknown field "colour"/);
    expect(() => readSplatAlignment({ version: 1 })).toThrow(/needs a transform, or at least 3 pairs/);
    expect(() => readSplatAlignment({ version: 1, transform: { ...t, scale: -1 } })).toThrow(/transform\.scale must be a number above 0/);
    expect(() => readSplatAlignment({ version: 1, transform: { ...t, rotation: [0, 0, 0, 2] } })).toThrow(/unit quaternion/);
    expect(() => readSplatAlignment({ version: 1, transform: { ...t, translation: [0, 0] } })).toThrow(/transform\.translation must be \[x, y, z\]/);
    expect(() => readSplatAlignment({ version: 1, transform: t, crop: { min: [0, 5, 0], max: [1, 1, 1] } })).toThrow(/crop: min\.y \(5\) must be below max\.y \(1\)/);
    expect(() => readSplatAlignment({ version: 1, transform: t, opacity: 2 })).toThrow(/opacity must be a number from 0 to 1/);
    expect(() => readSplatAlignment({ version: 1, transform: t, pairs: hallPairs().slice(0, 2) })).toThrow(/at least 3 point pairs/);
  });

  it('schema/splat-alignment-v1.json is the schema the code exports, and the example file follows it', () => {
    const onDisk = read('schema/splat-alignment-v1.json');
    expect(onDisk).toEqual(JSON.parse(JSON.stringify(splatAlignmentJsonSchema)));
    const example = read('examples/splat/hall-alignment.json');
    const keys = Object.keys(splatAlignmentJsonSchema.properties);
    for (const k of Object.keys(example)) expect(keys).toContain(k);
    expect(readSplatAlignment(example).max).toBeLessThan(0.1);
  });
});

describe('splat files', () => {
  const hall = syntheticHall({ splats: 3000, seed: 3 });

  it('the invented hall has a floor, four walls, a ceiling and columns', () => {
    const d = hall.splats;
    expect(d.count).toBeGreaterThan(2500);
    const ys = Array.from({ length: d.count }, (_, i) => d.positions[i * 3 + 1]!);
    expect(ys.filter((y) => Math.abs(y) < 0.05).length).toBeGreaterThan(500); // floor
    expect(ys.filter((y) => Math.abs(y - hall.height) < 0.05).length).toBeGreaterThan(200); // ceiling
    expect(hall.columns.length).toBe(8); // 4 × 2 on an 8 m grid in 40 × 24 m
    expect(syntheticHall({ splats: 3000, seed: 3 }).splats.positions).toEqual(d.positions);
  });

  it('.ply (3DGS) writes and reads back: colour through the SH term, opacity through the sigmoid, scale through exp', async () => {
    const bytes = encodeSplatFile(hall.splats, 'ply');
    expect(new TextDecoder().decode(bytes.subarray(0, 3))).toBe('ply');
    const back = await decodePly(bytes);
    expect(back.count).toBe(hall.splats.count);
    for (const i of [0, 100, back.count - 1]) {
      for (let k = 0; k < 3; k++) {
        expect(back.positions[i * 3 + k]).toBeCloseTo(hall.splats.positions[i * 3 + k]!, 5);
        expect(back.scales[i * 3 + k]! / hall.splats.scales[i * 3 + k]!).toBeCloseTo(1, 5);
      }
      for (let k = 0; k < 4; k++) expect(Math.abs(back.colors[i * 4 + k]! - hall.splats.colors[i * 4 + k]!)).toBeLessThanOrEqual(1);
    }
  });

  it('reads a hand-made 3DGS vertex the way trainers write it', async () => {
    const props = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
    const head = new TextEncoder().encode(`ply\nformat binary_little_endian 1.0\nelement vertex 1\n${props.map((p) => `property float ${p}\n`).join('')}end_header\n`);
    const buf = new Uint8Array(head.length + props.length * 4);
    buf.set(head);
    const v = new DataView(buf.buffer, head.length);
    // f_dc 0 → colour 0.5; opacity logit 0 → 0.5; log scale ln 0.1 → 0.1; rot (w, x, y, z) = (2, 0, 0, 0) normalised
    [1, 2, 3, 0, 1, -1, 0, Math.log(0.1), Math.log(0.2), Math.log(0.3), 2, 0, 0, 0].forEach((x, i) => v.setFloat32(i * 4, x, true));
    const d = await decodePly(buf);
    expect([...d.positions]).toEqual([1, 2, 3]);
    expect([...d.scales].map((s) => s.toFixed(4))).toEqual(['0.1000', '0.2000', '0.3000']);
    expect([...d.rotations]).toEqual([0, 0, 0, 1]);
    expect(d.colors[0]).toBe(128);
    expect(d.colors[1]).toBe(Math.round((0.5 + 0.28209479177387814) * 255));
    expect(d.colors[2]).toBe(Math.round((0.5 - 0.28209479177387814) * 255));
    expect(d.colors[3]).toBe(128);
  });

  it('.splat writes and reads back', async () => {
    const back = await decodeSplat(encodeSplatFile(hall.splats, 'splat'));
    expect(back.count).toBe(hall.splats.count);
    expect(back.positions).toEqual(hall.splats.positions);
    expect(back.colors).toEqual(hall.splats.colors);
  });

  it('refuses broken files with a message that says what is wrong', async () => {
    const ply = encodeSplatFile(hall.splats, 'ply');
    await expect(decodePly(ply.subarray(0, ply.length - 10))).rejects.toThrow(/cut short/);
    await expect(decodePly(new TextEncoder().encode('ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nend_header\n0\n'))).rejects.toThrow(/only binary little-endian/);
    await expect(decodePly(new TextEncoder().encode('obj\n'))).rejects.toBeInstanceOf(SplatFileError);
    await expect(decodeSplat(new Uint8Array(33))).rejects.toThrow(/not a whole number of 32-byte splats/);
    await expect(decodePly(ply, { maxFileSplats: 10 })).rejects.toThrow(/more than maxFileSplats \(10\)/);
    const packed = new TextEncoder().encode('ply\nformat binary_little_endian 1.0\nelement chunk 1\nproperty float min_x\nelement vertex 256\nproperty uint packed_position\nend_header\n');
    expect(readPlyHeader(packed).compressed).toBe(true);
  });

  it('decoding can be cancelled and reports progress', async () => {
    const big = syntheticHall({ splats: 250_000 }).splats;
    const bytes = encodeSplatFile(big, 'splat');
    const seen: number[] = [];
    const ac = new AbortController();
    const p = decodeSplat(bytes, { signal: ac.signal, onProgress: (f) => (seen.push(f), f > 0.3 && ac.abort()) });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(seen.length).toBeGreaterThan(0);
  });
});

describe('crop and caps', () => {
  const hall = syntheticHall({ seed: 5 });

  it('the crop box (in layout metres, after the alignment) cuts away the ceiling and the outside', async () => {
    const inv = invertTransform(CAPTURE_TO_LAYOUT);
    const capture = transformSplats(hall.splats, inv);
    const crop = { min: [0.5, -0.5, 0.5] as [number, number, number], max: [39.5, 6, 23.5] as [number, number, number] };
    const sel = await selectSplats(capture, { transform: CAPTURE_TO_LAYOUT, crop });
    // Count the same in the hall's own coordinates.
    let want = 0;
    for (let i = 0; i < hall.splats.count; i++) {
      const [x, y, z] = [hall.splats.positions[i * 3]!, hall.splats.positions[i * 3 + 1]!, hall.splats.positions[i * 3 + 2]!];
      if (x >= 0.5 && x <= 39.5 && y >= -0.5 && y <= 6 && z >= 0.5 && z <= 23.5) want++;
    }
    expect(Math.abs(sel.inCrop - want)).toBeLessThanOrEqual(2); // float rounding at the box's faces
    expect(sel.inCrop).toBeLessThan(hall.splats.count * 0.75);
    for (const i of sel.indices) expect(hall.splats.positions[i * 3 + 1]!).toBeLessThan(6.01);
    // No crop: everything.
    expect((await selectSplats(capture, {})).kept).toBe(capture.count);
  });

  it('maxSplats keeps exactly that many, the most visible, the same way every time', async () => {
    const d: SplatData = { ...hall.splats, colors: hall.splats.colors.slice() };
    // Make the first 300 splats nearly invisible: they must be the ones dropped.
    for (let i = 0; i < 300; i++) d.colors[i * 4 + 3] = 2;
    const n = d.count;
    const sel = await selectSplats(d, { maxSplats: n - 300 });
    expect(sel.kept).toBe(n - 300);
    expect(sel.indices.length).toBe(n - 300);
    expect(sel.capped).toBe(true);
    expect(Math.min(...sel.indices)).toBeGreaterThanOrEqual(300);
    // In source order, no repeats.
    for (let k = 1; k < sel.indices.length; k++) expect(sel.indices[k]!).toBeGreaterThan(sel.indices[k - 1]!);
    expect((await selectSplats(d, { maxSplats: n - 300 })).indices).toEqual(sel.indices);
  });

  it('decimate keeps that share of the splats', async () => {
    const sel = await selectSplats(hall.splats, { decimate: 0.25 });
    expect(sel.kept).toBe(Math.round(hall.splats.count * 0.25));
    await expect(() => selectSplats(hall.splats, { decimate: 0 })).rejects.toThrow(/decimate must be a fraction above 0/);
    await expect(selectSplats(hall.splats, { maxSplats: 0 })).rejects.toThrow(/maxSplats must be a whole number from 1/);
    await expect(selectSplats(hall.splats, { crop: { min: [0, 0, 0], max: [0, 1, 1] } })).rejects.toThrow(/min\.x \(0\) must be below max\.x \(0\)/);
  });
});

describe('the renderer package', () => {
  afterEach(() => {
    setSparkImporter(undefined);
    resetSparkWarnings();
    vi.restoreAllMocks();
  });

  it('the installed package loads, is the tested version and has what is used', async () => {
    const mod = await loadSpark();
    expect(typeof mod.SplatMesh).toBe('function');
    expect(missingFromSpark(realSpark)).toEqual([]);
    const pkg = read('node_modules/@sparkjsdev/spark/package.json');
    expect(pkg.version).toBe(SPARK_VERSION);
    const own = read('package.json');
    expect(own.devDependencies['@sparkjsdev/spark']).toBe(SPARK_VERSION);
    expect(own.peerDependenciesMeta['@sparkjsdev/spark'].optional).toBe(true);
    expect(own.dependencies?.['@sparkjsdev/spark']).toBeUndefined();
  });

  it('missing: a SplatRendererMissingError that says how to install it', async () => {
    setSparkImporter(() => Promise.reject(new Error("Cannot find package '@sparkjsdev/spark'")));
    const e = await loadSpark().catch((x) => x);
    expect(e).toBeInstanceOf(SplatRendererMissingError);
    expect(e.message).toMatch(/npm install @sparkjsdev\/spark@2\.4\.0/);
    expect(e.cause.message).toMatch(/Cannot find package/);
  });

  it('wrong version or missing functions: a SplatRendererVersionError naming them', async () => {
    setSparkImporter(async () => realSpark, async () => '3.0.0');
    const e = await loadSpark().catch((x) => x);
    expect(e).toBeInstanceOf(SplatRendererVersionError);
    expect(e.found).toBe('3.0.0');
    expect(e.message).toMatch(/outside >=2\.4\.0 <3\.0\.0/);
    setSparkImporter(async () => ({ ...realSpark, PackedSplats: class {} }), async () => '2.4.0');
    const f = await loadSpark().catch((x) => x);
    expect(f).toBeInstanceOf(SplatRendererVersionError);
    expect(f.missing).toEqual(['PackedSplats.pushSplat', 'PackedSplats.forEachSplat', 'PackedSplats.dispose']);
    await expect(loadSpark({ SplatMesh: 1 })).rejects.toThrow(/lacks SparkRenderer, SplatMesh, PackedSplats/);
    await expect(loadSpark(null)).rejects.toThrow(/spark option must be the @sparkjsdev\/spark module/);
    expect([sparkVersionOk('2.4.0'), sparkVersionOk('2.9.1'), sparkVersionOk('2.3.1'), sparkVersionOk('3.0.0')]).toEqual([true, true, false, false]);
    // A newer version in the range works, with one warning.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setSparkImporter(async () => realSpark, async () => '2.5.0');
    await loadSpark();
    await loadSpark();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

// ------------------------------------------------------------ in a FlowView

function stubRenderer() {
  const canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
  (canvas as Loose).setPointerCapture = () => {};
  (canvas as Loose).releasePointerCapture = () => {};
  (canvas as Loose).hasPointerCapture = () => false;
  return { isWebGLRenderer: true, domElement: canvas, setPixelRatio() {}, setSize() {}, render: vi.fn(), dispose() {}, shadowMap: { enabled: false, type: 0 }, capabilities: { maxTextureSize: 16384 }, info: { render: { calls: 0, triangles: 0 } }, outputColorSpace: '', toneMapping: 0, toneMappingExposure: 1 };
}

/** The real package, with the GPU-only SparkRenderer and the Worker-only file decoding stood in. */
function sparkForNode() {
  // Both answer any ray (the real SplatMesh does so in a page, through its wasm code) unless openflow3d switches that off.
  const hitAll = function (this: Object3D, _rc: Raycaster, out: Loose[]) {
    out.push({ object: this, distance: 1, point: new Vector3() });
  };
  class SparkRenderer extends Object3D {
    constructor(readonly options: { renderer: unknown }) {
      super();
    }
    override raycast: Loose = hitAll;
    override dispose() {}
  }
  class SplatMesh extends realSpark.SplatMesh {}
  (SplatMesh.prototype as Loose).raycast = hitAll;
  class PackedSplats extends realSpark.PackedSplats {
    constructor(opts: Loose = {}) {
      if (opts.fileBytes) {
        // Stand in for the Worker decode of a packed format: read the bytes as .splat.
        const { fileBytes, fileType, fileName, ...rest } = opts;
        super({
          ...rest,
          construct: async (ps: Loose) => {
            const d = await decodeSplat(fileBytes);
            const { Vector3: V, Quaternion: Q, Color: C } = await import('three');
            for (let i = 0; i < d.count; i++)
              ps.pushSplat(new V(d.positions[i * 3], d.positions[i * 3 + 1], d.positions[i * 3 + 2]), new V(d.scales[i * 3], d.scales[i * 3 + 1], d.scales[i * 3 + 2]), new Q(d.rotations[i * 4], d.rotations[i * 4 + 1], d.rotations[i * 4 + 2], d.rotations[i * 4 + 3]), d.colors[i * 4 + 3]! / 255, new C(d.colors[i * 4]! / 255, d.colors[i * 4 + 1]! / 255, d.colors[i * 4 + 2]! / 255));
          },
        });
        (this as Loose).seenFileType = fileType;
        (this as Loose).seenFileName = fileName;
      } else super(opts);
    }
  }
  return { ...realSpark, SparkRenderer, PackedSplats, SplatMesh };
}

const views: FlowView[] = [];
afterEach(() => {
  while (views.length) views.pop()!.dispose();
  document.body.innerHTML = '';
});

function plant(sim: Simulation) {
  const sink = new Sink(sim, { id: 'sink' });
  const st = new Station(sim, { id: 'st', position: vec3(10, 0.8, 0), processTime: 8, output: sink } as Loose);
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(10, 0.8, 0)) }).connect(st);
  new Source(sim, { id: 'in', output: t, interval: () => 2 });
}

function makeView() {
  const container = document.createElement('div');
  for (const [k, n] of [['clientWidth', 800], ['clientHeight', 600]] as const) Object.defineProperty(container, k, { value: n });
  document.body.append(container);
  const sim = new Simulation({ seed: 1 });
  plant(sim);
  const renderer = stubRenderer();
  const v = new FlowView({ container, source: sim, renderer: renderer as never, autoplay: false });
  views.push(v);
  return { v, renderer };
}

const pixel = (v: FlowView, p: { x: number; y: number; z: number }) => {
  const cam = v.view === 'plan' ? v.plan : v.perspective;
  cam.updateMatrixWorld();
  const q = new Vector3(p.x, p.y, p.z).project(cam);
  return { x: (q.x * 0.5 + 0.5) * 800, y: (-q.y * 0.5 + 0.5) * 600 };
};

/** A hall around the little plant, captured in its own coordinates: a dense wall of splats right in front of the camera too. */
function hallAround() {
  const hall = syntheticHall({ width: 30, depth: 20, height: 6, splats: 4000, seed: 9 });
  // Layout: the hall from x -10, z -10, so the plant (0…10, 0) is inside.
  const place: SplatTransform = { scale: 1, rotation: [0, 0, 0, 1], translation: [-10, 0, -10] };
  const layoutHall = transformSplats(hall.splats, place);
  const toLayout = CAPTURE_TO_LAYOUT;
  const capture = transformSplats(layoutHall, invertTransform(toLayout));
  return { bytes: encodeSplatFile(capture, 'ply'), toLayout, count: capture.count };
}

describe('loadSplatBackdrop in a FlowView', () => {
  it('loads, lines up, reports progress, and is never picked: loads and equipment are picked through it', async () => {
    const { v, renderer } = makeView();
    v.seek(10);
    const { bytes, toLayout, count } = hallAround();
    const phases: string[] = [];
    let lastFraction = 0;
    const b = await loadSplatBackdrop(v, bytes, {
      spark: sparkForNode(),
      fileName: 'hall.ply',
      alignment: toLayout,
      onProgress: (p) => {
        expect(p.fraction).toBeGreaterThanOrEqual(lastFraction);
        lastFraction = p.fraction;
        phases.push(p.phase);
      },
    });
    expect(lastFraction).toBe(1);
    expect(phases[0]).toBe('renderer');
    expect(phases.at(-1)).toBe('done');
    expect(b.format).toBe('ply');
    expect(b.stats).toEqual({ total: count, inCrop: count, shown: count, capped: false });
    // In the scene, not in the equipment.
    expect(b.object.parent).toBe(v.scene);
    let inEquipment = false;
    v.equipment.traverse((o) => (inEquipment ||= o === b.object));
    expect(inEquipment).toBe(false);
    // The aligned group carries the transform: a splat's centre lands where the layout says.
    const mesh = b.object.getObjectByName('openflow3d-splat-mesh')!;
    mesh.updateWorldMatrix(true, false);
    const c0 = new Vector3(b.splats.positions[0], b.splats.positions[1], b.splats.positions[2]).applyMatrix4(mesh.matrixWorld);
    const want = applyTransform(toLayout, [b.splats.positions[0]!, b.splats.positions[1]!, b.splats.positions[2]!]);
    expect(c0.distanceTo(new Vector3(...want))).toBeLessThan(1e-4);

    // A ray through the whole scene hits nothing of the backdrop (its walls surround the camera).
    const rc = new Raycaster();
    rc.setFromCamera(new Vector2(0, 0), v.camera);
    const hits = rc.intersectObject(v.scene, true);
    const ofBackdrop = (o: Object3D | null): boolean => !!o && (o === b.object || o.name === 'openflow3d-splat-renderer' || ofBackdrop(o.parent));
    expect(hits.filter((h) => ofBackdrop(h.object))).toEqual([]);
    // The stand-ins answer every ray unless switched off, as the real ones would (the stand-in proves the test can see a hit).
    const probe = new (sparkForNode().SplatMesh)({ packedSplats: (mesh as Loose).packedSplats });
    const probeHits: Loose[] = [];
    probe.raycast(rc, probeHits);
    expect(probeHits.length).toBe(1);

    // The load is still picked, and a click on the station still picks the station.
    const load = [...v.sim.loads].find((l) => v.sim.poseOf(l))!;
    const p = v.sim.poseOf(load)!;
    const at = pixel(v, { x: p.x, y: p.y + load.height / 2, z: p.z });
    expect(v.pickAt(at.x, at.y)).toBe(load.id);
    v.select(null);
    const st = pixel(v, { x: 10, y: 0.9, z: 0 });
    renderer.domElement.dispatchEvent(new MouseEvent('pointerdown', { clientX: st.x, clientY: st.y }));
    renderer.domElement.dispatchEvent(new MouseEvent('pointerup', { clientX: st.x, clientY: st.y }));
    expect(v.picked).toMatchObject({ kind: 'equipment', id: 'st' });
    b.dispose();
    expect(b.object.parent).toBeNull();
    expect(v.scene.getObjectByName('openflow3d-splat-renderer')).toBeUndefined();
  });

  it('opacity and on/off, and plan view fades (or hides) it', async () => {
    const { v } = makeView();
    const { bytes, toLayout } = hallAround();
    const b = await loadSplatBackdrop(v, bytes, { spark: sparkForNode(), fileName: 'hall.ply', alignment: toLayout, opacity: 0.8 });
    const mesh = b.object.getObjectByName('openflow3d-splat-mesh') as Loose;
    expect(mesh.opacity).toBeCloseTo(0.8);
    v.setView('plan');
    expect(mesh.opacity).toBeCloseTo(0.8 * 0.35);
    expect(b.object.visible).toBe(true);
    b.plan = 'hide';
    expect(b.object.visible).toBe(false);
    v.setView('orbit');
    expect(b.object.visible).toBe(true);
    expect(mesh.opacity).toBeCloseTo(0.8);
    b.opacity = 0.5;
    expect(mesh.opacity).toBeCloseTo(0.5);
    b.visible = false;
    expect(b.object.visible).toBe(false);
    expect(mesh.visible).toBe(false);
    expect(() => (b.opacity = 3)).toThrow(/opacity must be a number from 0 to 1/);
    expect(() => ((b as Loose).plan = 'dim')).toThrow(/plan must be 'hide', 'fade' or 'show'/);
    b.dispose();
  });

  it('crop, caps and the saved alignment file', async () => {
    const { v } = makeView();
    const { bytes, toLayout, count } = hallAround();
    // An alignment file as readSplatAlignment returns it (with residuals), as a page passes it.
    const read = readSplatAlignment(JSON.stringify(makeSplatAlignment({ transform: toLayout })));
    const b = await loadSplatBackdrop(v, bytes, { spark: sparkForNode(), fileName: 'hall.ply', alignment: read, maxSplats: 1000 });
    expect(b.stats).toMatchObject({ total: count, shown: 1000, capped: true });
    const mesh = () => b.object.getObjectByName('openflow3d-splat-mesh') as Loose;
    expect(mesh().packedSplats.numSplats).toBe(1000);
    const s = await b.setCaps({ maxSplats: 100_000 });
    expect(s.shown).toBe(count);
    // Cut away the ceiling (6 m) and keep the inside.
    const cropped = await b.setCrop({ min: [-9.5, -0.5, -9.5], max: [19.5, 5, 9.5] });
    expect(cropped.inCrop).toBeLessThan(count * 0.8);
    expect(mesh().packedSplats.numSplats).toBe(cropped.shown);
    let top = -Infinity;
    const m = mesh();
    m.updateWorldMatrix(true, false);
    m.packedSplats.forEachSplat((_i: number, c: Vector3) => (top = Math.max(top, c.clone().applyMatrix4(m.matrixWorld).y)));
    expect(top).toBeLessThan(5.01);
    const file = b.toAlignmentFile('hall.ply');
    expect(file).toMatchObject({ version: 1, splat: 'hall.ply', crop: { min: [-9.5, -0.5, -9.5], max: [19.5, 5, 9.5] } });
    expect(readSplatAlignment(JSON.parse(JSON.stringify(file))).transform.scale).toBeCloseTo(toLayout.scale, 9);
    b.dispose();
    await expect(b.setCrop(null)).rejects.toThrow(/after dispose/);
  });

  it('packed formats go through the renderer package; cancel, maxBytes and bad input are refused', async () => {
    const { v } = makeView();
    const { bytes: ply, toLayout } = hallAround();
    const asSplat = encodeSplatFile(await decodePly(ply), 'splat');
    const spark = sparkForNode();
    const b = await loadSplatBackdrop(v, asSplat, { spark, fileName: 'hall.spz', alignment: toLayout });
    expect(b.format).toBe('spz');
    expect(b.splats.count).toBe(asSplat.length / 32);
    b.dispose();
    const ac = new AbortController();
    ac.abort();
    await expect(loadSplatBackdrop(v, ply, { spark, fileName: 'hall.ply', signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
    const late = new AbortController();
    const p = loadSplatBackdrop(v, ply, { spark, fileName: 'hall.ply', signal: late.signal, onProgress: (q) => q.phase === 'select' && late.abort() });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(v.scene.getObjectByName('openflow3d-splat-backdrop')).toBeUndefined();
    expect(v.scene.getObjectByName('openflow3d-splat-renderer')).toBeUndefined();
    // Cancelled while the splats are being handed to the renderer: nothing is left behind.
    const during = new AbortController();
    class SlowPacked extends spark.PackedSplats {
      constructor(opts: Loose = {}) {
        super({ ...opts, construct: async (ps: Loose) => (await opts.construct?.(ps), during.abort()) });
      }
    }
    await expect(loadSplatBackdrop(v, ply, { spark: { ...spark, PackedSplats: SlowPacked }, fileName: 'hall.ply', signal: during.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(v.scene.getObjectByName('openflow3d-splat-backdrop')).toBeUndefined();
    expect(v.scene.getObjectByName('openflow3d-splat-renderer')).toBeUndefined();
    await expect(loadSplatBackdrop(v, ply, { spark, fileName: 'hall.ply', maxBytes: 1000 })).rejects.toThrow(/more than maxBytes/);
    await expect(loadSplatBackdrop(v, new Uint8Array(64), { spark })).rejects.toThrow(/cannot tell the file's format/);
    await expect(loadSplatBackdrop(v, ply, { spark, format: 'obj' as Loose })).rejects.toThrow(/format must be one of ply, splat, ksplat, spz/);
    await expect(loadSplatBackdrop({} as Loose, ply)).rejects.toThrow(/must be a FlowView/);
    const webgpu = { ...v, scene: v.scene, on: v.on.bind(v), renderer: {} } as Loose;
    await expect(loadSplatBackdrop(webgpu, ply, { spark })).rejects.toThrow(/need a view drawn with WebGL/);
  });

  it('without the package installed, loading says how to install it', async () => {
    const { v } = makeView();
    setSparkImporter(() => Promise.reject(new Error('not found')));
    try {
      await expect(loadSplatBackdrop(v, hallAround().bytes, { fileName: 'hall.ply' })).rejects.toBeInstanceOf(SplatRendererMissingError);
    } finally {
      setSparkImporter(undefined);
    }
  });
});
