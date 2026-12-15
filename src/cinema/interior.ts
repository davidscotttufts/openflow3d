// What fills a warehouse round the equipment a scenario models: a polished
// concrete floor with painted lanes, pallet racking full of stock, columns,
// pallets in the staging lanes, guard rails and signs. It is scenery: nothing
// here takes part in the simulation, and it is placed by a seed.
import { BoxGeometry, Group, Mesh, type Object3D, PlaneGeometry, type Texture } from 'three';
import type { BuildingShellOptions } from './cutaway.js';
import { Kit, paint, placed } from './kit.js';
import { hash01 } from './math.js';
import { FloorMirror } from './mirror.js';
import { cartonsTexture, hazardTexture, signMaterial } from './signs.js';
import { shade, surfaceMaterial } from './surface.js';
import type { SurfaceSpec, ThemeColors } from './theme.js';

/** A block of pallet racking: rows of back-to-back racks with aisles between, filling a rectangle. */
export interface RackBlock {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  /** Which way the rows run. Default along the longer side. */
  along?: 'x' | 'z';
  /** Beam levels above the floor. Default 4. */
  levels?: number;
  /** Metres from one level to the next. Default 1.75. */
  pitch?: number;
  /** Aisle width, m. Default 3.2. */
  aisle?: number;
  /** Share of the places with a pallet in, 0–1. Default 0.86. */
  fill?: number;
}

/** A painted area on the floor: a staging lane, a hatched keep-clear box, or a green walkway. */
export interface FloorZone {
  kind: 'staging' | 'hatch' | 'walkway';
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export interface InteriorOptions {
  racks?: RackBlock[];
  zones?: FloorZone[];
  /** Pallets standing on the floor: [x, z], with a turn in degrees and a height. */
  stock?: { x: number; z: number; yaw?: number; height?: number }[];
  /** Guard rails, each from one point to another. */
  rails?: { from: [number, number]; to: [number, number] }[];
  /** Column spacing across x and z, m; 0 for none. Columns keep out of rack aisles only if you place them so. Default 0. */
  columns?: [number, number] | number[];
  /** Points to keep clear of columns: none is placed within 1.2 m of them. */
  clear?: [number, number][];
  seed?: number;
}

export interface InteriorLook {
  colors: Record<keyof ThemeColors, number>;
  floor?: SurfaceSpec;
  floorMap?: Texture | null;
  textureSize?: number;
  /** Reflect the hall in the floor (with the look's lens, at the better qualities). Default true. */
  mirror?: boolean;
  /** Simpler pallets and bracing (phones). */
  low?: boolean;
}

export interface Interior {
  group: Group;
  /** The floor's reflection, for `attachCinema`'s `mirror`. */
  mirror: FloorMirror | null;
  dispose(): void;
}

/** Fill a building's hall. */
export function makeInterior(b: BuildingShellOptions, o: InteriorOptions, look: InteriorLook): Interior {
  const c = look.colors;
  const seed = o.seed ?? 1;
  const group = new Group();
  group.name = 'interior';
  const kit = new Kit();
  const H = b.height ?? 10;
  const hide: Object3D[] = [];
  const mirror = (look.mirror ?? true) && !look.low && (look.floor?.texture ?? 1) > 0 ? new FloorMirror(0.003, hide) : null;
  const m = {
    floor: surfaceMaterial('floor', c.floor, look.floor, look.floorMap ?? null, look.textureSize ?? 512, mirror?.state ?? null),
    line: paint(c.line, 0.5, 0),
    white: paint(0xe9e9e4, 0.5, 0),
    walk: paint(c.walkway, 0.55, 0),
    hazard: paint(0xffffff, 0.6, 0, { map: hazardTexture() }),
    rack: paint(c.rack, 0.5, 0.3),
    beam: paint(c.beam, 0.5, 0.25),
    steel: paint(c.steel, 0.5, 0.5),
    safety: paint(c.safety, 0.5, 0.1),
    wood: paint(0xa98255, 0.9, 0),
    dark: paint(0x24272b, 0.8, 0.1),
  };
  // Painted lines lie a few millimetres over the floor: keep them in front at any distance.
  for (const x of [m.line, m.white, m.walk]) {
    x.polygonOffset = true;
    x.polygonOffsetFactor = -2;
    x.polygonOffsetUnits = -2;
  }
  // Loads: cartons stacked a few ways, wrapped pallets, plain boxes and blue totes.
  const loads = [
    paint(0xffffff, 0.88, 0, { map: cartonsTexture(3, 4, 1) }),
    paint(0xf2e6d8, 0.88, 0, { map: cartonsTexture(2, 3, 2) }),
    paint(0xe0d2c2, 0.88, 0, { map: cartonsTexture(4, 5, 3) }),
    paint(0xd9e2e6, 0.22, 0.05, { map: cartonsTexture(3, 4, 4) }),
    paint(0xe6ebee, 0.25, 0.05),
    paint(shade(c.accent, 0.85), 0.55, 0),
    paint(0x3a6ea5, 0.5, 0, { map: cartonsTexture(2, 4, 5) }),
  ];
  const weights = [0.26, 0.22, 0.18, 0.18, 0.08, 0.03, 0.05];

  const floor = new Mesh(new BoxGeometry(b.x1 - b.x0, 0.2, b.z1 - b.z0), m.floor);
  floor.position.set((b.x0 + b.x1) / 2, -0.097, (b.z0 + b.z1) / 2);
  floor.receiveShadow = true;
  floor.name = 'hall-floor';
  group.add(floor);
  hide.push(floor);
  const Y = 0.0045;
  const mark = (mat: typeof m.line, x0: number, z0: number, x1: number, z1: number, y = Y) => kit.box(mat, x0, y, z0, x1, y + 0.002, z1, { cast: false });
  const frame = (mat: typeof m.line, z: { x0: number; x1: number; z0: number; z1: number }, w = 0.1) => {
    mark(mat, z.x0, z.z0, z.x1, z.z0 + w, Y + 0.001);
    mark(mat, z.x0, z.z1 - w, z.x1, z.z1, Y + 0.001);
    mark(mat, z.x0, z.z0 + w, z.x0 + w, z.z1 - w, Y + 0.001);
    mark(mat, z.x1 - w, z.z0 + w, z.x1, z.z1 - w, Y + 0.001);
  };

  /** A pallet at (x, y, z), turned by `h`, 1.2 along its own x; the load's kind and height from the seed unless given. */
  const pallet = (x: number, y: number, z: number, h: number, key: number, height?: number) => {
    const prev = kit.frame;
    const here = placed(x, y, z, h);
    kit.frame = prev ? here.premultiply(prev) : here;
    if (look.low) kit.block(m.wood, 0, 0.01, 0, 1.2, 0.13, 0.8);
    else {
      for (const s of [-0.34, 0, 0.34]) kit.block(m.wood, 0, 0, s, 1.2, 0.1, 0.1);
      for (const s of [-0.34, -0.17, 0, 0.17, 0.34]) kit.block(m.wood, 0, 0.1, s, 1.2, 0.025, 0.13);
    }
    let r = hash01(seed, key, 1);
    let i = 0;
    while (i < weights.length - 1 && r > weights[i]!) r -= weights[i++]!;
    const hgt = height ?? 0.75 + hash01(seed, key, 2) * 0.62;
    kit.block(loads[i]!, (hash01(seed, key, 3) - 0.5) * 0.03, 0.126, (hash01(seed, key, 4) - 0.5) * 0.03, 1.14, hgt, 0.76, 0);
    kit.frame = prev;
  };

  // ---------------------------------------------------------------- racking
  let sign = 0;
  for (const [ri, rk] of (o.racks ?? []).entries()) {
    const w = rk.x1 - rk.x0;
    const d = rk.z1 - rk.z0;
    if (!(w > 0) || !(d > 0)) throw new RangeError(`interior: racks[${ri}] needs x1 > x0 and z1 > z0`);
    const alongX = (rk.along ?? (w >= d ? 'x' : 'z')) === 'x';
    const run = alongX ? w : d;
    const cross = alongX ? d : w;
    const levels = Math.max(1, Math.floor(rk.levels ?? 4));
    const pitch = rk.pitch ?? 1.75;
    const aisle = rk.aisle ?? 3.2;
    const fill = rk.fill ?? 0.86;
    const DEEP = 1.1;
    const PAIR = 2 * DEEP + 0.2;
    const bay = 2.8;
    const bays = Math.floor((run + 0.1) / bay);
    const rows = Math.max(1, Math.floor((cross + aisle) / (PAIR + aisle)));
    const used = rows * PAIR + (rows - 1) * aisle;
    const top = levels * pitch + 0.9;
    // In the block's frame: l along the rows, c across them.
    const base = alongX ? placed(rk.x0 + (run - bays * bay) / 2, 0, rk.z0 + (cross - used) / 2) : placed(rk.x0 + (cross + used) / 2, 0, rk.z0 + (run - bays * bay) / 2, -Math.PI / 2);
    kit.frame = base;
    for (let r = 0; r < rows; r++)
      for (const side of [0, 1]) {
        const c0 = r * (PAIR + aisle) + side * (DEEP + 0.2);
        const c1 = c0 + DEEP;
        for (let i = 0; i <= bays; i++) {
          const l = i * bay;
          for (const z of [c0 + 0.05, c1 - 0.05]) {
            kit.block(m.rack, l, 0, z, 0.1, top, 0.1);
            kit.block(m.dark, l, 0, z, 0.16, 0.012, 0.16, 0, { cast: false });
          }
          // Frame bracing.
          if (!look.low) for (let y = 0.35; y + 1.1 < top; y += 1.1) kit.bar(m.rack, [l, y, (y / 1.1) % 2 < 1 ? c0 + 0.05 : c1 - 0.05], [l, y + 1.1, (y / 1.1) % 2 < 1 ? c1 - 0.05 : c0 + 0.05], 0.035, { cast: false });
          // Upright protectors on the aisle side.
          const face = side ? c1 - 0.05 : c0 + 0.05;
          kit.block(m.safety, l, 0, face + (side ? 0.09 : -0.09), 0.2, 0.42, 0.05);
        }
        for (let i = 0; i < bays; i++)
          for (let k = 0; k <= levels; k++) {
            const y = k * pitch;
            if (k) for (const z of [c0 + 0.05, c1 - 0.05]) kit.box(m.beam, i * bay + 0.05, y - 0.13, z - 0.025, (i + 1) * bay - 0.05, y, z + 0.025);
            for (let p = 0; p < 3; p++) {
              const key = ((((ri * 31 + r) * 2 + side) * 97 + i) * 11 + k) * 3 + p;
              if (hash01(seed, key, 7) > fill) continue;
              pallet(i * bay + 0.5 + p * 0.9, y + 0.004, (c0 + c1) / 2, Math.PI / 2, key, k === levels ? 0.7 + hash01(seed, key, 2) * 0.5 : undefined);
            }
          }
      }
    // Aisle lines, and a sign at the ends of every aisle.
    for (let r = 0; r < rows - 1; r++) {
      const a = r * (PAIR + aisle) + PAIR;
      sign++;
      for (const [end, h] of [[-0.35, -Math.PI / 2], [bays * bay + 0.35, Math.PI / 2]] as const) {
        const mat = signMaterial(String(sign).padStart(2, '0'), 0xffffff, c.accent, 1.5);
        loads.push(mat as (typeof loads)[number]);
        kit.add(kit.geometry(new PlaneGeometry(1, 1)), mat, placed(end, Math.min(top + 0.3, H - 2.6), a + aisle / 2, h, 1.35, 0.9, 1), { cast: false });
        kit.box(m.steel, end - 0.02, Math.min(top + 0.3, H - 2.6) + 0.45, a + aisle / 2 - 0.02, end + 0.02, H - 1, a + aisle / 2 + 0.02, { cast: false });
      }
      mark(m.line, -0.4, a + 0.16, bays * bay + 0.4, a + 0.26);
      mark(m.line, -0.4, a + aisle - 0.26, bays * bay + 0.4, a + aisle - 0.16);
    }
    // Guards at the row ends.
    for (let r = 0; r < rows; r++)
      for (const l of [-0.42, bays * bay + 0.42]) {
        const a = r * (PAIR + aisle);
        kit.box(m.safety, l - 0.06, 0.28, a - 0.05, l + 0.06, 0.4, a + PAIR + 0.05);
        for (const z of [a + 0.1, a + PAIR - 0.1]) kit.post(m.safety, l, 0, z, 0.14, 0.5);
      }
    kit.frame = null;
  }

  // ---------------------------------------------------------------- floor markings and stock
  for (const z of o.zones ?? []) {
    if (z.kind === 'walkway') {
      mark(m.walk, z.x0, z.z0, z.x1, z.z1);
      frame(m.white, z, 0.08);
    } else if (z.kind === 'staging') frame(m.line, z);
    else {
      frame(m.line, z);
      // Diagonals at 45°, clipped to the box.
      const W = z.x1 - z.x0;
      const D = z.z1 - z.z0;
      for (let s = 0.5; s < W + D; s += 0.7) {
        const a0 = Math.max(0, s - D);
        const a1 = Math.min(W, s);
        if (a1 - a0 < 0.1) continue;
        const len = (a1 - a0) * Math.SQRT2;
        kit.add(kitCube, m.line, placed(z.x0 + (a0 + a1) / 2, Y + 0.001, z.z0 + s - (a0 + a1) / 2, Math.PI / 4, len, 0.002, 0.1), { cast: false });
      }
    }
  }
  (o.stock ?? []).forEach((p, i) => pallet(p.x, 0.004, p.z, ((p.yaw ?? 0) * Math.PI) / 180, 900000 + i, p.height));
  for (const r of o.rails ?? []) {
    const [ax, az] = r.from;
    const [bx, bz] = r.to;
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 1.6));
    for (let i = 0; i <= n; i++) kit.post(m.safety, ax + ((bx - ax) * i) / n, 0, az + ((bz - az) * i) / n, 0.12, 1.02);
    const h = Math.atan2(-(bz - az), bx - ax);
    for (const y of [0.28, 0.82]) kit.block(m.safety, (ax + bx) / 2, y, (az + bz) / 2, Math.hypot(bx - ax, bz - az), 0.16, 0.06, h);
  }
  const [px = 0, pz = 0] = o.columns ?? [];
  if (px > 0 && pz > 0)
    for (let x = b.x0 + px; x < b.x1 - 1; x += px)
      for (let z = b.z0 + pz; z < b.z1 - 1; z += pz) {
        if ((o.clear ?? []).some(([cx, cz]) => Math.hypot(cx - x, cz - z) < 1.2)) continue;
        for (const s of [-0.14, 0.14]) kit.box(m.steel, x - 0.15, 0, z + s - 0.012, x + 0.15, H - 0.2, z + s + 0.012);
        kit.box(m.steel, x - 0.01, 0, z - 0.14, x + 0.01, H - 0.2, z + 0.14);
        kit.block(m.hazard, x, 0, z, 0.36, 1.1, 0.36);
      }
  kit.build(group, 'interior-detail');
  return {
    group,
    mirror,
    dispose() {
      mirror?.dispose();
      kit.dispose();
      floor.geometry.dispose();
      for (const x of [...Object.values(m), ...loads]) x.dispose();
    },
  };
}

const kitCube = new BoxGeometry(1, 1, 1);
