// openflow3d/cameras without a page: lens and pose maths, the cameras file's
// validation and schema, coverage with occlusion, the visibility matrix, the
// camera_coverage tool, editing, export and USD text. Sensitive cameras are
// checked on every path that sends cameras out.
import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { Simulation } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/build.js';
import {
  CAMERA_COVERAGE_TOOL,
  CameraEdits,
  type CameraSpec,
  type CamerasFile,
  aimAt,
  animatedCamerasUsda,
  cameraCoverage,
  cameraCoverageAnswer,
  cameraObject,
  cameraPose,
  camerasForExport,
  camerasJsonSchema,
  camerasSeeing,
  camerasStageUsda,
  distort,
  everySeenBy,
  exportCameras,
  frustumTangents,
  intrinsicsFromFov,
  isSensitive,
  lensAttributesUsd,
  lensOf,
  pixelRay,
  poseAxes,
  projectCamera,
  staticPose,
  undistort,
  validateCameras,
  verticalFov,
  visibilityMatrix,
} from '../src/cameras/index.js';
import { Timeline } from '../src/core/index.js';
import { BoxGeometry, Mesh, MeshStandardMaterial, Scene } from 'three';
import { unzipSync, strFromU8 } from 'three/examples/jsm/libs/fflate.module.js';
import { exportUSDZWithCameras } from '../src/cameras/index.js';
import { siteCameras, siteScenario } from './helpers/cameras-site.js';

const built = () => {
  const spec = siteScenario();
  const sim = new Simulation({ seed: 1 });
  buildScenario(sim, spec);
  return { spec, sim };
};
const only = (file: CamerasFile, ...ids: string[]): CamerasFile => ({ ...file, list: file.list.filter((c) => ids.includes(c.id)) });

/** Pixel of a world point through a three.js camera (u right, v down). */
function threePixel(cam: PerspectiveCamera, p: [number, number, number], w: number, h: number): [number, number] {
  const v = new Vector3(...p).project(cam);
  return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h];
}

describe('lens and pose', () => {
  it("builds intrinsics from a field of view exactly as openflow3d/synth's frame metadata does", () => {
    // synth (frame.ts): fy = height / 2 / tan(fov · π / 360) / zoom, fx = fy, cx = width / 2, cy = height / 2.
    for (const [fov, w, h] of [[60, 1920, 1080], [45, 640, 480], [90, 300, 300]] as const) {
      const k = intrinsicsFromFov(fov, w, h);
      const fy = h / 2 / Math.tan((fov * Math.PI) / 360);
      expect(k).toEqual({ fx: fy, fy, cx: w / 2, cy: h / 2, width: w, height: h });
      expect(verticalFov(k)).toBeCloseTo(fov, 10);
      // The same picture through three.js's camera with that fov.
      const cam = new PerspectiveCamera(fov, w / h, 0.1, 100);
      cam.position.set(1, 2, 3);
      cam.lookAt(4, 1, -2);
      cam.updateMatrixWorld(true);
      const pose = { position: [1, 2, 3] as [number, number, number], ...aimAt([1, 2, 3], [4, 1, -2]), roll: 0 };
      const lens = lensOf({ lens: { fov, width: w, height: h } });
      for (const p of [[4, 1, -2], [5, 0, -1], [2, 3, -6]] as [number, number, number][]) {
        const ours = projectCamera(pose, lens, p)!;
        const [u, v] = threePixel(cam, p, w, h);
        expect(ours.u).toBeCloseTo(u, 6);
        expect(ours.v).toBeCloseTo(v, 6);
      }
    }
  });

  it('projects through full intrinsics (off-centre principal point, fx ≠ fy) the same as the three.js camera it makes', () => {
    const spec: CameraSpec = { id: 'c', kind: 'other', position: [0, 3, 0], pan: 30, tilt: -20, roll: 7, lens: { fx: 1000, fy: 1100, cx: 900, cy: 600, width: 1920, height: 1080 } };
    const pose = staticPose(spec);
    const lens = lensOf(spec);
    const cam = cameraObject(spec, pose, lens);
    for (const p of [[5, 1, 3], [6, 0, 1], [4, 2, 4], [8, -1, 6]] as [number, number, number][]) {
      const ours = projectCamera(pose, lens, p)!;
      const [u, v] = threePixel(cam, p, 1920, 1080);
      expect(Math.abs(ours.u - u)).toBeLessThan(1e-6);
      expect(Math.abs(ours.v - v)).toBeLessThan(1e-6);
      // And back: the ray through that pixel passes through the point.
      const d = pixelRay(pose, lens, ours.u, ours.v);
      const to = p.map((x, i) => x - pose.position[i]!);
      const n = Math.hypot(...to);
      for (let i = 0; i < 3; i++) expect(d[i]!).toBeCloseTo(to[i]! / n, 9);
    }
  });

  it('has orthonormal axes, with roll turning the picture clockwise as seen from behind', () => {
    const a = poseAxes({ pan: 37, tilt: -25, roll: 0 });
    const dot = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * y[i]!, 0);
    for (const v of [a.right, a.up, a.forward]) expect(Math.hypot(...v)).toBeCloseTo(1, 12);
    expect(dot(a.right, a.up)).toBeCloseTo(0, 12);
    expect(dot(a.right, a.forward)).toBeCloseTo(0, 12);
    expect(a.right[1]).toBeCloseTo(0, 12); // level before roll
    const r = poseAxes({ pan: 0, tilt: 0, roll: 90 });
    // Looking along +x with +z to the right: rolled 90° clockwise, the picture's up is +z.
    expect(r.up[2]).toBeCloseTo(1, 12);
    // Straight down still has a right, from the pan.
    expect(poseAxes({ pan: 90, tilt: -90, roll: 0 }).right).toEqual([-1, 0, expect.closeTo(0, 12)]);
  });

  it('undoes Brown and fisheye distortion to well under a pixel, and projects a fisheye beyond 90°', () => {
    const brown = { model: 'brown' as const, k1: -0.28, k2: 0.09, k3: -0.01, p1: 0.001, p2: -0.0007 };
    const fish = { model: 'fisheye' as const, k1: 0.05, k2: -0.01, k3: 0.002, k4: 0 };
    for (const d of [brown, fish])
      for (const [x, y] of [[0.3, -0.2], [-0.6, 0.4], [0, 0], [0.8, 0.1]] as const) {
        const [xd, yd] = distort(x, y, d);
        const [ux, uy] = undistort(xd, yd, d);
        expect(Math.abs(ux - x) * 1000).toBeLessThan(1e-6);
        expect(Math.abs(uy - y) * 1000).toBeLessThan(1e-6);
      }
    const lens = lensOf({ lens: { fx: 300, fy: 300, width: 1200, height: 1200, distortion: fish } });
    const pose = { position: [0, 0, 0] as [number, number, number], pan: 0, tilt: 0, roll: 0 };
    // 100° off the axis (behind the image plane): a pinhole can't, a fisheye can.
    const behind: [number, number, number] = [Math.cos((100 * Math.PI) / 180), 0, Math.sin((100 * Math.PI) / 180)];
    const px = projectCamera(pose, lens, behind)!;
    expect(px).not.toBeNull();
    const back = pixelRay(pose, lens, px.u, px.v);
    for (let i = 0; i < 3; i++) expect(back[i]!).toBeCloseTo(behind[i]!, 8);
    expect(projectCamera(pose, lensOf({}), behind)).toBeNull();
    // Barrel distortion widens the frustum the picture covers.
    const t0 = frustumTangents(lensOf({ lens: { fov: 60 } }));
    const t1 = frustumTangents(lensOf({ lens: { fov: 60, distortion: { model: 'brown', k1: -0.2 } } }));
    expect(t1.right).toBeGreaterThan(t0.right);
  });

  it('puts an attached camera on its equipment, turning with it', () => {
    const { sim } = built();
    const c = siteCameras().list.find((x) => x.id === 'amr-cam')!;
    const p = cameraPose(c, sim);
    const fleet = [...sim.nodes].find((n) => n.id === 'amr') as unknown as { vehicles: { pos: { x: number; y: number; z: number }; yaw: number }[] };
    const v = fleet.vehicles[0]!;
    expect(p.position[0]).toBeCloseTo(v.pos.x + 0.3 * Math.cos(v.yaw), 12);
    expect(p.position[1]).toBeCloseTo(v.pos.y + 1.2, 12);
    expect(p.position[2]).toBeCloseTo(v.pos.z + 0.3 * Math.sin(v.yaw), 12);
    expect(p.pan).toBeCloseTo((v.yaw * 180) / Math.PI, 12);
    expect(() => cameraPose(c, null)).toThrow(/needs the simulation/);
  });
});

describe('the cameras file', () => {
  it('validates the example and names each problem by its path', () => {
    expect(validateCameras(siteCameras(), siteScenario())).toEqual([]);
    const bad = siteCameras() as unknown as { list: Record<string, unknown>[]; zones: unknown[] };
    bad.list.push(
      { id: 'sec-south', kind: 'security', position: [0, 3, 0] },
      { id: 'x1', kind: 'securty', position: [0, 3, 0], target: [0, 3, 0] },
      { id: 'x2', kind: 'other', position: [0, 3, 0], lens: { fov: 60, fx: 900, fy: 900 } },
      { id: 'x3', kind: 'other', position: [0, 3, 0], lens: { fx: 900 } },
      { id: 'x4', kind: 'other', position: [0, 3, 0], lens: { fov: 60, distortion: { model: 'brown', k1: -2 } } },
      { id: 'x5', kind: 'other', position: [0, 3, 0], pan: 100, mount: { type: 'ptz', pan: [-45, 45] } },
      { id: 'x6', kind: 'other', mount: { type: 'attached', to: 'amr/7' } },
      { id: 'x7', kind: 'other', mount: { type: 'attached', to: 'pik' } },
      { id: 'x8', kind: 'other', position: [0, 3, 0], mount: { type: 'attached', to: 'A1/lift/0' } },
      { id: 'x9', kind: 'other', position: [0, 3, 0], zone: 'nowhere', tilt: 120, lense: {} },
    );
    const msgs = validateCameras(bad, siteScenario()).map((i) => `${i.path}: ${i.message}`);
    const has = (re: RegExp) => expect(msgs.some((m) => re.test(m)), `${re} in\n${msgs.join('\n')}`).toBe(true);
    has(/^list\[4\]\.id: "sec-south" is used by another camera/);
    // Word for word as docs/cameras.md shows it.
    has(/^list\[5\]\.kind: must be one of security, tracking, inspection, other \(did you mean "security"\?\)$/);
    has(/^list\[5\]\.target: must not be the camera's own position/);
    has(/^list\[6\]\.lens\.fov: give fov or fx and fy, not both/);
    has(/^list\[7\]\.lens\.fy: give fx and fy together/);
    has(/^list\[8\]\.lens\.distortion: folds back before the picture's corners/);
    has(/^list\[9\]\.mount\.pan: the camera points at pan 100°, outside its limits \[-45, 45\]/);
    has(/^list\[10\]\.mount\.to: "amr" has vehicles 0 to 1, not "7"/);
    has(/^list\[10\]\.position: required|^list\[11\]\.mount\.to: unknown equipment "pik" \(did you mean "pick"\?/);
    has(/^list\[11\]\.mount\.to: unknown equipment "pik" \(did you mean "pick"\?/);
    has(/^list\[12\]\.position: an attached camera has no position of its own/);
    has(/^list\[13\]\.zone: unknown zone "nowhere"/);
    has(/^list\[13\]\.tilt: must be degrees from -90/);
    has(/^list\[13\]\.lense: unknown field \(did you mean "lens"\?\)/);
    expect(validateCameras({ cameras: 2, list: [] }, null)).toEqual([{ path: '$.cameras', message: expect.stringMatching(/must be 1/) }]);
    // The scenario's own problems come first, under "scenario.".
    expect(validateCameras(siteCameras(), { version: 1, nodes: 'x' })[0]!.path).toMatch(/^scenario\./);
  });

  it('agrees with its JSON Schema on field names', () => {
    const props = (camerasJsonSchema as { properties: Record<string, { items?: { properties?: Record<string, unknown> } }> }).properties;
    for (const k of Object.keys(props)) expect(validateCameras({ cameras: 1, list: [], [k]: k === 'cameras' ? 1 : undefined }, null).filter((i) => /unknown field/.test(i.message))).toEqual([]);
    const camFields = Object.keys(props.list!.items!.properties!);
    const c: Record<string, unknown> = Object.fromEntries(camFields.map((k) => [k, undefined]));
    Object.assign(c, { id: 'a', kind: 'other', position: [0, 1, 0] });
    expect(validateCameras({ cameras: 1, list: [c] }, null)).toEqual([]);
    expect(Object.keys(camerasJsonSchema)).toContain('$id');
  });

  it('makes security cameras sensitive by default, and the file flag wins', () => {
    expect(isSensitive({ kind: 'security' })).toBe(true);
    expect(isSensitive({ kind: 'security', sensitive: false })).toBe(false);
    expect(isSensitive({ kind: 'tracking' })).toBe(false);
    expect(isSensitive({ kind: 'inspection', sensitive: true })).toBe(true);
  });
});

describe('coverage', () => {
  it("makes the cell coarser for a large hall with cell: 'auto', and keeps 0.5 m where it fits", () => {
    const file: CamerasFile = { cameras: 1, list: [{ id: 'c', kind: 'inspection', position: [0, 4, 0], target: [1, 0, 1] }] };
    expect(() => cameraCoverage(file, { bounds: [0, 0, 320, 320] })).toThrow(/over the limit/);
    const r = cameraCoverage(file, { bounds: [0, 0, 320, 320], cell: 'auto' });
    expect(r.cell).toBe(0.51); // 628 × 628 = 394,384 cells; 0.5 m would be 640 × 640
    expect(Math.ceil(320 / r.cell) ** 2).toBeLessThanOrEqual(400_000);
    expect(Math.ceil(320 / (r.cell - 0.01)) ** 2).toBeGreaterThan(400_000);
    expect(cameraCoverage(file, { bounds: [0, 0, 20, 10], cell: 'auto' }).cell).toBe(0.5);
    expect(cameraCoverage(file, { bounds: [0, 0, 100, 100], cell: 'auto', maxCells: 100 }).cell).toBe(10);
    expect(() => cameraCoverage(file, { cell: 'big' as never })).toThrow(/or 'auto'/);
  });

  it('finds the blind spot behind the rack: the security camera south of the aisle sees none of the floor north of it', () => {
    const { sim } = built();
    const file = only(siteCameras(), 'sec-south');
    const r = cameraCoverage(file, { sim });
    const north = r.zones.find((z) => z.id === 'north')!;
    const south = r.zones.find((z) => z.id === 'south')!;
    expect(north.area).toBe(40.5); // 9 m × 4.5 m of open floor
    expect(north.share).toBe(0);
    // Its lens sees the far half of the south zone; the near edge is under it.
    expect(south.share).toBeGreaterThan(0.5);
    // One blind spot: the whole north zone, where the rack hides it.
    const spots = r.blindSpots.filter((b) => b.zone === 'north');
    expect(spots).toHaveLength(1);
    expect(spots[0]).toMatchObject({ area: 40.5, bounds: [3, -6, 12, -1.5] });
    // Without the racks (no simulation) the same camera sees most of the north zone: the rack is what hides it.
    const open = cameraCoverage(file, {});
    expect(open.zones.find((z) => z.id === 'north')!.share).toBeGreaterThan(0.6);
    // A wall in the cameras file hides floor too.
    const walled = cameraCoverage({ ...file, occluders: [{ type: 'wall', from: [2, 3.2], to: [13, 3.2], height: 4 }] }, {});
    expect(walled.zones.find((z) => z.id === 'south')!.share).toBeLessThan(0.5);
  });

  it('counts cells seen twice, keeps footprints per camera, and leaves sensitive cameras out when asked', () => {
    const { sim } = built();
    const r = cameraCoverage(siteCameras(), { sim, includeSensitive: false });
    expect(r.sensitiveLeftOut).toBe(1);
    expect(r.cameras.map((c) => c.id)).not.toContain('sec-south');
    expect(r.footprints.has('sec-south')).toBe(false);
    const all = cameraCoverage(siteCameras(), { sim });
    expect(all.cameras.map((c) => c.id)).toEqual(['sec-south', 'trk-front', 'insp-pick', 'amr-cam']);
    let twice = 0;
    for (let i = 0; i < all.counts.length; i++) {
      const n = [...all.footprints.values()].reduce((s, f) => s + f[i]!, 0);
      if (all.counts[i] !== 255) expect(all.counts[i]).toBe(n);
      if (all.counts[i] !== 255 && n >= 2) twice++;
    }
    expect(twice).toBeGreaterThan(0);
    // Same input, same answer.
    const again = cameraCoverage(siteCameras(), { sim });
    expect(Array.from(again.counts)).toEqual(Array.from(all.counts));
    expect(again.blindSpots).toEqual(all.blindSpots);
  });

  it('lists which cameras see which equipment, and checks every lift is seen by two', () => {
    const { sim } = built();
    const m = visibilityMatrix(siteCameras(), sim);
    expect(camerasSeeing(m, 'A1/lift/0').map((c) => c.id)).toEqual(['trk-front']);
    expect(camerasSeeing(m, 'pick').map((c) => c.id)).toContain('insp-pick');
    expect(m.cameras.find((c) => c.id === 'trk-front')!.sees).toEqual(expect.arrayContaining(['A1/lift/0', 'A1/lift/1']));
    const two = everySeenBy(m, 2, 'lift');
    expect(two).toEqual({ ok: false, checked: 2, short: [{ id: 'A1/lift/0', cameras: 1 }, { id: 'A1/lift/1', cameras: 1 }] });
    expect(everySeenBy(m, 1, 'lift').ok).toBe(true);
    // A second tracking camera on the other side of the lifts makes it two.
    const more = siteCameras();
    more.list.push({ id: 'trk-2', kind: 'tracking', position: [-1.5, 4, -3], target: [0.4, 1.5, 0] });
    expect(everySeenBy(visibilityMatrix(more, sim), 2, 'lift').ok).toBe(true);
    // The camera on the rack's far side doesn't see the lifts through the racks.
    const behind = (z: number): CamerasFile => ({ cameras: 1, list: [{ id: 'behind', kind: 'other', position: [14, 1.5, z], target: [0, 1.5, 0] }] });
    expect(camerasSeeing(visibilityMatrix(behind(3), sim), 'A1/lift/0')).toEqual([]);
    // Straight down the aisle, between the racks, it does.
    expect(camerasSeeing(visibilityMatrix(behind(0), sim), 'A1/lift/0').map((c) => c.id)).toEqual(['behind']);
    expect(visibilityMatrix(siteCameras(), sim, { includeSensitive: false }).cameras.map((c) => c.id)).not.toContain('sec-south');
  });
});

describe('the camera_coverage tool', () => {
  it('answers the same questions and leaves sensitive cameras out unless the host allows them', () => {
    const ctx = { scenario: siteScenario(), cameras: siteCameras() };
    const a = cameraCoverageAnswer({ equipment: 'A1/lift/0', group: 'lift', atLeast: 2 }, ctx);
    expect(a.sensitiveLeftOut).toBe(1);
    expect(JSON.stringify(a)).not.toContain('sec-south');
    expect(JSON.stringify(a)).not.toContain('South wall');
    expect(a.equipment).toEqual({ id: 'A1/lift/0', seenBy: [{ id: 'trk-front', share: 1 }] });
    expect(a.group).toMatchObject({ group: 'lift', atLeast: 2, ok: false, checked: 2 });
    const b = cameraCoverageAnswer({}, { ...ctx, includeSensitive: true });
    expect(b.sensitiveLeftOut).toBe(0);
    expect(JSON.stringify(b)).toContain('sec-south');
    expect(() => cameraCoverageAnswer({ equipment: 'nope' }, ctx)).toThrow(/no equipment "nope"/);
    expect(() => cameraCoverageAnswer({ cel: 1 }, ctx)).toThrow(/unknown argument "cel"/);
    expect(() => cameraCoverageAnswer({}, { ...ctx, cameras: { cameras: 1, list: [{ id: 'q', kind: 'x' }] } })).toThrow(/list\[0\]\.kind/);
    expect(CAMERA_COVERAGE_TOOL.name).toBe('camera_coverage');
    expect(Object.keys(CAMERA_COVERAGE_TOOL.parameters.properties)).toEqual(['equipment', 'group', 'atLeast', 'cell', 'height', 'top']);
  });
});

describe('export, editing and USD', () => {
  it('leaves sensitive cameras out of exports unless asked, and never changes the file given', () => {
    const file = siteCameras();
    const before = JSON.stringify(file);
    expect(camerasForExport(file).list.map((c) => c.id)).toEqual(['trk-front', 'insp-pick', 'amr-cam']);
    expect(camerasForExport(file, { includeSensitive: true }).list).toHaveLength(4);
    expect(JSON.parse(exportCameras(file)).list.some((c: CameraSpec) => c.id === 'sec-south')).toBe(false);
    expect(JSON.parse(exportCameras(file)).zones).toHaveLength(2);
    expect(JSON.stringify(file)).toBe(before);
    expect(() => camerasForExport(file, { includeSensitive: 'yes' as never })).toThrow(/true or false/);
  });

  it('refuses positions and angles that are not finite numbers, before anything changes', () => {
    const e = new CameraEdits(only(siteCameras(), 'trk-front'));
    const before = JSON.stringify(e.file);
    expect(() => e.place({ kind: 'other', position: [NaN, 4, 0] })).toThrow(/^CameraEdits\.place: position\[0\] must be a finite number, got null/);
    expect(() => e.place({ kind: 'other' } as never)).toThrow(/^CameraEdits\.place: position must be \[x, y, z\] in metres/);
    expect(() => e.place({ kind: 'other', position: [0, 4, 0], target: [0, Infinity, 1] })).toThrow(/^CameraEdits\.place: target\[1\] must be a finite number/);
    expect(() => e.move('trk-front', { x: NaN, z: 0 })).toThrow(/^CameraEdits\.move: x must be a finite number/);
    expect(() => e.move('trk-front', undefined as never)).toThrow(/^CameraEdits\.move: give \{ x, z, y\? \}/);
    expect(() => e.aim('trk-front', [1, 0] as never)).toThrow(/^CameraEdits\.aim: target must be \[x, y, z\]/);
    expect(() => e.point('trk-front', 10, NaN)).toThrow(/^CameraEdits\.point: tilt must be a finite number/);
    expect(JSON.stringify(e.file)).toBe(before);
    expect(e.canUndo).toBe(false);
  });

  it('places, moves and aims cameras with undo and redo, and exports without sensitive ones', () => {
    const e = new CameraEdits(only(siteCameras(), 'trk-front'));
    const seen: number[] = [];
    e.onChange((f) => seen.push(f.list.length));
    const id = e.place({ kind: 'security', position: [1, 4, 2] });
    expect(id).toBe('cam2');
    e.move(id, { x: 3, z: 4 });
    e.aim(id, [5, 0, 4]);
    expect(e.cameras.find((c) => c.id === id)).toEqual({ id, kind: 'security', position: [3, 4, 4], target: [5, 0, 4] });
    expect(e.aimOf(id).pan).toBeCloseTo(0, 9);
    e.point(id, 90, -30);
    expect(e.cameras.find((c) => c.id === id)).toEqual({ id, kind: 'security', position: [3, 4, 4], pan: 90, tilt: -30 });
    expect(e.undo()).toBe(true);
    expect(e.cameras.find((c) => c.id === id)!.target).toEqual([5, 0, 4]);
    expect(e.redo()).toBe(true);
    expect(e.problems(siteScenario())).toEqual([]);
    expect(JSON.parse(e.export()).list.map((c: CameraSpec) => c.id)).toEqual(['trk-front']);
    expect(JSON.parse(e.export({ includeSensitive: true })).list).toHaveLength(2);
    e.remove(id);
    expect(seen).toEqual([2, 2, 2, 2, 2, 2, 1]);
    expect(() => e.aim('trk-front', [-1.5, 5, 0])).toThrow(/own position/);
  });

  it('writes USD camera prims whose lens gives the same field of view, sampled over time for attached cameras', () => {
    const file = siteCameras();
    const { sim } = built();
    const text = camerasStageUsda(file, { sim });
    expect(text).toMatch(/^#usda 1\.0/);
    expect(text).not.toContain('sec_south'); // sensitive: left out
    expect(camerasStageUsda(file, { sim, includeSensitive: true })).toContain('def Camera "sec_south"');
    for (const id of ['trk_front', 'insp_pick', 'amr_cam']) expect(text).toContain(`def Camera "${id}"`);
    const lens = lensOf(file.list[1]!);
    const a = lensAttributesUsd(lens) as Record<'horizontalAperture' | 'verticalAperture' | 'focalLength', number>;
    // Same angles: half-width over focal length is the lens's tangent.
    expect(a.horizontalAperture / 2 / a.focalLength).toBeCloseTo(lens.width / 2 / lens.fx, 12);
    expect(a.verticalAperture / 2 / a.focalLength).toBeCloseTo(lens.height / 2 / lens.fy, 12);
    // A camera on a lift: it rides up and down with it.
    const onLift: CamerasFile = { ...file, list: [...file.list, { id: 'lift-cam', kind: 'inspection', mount: { type: 'attached', to: 'A1/lift/0', offset: [0, 0.5, 0] } }] };
    const tl = new Timeline((s) => buildScenario(s, siteScenario()), { seed: 1 });
    const anim = animatedCamerasUsda(onLift, tl, { end: 120, fps: 0.5 });
    const all = anim
      .split('def Camera "')
      .slice(1)
      .map((p) => [p, p.slice(0, p.indexOf('"')), p.match(/xformOp:transform\.timeSamples = \{([^}]*)\}/)?.[1]] as const)
      .filter((m) => m[2] !== undefined);
    // Only the attached cameras are sampled; the fixed ones have one transform.
    expect(all.map((m) => m[1])).toEqual(['amr_cam', 'lift_cam']);
    const lift = all[1]![2]!.trim().split('\n');
    expect(lift).toHaveLength(61);
    expect(new Set(lift.map((l) => l.replace(/^\s*[\d.]+: /, ''))).size).toBeGreaterThan(1);
    expect(anim).toContain('endTimeCode = 60');
    expect(anim).toContain('timeCodesPerSecond = 0.5');
  });

  it('puts the cameras into a USDZ of the scene as camera prims, without their drawn bodies or sensitive ones', async () => {
    const scene = new Scene();
    scene.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));
    const body = new Mesh(new BoxGeometry(0.2, 0.2, 0.2), new MeshStandardMaterial());
    body.name = 'camera:trk-front';
    scene.add(body);
    const { sim } = built();
    const zip = await exportUSDZWithCameras(scene, siteCameras(), { sim });
    const files = unzipSync(zip);
    const usda = strFromU8(files['model.usda']!);
    expect((usda.match(/def Camera /g) ?? []).length).toBe(3);
    const all = strFromU8(unzipSync(await exportUSDZWithCameras(scene, siteCameras(), { sim, includeSensitive: true }))['model.usda']!);
    expect((all.match(/def Camera /g) ?? []).length).toBe(4);
    // The scene's box is there; the camera's drawn body is not.
    expect(Object.keys(files).filter((k) => k.startsWith('geometries/'))).toHaveLength(1);
  });
});

describe('cameras: round 14 fixes', () => {
  it('USD export gives cameras whose ids clean up alike different prim names, and cleans up the scope path', async () => {
    const C = await import('../src/cameras/index.js');
    const f = {
      cameras: 1,
      list: [
        { id: 'dock-1', kind: 'other', position: [0, 5, 0], pan: 0, tilt: -30 },
        { id: 'dock_1', kind: 'other', position: [9, 5, 0], pan: 90, tilt: -30 },
        { id: 'dock.1', kind: 'other', position: [3, 5, 0], pan: 90, tilt: -30 },
        { id: 'dock_1_2', kind: 'other', position: [6, 5, 0], pan: 90, tilt: -30 },
      ],
    };
    expect(C.validateCameras(f as never, null)).toEqual([]);
    const usda = C.camerasStageUsda(f as never, { scope: '/World/My Cameras' });
    const names = [...usda.matchAll(/def Camera "([^"]+)"/g)].map((m) => m[1]);
    expect(names).toHaveLength(4);
    expect(new Set(names).size).toBe(4);
    expect(usda).toContain('def Scope "My_Cameras"');
    // Every camera keeps its own id.
    for (const c of f.list) expect(usda).toContain(`string openflow3dId = "${c.id}"`);
  });

  it('refuses a stream with a token after # or a signed-URL parameter', async () => {
    const C = await import('../src/cameras/index.js');
    const base = (stream: string) => ({ cameras: 1, list: [{ id: 'c1', kind: 'other', position: [0, 5, 0], stream }] });
    const msgs = (stream: string) => C.validateCameras(base(stream) as never, null).map((p: { message: string }) => p.message).join(' ');
    expect(msgs('whep:https://cam.example/live#access_token=SECRET')).toMatch(/must not carry a secret \("access_token"/);
    expect(msgs('hls:https://b.s3.example/x.m3u8?X-Amz-Signature=abc&X-Amz-Credential=AK')).toMatch(/must not carry a secret \("X-Amz-Signature"/);
    expect(msgs('whep:https://cam.example/live?token=SECRET')).toMatch(/must not carry a secret/);
    // A fragment that is only a place in the page, and a plain query, are fine.
    expect(msgs('hls:https://cam.example/live.m3u8?quality=hd#t=10')).toBe('');
  });
});
