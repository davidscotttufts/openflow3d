// Seeing inside: a dollhouse cutaway that lifts storeys and roofs off by time,
// walls that fade when they stand between the camera and what it looks at,
// and a plain building shell to use them on. All of it is set from the time
// and the camera pose alone (nothing eases frame to frame), so the same t
// gives the same picture.
import { Box3, BoxGeometry, Group, type Material, Mesh, MeshStandardMaterial, type Object3D, Vector3 } from 'three';
import { floorCuts, floorMesh } from '../three/ground.js';
import { type Ease, type Keyed, ease, keyedAt } from './math.js';

export interface DollhouseOptions {
  /** How open the cutaway is, 0 (closed) to 1 (fully lifted): a constant or [time, value] keys. */
  open: Keyed;
  /** How far each storey above the ground one rises per storey, fully open, m. Default 6. */
  lift?: number;
  /** How far the top parts lead the lower ones (0: all together; 1: one after another). Default 0.35. */
  stagger?: number;
  /** Opacity of a fully lifted part (1: no fade). Default 0.85. */
  fade?: number;
  ease?: Ease;
}

/**
 * A dollhouse cutaway: `parts` from the bottom up (the ground storey, the
 * storeys above, the roof last). As `open` goes from 0 to 1, every part above
 * the ground storey rises, the roof first, so the camera can look down into
 * each floor. `update(t)` sets every part from its own starting place, so it
 * never accumulates.
 */
export class Dollhouse {
  private readonly base: number[];
  private readonly mats = new Map<Object3D, Fadable[]>();

  constructor(
    readonly parts: readonly Object3D[],
    private opts: DollhouseOptions,
  ) {
    if (!Array.isArray(parts) || !parts.length) throw new RangeError('Dollhouse: give the parts from the bottom up');
    this.base = parts.map((p) => p.position.y);
    // Each part's own materials, so fading one doesn't fade what shares them.
    for (const p of parts) this.mats.set(p, ownMaterials(p));
  }

  /** How far part `i` is lifted at time t, m. Pure. */
  liftAt(i: number, t: number): number {
    const n = this.parts.length;
    if (i <= 0 || i >= n) return 0;
    const open = Math.min(1, Math.max(0, keyedAt(this.opts.open, t, 'linear')));
    const stagger = Math.min(1, Math.max(0, this.opts.stagger ?? 0.35));
    // Parts above the ground storey, top first: the top starts at once, each lower one `stagger` later.
    const order = n - 1 - i; // 0 for the roof
    const span = 1 + stagger * (n - 2);
    const u = Math.min(1, Math.max(0, open * span - stagger * order));
    return (this.opts.lift ?? 6) * i * ease(this.opts.ease ?? 'smooth', u);
  }

  /** Set every part for time t. */
  update(t: number): void {
    const fade = this.opts.fade ?? 0.85;
    const lift = (this.opts.lift ?? 6) || 1;
    this.parts.forEach((p, i) => {
      const y = this.liftAt(i, t);
      p.position.y = this.base[i]! + y;
      const share = i > 0 ? Math.min(1, y / (lift * i)) : 0;
      setOpacity(this.mats.get(p)!, 1 - (1 - fade) * share, this);
    });
  }

  /** Put every part back and its materials as they were. */
  reset(): void {
    this.parts.forEach((p, i) => {
      p.position.y = this.base[i]!;
      setOpacity(this.mats.get(p)!, 1, this);
    });
  }
}

export interface WallFaderOptions {
  /** Opacity of a wall right in the way. Default 0.12. */
  min?: number;
  /** How far round the line of sight a wall still fades (partly), m. Default 1.5. */
  margin?: number;
  /** How much walls may fade, 0 (not at all) to 1, by time: a constant or [time, value] keys. Default 1. */
  amount?: Keyed;
}

/**
 * Walls that fade while they stand between the camera and what it looks at:
 * each object's bounds are tested against the line from the camera to its
 * target, and the nearer the line passes, the fainter the wall. Pure in the
 * camera pose: the same pose gives the same opacities.
 */
export class WallFader {
  private readonly items: { o: Object3D; box: Box3; mats: Fadable[] }[];

  constructor(
    objects: readonly Object3D[],
    private opts: WallFaderOptions = {},
  ) {
    this.items = objects.map((o) => ({ o, box: new Box3(), mats: ownMaterials(o) }));
    this.refresh();
  }

  /** Measure the walls again (after moving them). */
  refresh(): void {
    for (const it of this.items) {
      it.o.updateMatrixWorld(true);
      it.box.setFromObject(it.o);
    }
  }

  /** How much each wall is faded (0 not at all, 1 fully) for a camera at `from` looking at `to`. */
  amounts(from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }): number[] {
    const margin = Math.max(1e-3, this.opts.margin ?? 1.5);
    const a = new Vector3(from.x, from.y, from.z);
    const b = new Vector3(to.x, to.y, to.z);
    const p = new Vector3();
    const N = 32;
    return this.items.map((it) => {
      // A wall the camera stands inside of, or the target is inside of, still counts: it is in the way.
      let d = Infinity;
      // Leave out the last stretch near the target, so a floor the target stands on doesn't fade.
      for (let k = 0; k <= N; k++) {
        const f = (k / N) * 0.92;
        d = Math.min(d, it.box.distanceToPoint(p.lerpVectors(a, b, f)));
        if (d === 0) break;
      }
      const u = Math.max(0, 1 - d / margin);
      return u * u * (3 - 2 * u);
    });
  }

  /** Fade the walls for a camera at `from` looking at `to`, at time t. */
  update(from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }, t = 0): void {
    const min = Math.min(1, Math.max(0, this.opts.min ?? 0.12));
    const amount = Math.min(1, Math.max(0, keyedAt(this.opts.amount ?? 1, t)));
    this.amounts(from, to).forEach((u, i) => setOpacity(this.items[i]!.mats, 1 - (1 - min) * u * amount, this));
  }

  /** Every wall back to full opacity. */
  reset(): void {
    for (const it of this.items) setOpacity(it.mats, 1, this);
  }
}

type Fadable = Material & { opacity: number; transparent: boolean; depthWrite: boolean };
/** A material's own opacity and drawing mode, and the fade each owner (a Dollhouse, a WallFader) asks of it. */
interface FadeEntry {
  o: number;
  t: boolean;
  w: boolean;
  k: Map<object, number>;
}
const FADES = new WeakMap<Material, FadeEntry>();

/**
 * Give each mesh under `root` its own copy of its material(s), once: a mesh
 * whose material is already its own copy (from another fader) keeps it, so a
 * Dollhouse and a WallFader can fade the same wall together.
 */
function ownMaterials(root: Object3D): Fadable[] {
  const out: Fadable[] = [];
  root.traverse((x) => {
    const mesh = x as Mesh;
    if (!mesh.isMesh) return;
    const own = (m: Material) => {
      if (FADES.has(m)) {
        out.push(m as Fadable);
        return m;
      }
      const c = m.clone() as Fadable;
      FADES.set(c, { o: c.opacity, t: c.transparent, w: c.depthWrite, k: new Map() });
      out.push(c);
      return c;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(own) : own(mesh.material);
  });
  return out;
}

/** Set `owner`'s fade (1 = none) on each material; its opacity is its own times every owner's fade. */
function setOpacity(mats: Fadable[], k: number, owner: object): void {
  for (const m of mats) {
    const e = FADES.get(m)!;
    e.k.set(owner, k);
    let total = 1;
    for (const v of e.k.values()) total *= v;
    const faded = total < 0.999;
    const transparent = faded || e.t;
    const recompile = m.transparent !== transparent;
    m.opacity = e.o * (faded ? total : 1);
    m.transparent = transparent;
    m.depthWrite = faded ? false : e.w;
    if (recompile) m.needsUpdate = true;
  }
}

// ------------------------------------------------------------------ a building shell

/** An opening in a wall: which wall, where along it (its centre, world x or z), how wide and high. */
export interface WallOpening {
  wall: 'x0' | 'x1' | 'z0' | 'z1';
  at: number;
  width?: number;
  height?: number;
  /** What stands in it, in a 'warehouse' building: 'dock' (a dock door with its shelter, number and lights) or 'door'. Default a plain opening. */
  kind?: 'dock' | 'door';
  /** The sign over a dock door. Default its number along the wall. */
  label?: string;
  /** A shut door fills it (docks the scenario doesn't use are always shut). */
  closed?: boolean;
  /** A trailer stands at this dock door (scenery, with a yard). */
  trailer?: boolean;
}

export interface BuildingShellOptions {
  /** The footprint, world metres: x from x0 to x1, z from z0 to z1. */
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  /** Height to the eaves, m. Default 10. */
  height?: number;
  /** Storeys (equal heights), each a separate part for `Dollhouse`. Default 1. */
  storeys?: number;
  /** Doors and dock openings (in the ground storey). */
  openings?: WallOpening[];
  wallColor?: number;
  roofColor?: number;
  /** Wall and roof thickness, m. Default 0.25. */
  thickness?: number;
  /** 'plain' walls (default), or a 'warehouse': cladding, parapet, dock shelters, lights, roof steel (in a script; see `dressFacade`). */
  style?: 'plain' | 'warehouse';
  /** In a 'warehouse': a panel for the logo beside the docks, its middle at `at` along the wall. false for none. */
  sign?: { at?: number } | false;
  /** In a 'warehouse': a two-storey glass office on the x1 side. Default false. */
  office?: boolean;
}

/** A building shell: one group per storey (its four walls, and the floor slab of storeys above the ground), and the roof. */
export interface BuildingShell {
  group: Group;
  /** Bottom up: each storey, then the roof (for `Dollhouse`). */
  parts: Object3D[];
  /** Every wall piece. */
  walls: Mesh[];
  /** Each storey's four sides, whole (for `WallFader`, so a side fades as one). */
  sides: Object3D[];
  roof: Object3D;
  dispose(): void;
}

/**
 * A plain building round a layout: walls with openings, storeys and a flat
 * roof. Generic cladding colours; for a real building, use your own models
 * with `Dollhouse` and `WallFader` instead. `mats` replaces the wall and roof
 * materials (freed with the shell).
 */
export function buildingShell(o: BuildingShellOptions, mats: { wall?: Material; roof?: Material } = {}): BuildingShell {
  for (const k of ['x0', 'x1', 'z0', 'z1'] as const) if (!Number.isFinite(o?.[k])) throw new RangeError(`buildingShell: ${k} must be a finite number of metres`);
  if (!(o.x1 > o.x0) || !(o.z1 > o.z0)) throw new RangeError('buildingShell: x1 must be > x0 and z1 > z0');
  const H = o.height ?? 10;
  const n = Math.max(1, Math.floor(o.storeys ?? 1));
  const T = o.thickness ?? 0.25;
  if (!(H > 0) || !(T > 0)) throw new RangeError('buildingShell: height and thickness must be > 0');
  const wallMat = mats.wall ?? new MeshStandardMaterial({ color: o.wallColor ?? 0xc9cdd2, roughness: 0.85, metalness: 0.15 });
  const roofMat = mats.roof ?? new MeshStandardMaterial({ color: o.roofColor ?? 0x8e959c, roughness: 0.9, metalness: 0.1 });
  const slabMat = new MeshStandardMaterial({ color: 0xa9adb2, roughness: 0.95 });
  const group = new Group();
  group.name = 'building';
  const parts: Object3D[] = [];
  const walls: Mesh[] = [];
  const sides: Object3D[] = [];
  const h = H / n;
  const piece = (m: Material, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, name: string) => {
    const mesh = new Mesh(new BoxGeometry(x1 - x0, y1 - y0, z1 - z0), m);
    mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = name;
    return mesh;
  };
  for (let s = 0; s < n; s++) {
    const storey = new Group();
    storey.name = `storey:${s}`;
    const y0 = s * h;
    const y1 = y0 + h;
    const openings = s === 0 ? (o.openings ?? []) : [];
    // Each wall: pieces between the openings, and lintels above them.
    const side = (wall: WallOpening['wall']) => {
      const whole = new Group();
      whole.name = `side:${wall}`;
      storey.add(whole);
      sides.push(whole);
      const alongX = wall === 'z0' || wall === 'z1';
      const a0 = alongX ? o.x0 : o.z0;
      const a1 = alongX ? o.x1 : o.z1;
      const fixed = wall === 'x0' ? o.x0 : wall === 'x1' ? o.x1 : wall === 'z0' ? o.z0 : o.z1;
      const gaps = openings.filter((g) => g.wall === wall).map((g) => ({ lo: g.at - (g.width ?? 3.2) / 2, hi: g.at + (g.width ?? 3.2) / 2, top: Math.min(h - 0.3, g.height ?? 4) })).sort((p, q) => p.lo - q.lo);
      const put = (lo: number, hi: number, ya: number, yb: number) => {
        if (hi - lo < 1e-3 || yb - ya < 1e-3) return;
        const m = alongX ? piece(wallMat, lo, ya, fixed - T / 2, hi, yb, fixed + T / 2, `wall:${wall}`) : piece(wallMat, fixed - T / 2, ya, lo, fixed + T / 2, yb, hi, `wall:${wall}`);
        walls.push(m);
        whole.add(m);
      };
      let from = a0;
      for (const g of gaps) {
        put(from, Math.max(from, g.lo), y0, y1);
        put(Math.max(a0, g.lo), Math.min(a1, g.hi), y0 + g.top, y1);
        from = Math.max(from, g.hi);
      }
      put(from, a1, y0, y1);
    };
    for (const w of ['z0', 'x1', 'z1', 'x0'] as const) side(w);
    if (s > 0) storey.add(piece(slabMat, o.x0, y0 - 0.2, o.z0, o.x1, y0, o.z1, `slab:${s}`));
    group.add(storey);
    parts.push(storey);
  }
  const roof = new Group();
  roof.name = 'roof';
  roof.add(piece(roofMat, o.x0 - T, H, o.z0 - T, o.x1 + T, H + T, o.z1 + T, 'roof'));
  group.add(roof);
  parts.push(roof);
  return {
    group,
    parts,
    walls,
    sides,
    roof,
    dispose() {
      group.traverse((x) => {
        const m = x as Mesh;
        if (!m.isMesh) return;
        m.geometry.dispose();
        for (const mat of Array.isArray(m.material) ? m.material : [m.material]) mat.dispose();
      });
      wallMat.dispose();
      roofMat.dispose();
      slabMat.dispose();
    },
  };
}

/**
 * Asphalt round a building, out past the fog: everything outside the footprint
 * except the truck wells in front of docks, which stay open. Add it to the
 * scene the docks are in, after they are drawn.
 */
export function yardSurface(scene: Object3D, o: Pick<BuildingShellOptions, 'x0' | 'x1' | 'z0' | 'z1'>, opts: { color?: number; size?: number } = {}): Mesh {
  const foot: [number, number][] = [[o.x0, o.z0], [o.x1, o.z0], [o.x1, o.z1], [o.x0, o.z1]];
  const yard = floorMesh((o.x0 + o.x1) / 2, (o.z0 + o.z1) / 2, opts.size ?? 1600, opts.color ?? 0x565b61, [foot, ...floorCuts(scene)]);
  // Over the floor and its grid, also where they are too far away to tell apart by depth.
  yard.position.y = 0.02;
  const mat = yard.material as MeshStandardMaterial;
  mat.polygonOffset = true;
  mat.polygonOffsetFactor = -4;
  mat.polygonOffsetUnits = -40;
  yard.name = 'yard';
  return yard;
}
