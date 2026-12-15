// The outside and roof of a modern distribution centre, put on the plain
// `buildingShell`: ribbed cladding with a coloured band and parapet, a
// concrete base down to the yard, dock shelters, sectional doors and their
// numbers, lights, bollards, glazing, an office annexe, a place for a logo,
// and the roof's steel and lights inside. Everything is added to the shell's
// own sides and roof, so a cutaway lifts it and fading walls fade it whole.
import { BoxGeometry, Color, ExtrudeGeometry, Mesh, MeshStandardMaterial, type Object3D, PlaneGeometry, Shape, type Texture } from 'three';
import type { BuildingShell, BuildingShellOptions, WallOpening } from './cutaway.js';
import { Kit, paint, placed } from './kit.js';
import { doorTexture, glazingTexture, hazardTexture, signMaterial } from './signs.js';
import { shade } from './surface.js';
import type { ThemeColors } from './theme.js';

export interface FacadeOptions {
  colors: Record<keyof ThemeColors, number>;
  /** The ground outside, m below the hall floor. */
  drop: number;
  /** A logo for the sign panel on the dock side: its picture, width and height (m). */
  logo?: { texture: Texture; width: number; height: number } | null;
  /** Docks the simulation draws itself (their shutters and bumpers are the view's): along-wall positions by wall. */
  live?: { wall: WallOpening['wall']; at: number }[];
}

interface Side {
  wall: WallOpening['wall'];
  /** Length along the wall: from a0 to a1 in world x or z. */
  a0: number;
  a1: number;
  /** three.js rotation.y that turns +z to point out of the wall, and the sign of "along" in that frame. */
  h: number;
  dir: 1 | -1;
  fixed: number;
  into: Object3D;
}

/** Dress a building shell. Returns what must be updated or freed with it. */
export function dressFacade(shell: BuildingShell, o: BuildingShellOptions, f: FacadeOptions): { update(night: number): void; dispose(): void } {
  const c = f.colors;
  const H = o.height ?? 10;
  const T = (o.thickness ?? 0.25) / 2;
  const kit = new Kit();
  const m = {
    band: paint(c.band, 0.45, 0.25),
    trim: paint(shade(c.wall, 0.62), 0.5, 0.35),
    plinth: paint(c.plinth, 0.95, 0),
    pad: paint(0x1d1f22, 0.92, 0),
    door: paint(c.door, 0.5, 0.15, { map: doorTexture() }),
    steel: paint(c.steel, 0.45, 0.6),
    liner: paint(shade(c.band, 1.25), 0.6, 0.1),
    line: paint(c.line, 0.6, 0),
    safety: paint(c.safety, 0.55, 0.05),
    hazard: paint(0xffffff, 0.7, 0, { map: hazardTexture() }),
    glass: paint(0xffffff, 0.12, 0.35, { map: glazingTexture(8, 3), emissive: new Color(0xffd9a0), emissiveMap: glazingTexture(8, 3), emissiveIntensity: 0.15 }),
    lamp: paint(0x2b2e32, 0.4, 0.5),
    glow: paint(0xfff1d8, 0.4, 0, { emissive: new Color(0xffdfae), emissiveIntensity: 1 }),
    red: paint(0x701714, 0.4, 0, { emissive: new Color(0xff2a1a), emissiveIntensity: 0.4 }),
    green: paint(0x155c2c, 0.4, 0, { emissive: new Color(0x2cff6a), emissiveIntensity: 1.6 }),
    roof: paint(shade(c.roof, 0.9), 0.7, 0.3),
    sky: paint(0xdfeaf2, 0.25, 0.1, { emissive: new Color(0xcfe2f2), emissiveIntensity: 0.25 }),
    bay: paint(0xffffff, 0.3, 0, { emissive: new Color(0xfff4e2), emissiveIntensity: 5 }),
  };
  const extra: { dispose(): void }[] = [];
  const own = <X extends { dispose(): void }>(x: X) => (extra.push(x), x);

  const sideOf = (wall: WallOpening['wall']): Side => {
    const into = shell.sides.find((s) => s.name === `side:${wall}`)!;
    const base = { wall, into };
    if (wall === 'z1') return { ...base, a0: o.x0, a1: o.x1, h: 0, dir: 1, fixed: o.z1 };
    if (wall === 'z0') return { ...base, a0: o.x0, a1: o.x1, h: Math.PI, dir: -1, fixed: o.z0 };
    if (wall === 'x1') return { ...base, a0: o.z0, a1: o.z1, h: Math.PI / 2, dir: -1, fixed: o.x1 };
    return { ...base, a0: o.z0, a1: o.z1, h: -Math.PI / 2, dir: 1, fixed: o.x0 };
  };
  const live = (wall: string, at: number) => (f.live ?? []).some((d) => d.wall === wall && Math.abs(d.at - at) < 0.6);

  let number = 0;
  const insideSign = new Map<WallOpening, MeshStandardMaterial>();
  const inner = kit.geometry(new PlaneGeometry(1, 1));
  for (const wall of ['z1', 'x1', 'z0', 'x0'] as const) {
    const s = sideOf(wall);
    const alongX = wall[0] === 'z';
    // In the wall's own frame: u along it (seen from outside, to the right), y up, v out.
    kit.frame = alongX ? placed(0, 0, s.fixed, s.h) : placed(s.fixed, 0, 0, s.h);
    const U = (a: number) => a * s.dir;
    const span = (a: number, b: number) => [Math.min(U(a), U(b)), Math.max(U(a), U(b))] as const;
    const [lo, hi] = span(s.a0, s.a1);
    const ends = 0.06;
    // Base down to the yard, band, parapet and its coping, corner trims.
    kit.box(m.plinth, lo - ends, -f.drop, -T, hi + ends, 0.06, T + 0.05);
    kit.box(m.band, lo - ends, H - 1.5, T, hi + ends, H - 0.1, T + 0.06);
    kit.box(m.band, lo - ends, H - 0.1, -T, hi + ends, H + 0.85, T + 0.02);
    kit.box(m.trim, lo - 0.1, H + 0.85, -T - 0.08, hi + 0.1, H + 0.93, T + 0.1);
    for (const u of [lo, hi]) kit.box(m.trim, u - 0.12, 0, -T, u + 0.12, H - 1.5, T + 0.07);

    const doors = (o.openings ?? []).filter((g) => g.wall === wall).sort((a, b) => a.at - b.at);
    // Downpipes between every other pair of doors, or every 12 m.
    const pipes: number[] = [];
    if (doors.length > 1) for (let i = 1; i < doors.length; i += 2) pipes.push((doors[i - 1]!.at + doors[i]!.at) / 2);
    else for (let a = s.a0 + 8; a < s.a1 - 4; a += 12) pipes.push(a);
    for (const a of pipes) {
      kit.post(m.trim, U(a), -f.drop + 0.1, T + 0.12, 0.12, H + f.drop - 1.6);
      kit.box(m.trim, U(a) - 0.16, H - 1.75, T, U(a) + 0.16, H - 1.45, T + 0.26);
    }

    for (const g of doors) {
      const w = (g.width ?? 3.2) / 2;
      const top = g.height ?? 4;
      const u = U(g.at);
      if (g.kind !== 'dock') {
        kit.box(m.trim, u - w - 0.12, 0, T, u - w, top + 0.12, T + 0.08);
        kit.box(m.trim, u + w, 0, T, u + w + 0.12, top + 0.12, T + 0.08);
        kit.box(m.trim, u - w, top, T, u + w, top + 0.12, T + 0.08);
        if (g.closed) kit.block(m.door, u, 0, 0, w * 2, top, 0.06);
        continue;
      }
      number++;
      // The shelter: foam pads round the door that a trailer backs into, its head under a small canopy.
      const pad = 0.62;
      const inner = 1.16;
      const head = 2.62;
      for (const k of [-1, 1]) {
        kit.box(m.pad, Math.min(u + k * inner, u + k * (inner + 0.6)), -0.5, T, Math.max(u + k * inner, u + k * (inner + 0.6)), head + 0.8, T + pad);
        kit.box(m.safety, u + k * (inner + 0.26) - 0.05, 0.1, T + pad, u + k * (inner + 0.26) + 0.05, head - 0.1, T + pad + 0.01);
      }
      kit.box(m.pad, u - inner - 0.6, head, T, u + inner + 0.6, head + 0.8, T + pad);
      kit.box(m.band, u - inner - 0.75, head + 0.8, T, u + inner + 0.75, head + 0.9, T + pad + 0.18);
      // Door number over it, a lamp, and the stop and go lights beside it.
      const sign = own(signMaterial(g.label ?? String(number), 0xffffff, c.accent));
      insideSign.set(g, sign);
      kit.add(kit.geometry(new PlaneGeometry(1, 1)), sign, placed(u, head + 1.62, T + 0.05, 0, 1.0, 1.0, 1), { cast: false });
      kit.box(m.lamp, u - 0.3, head + 2.35, T, u + 0.3, head + 2.5, T + 0.42);
      kit.box(m.glow, u - 0.24, head + 2.33, T + 0.1, u + 0.24, head + 2.352, T + 0.38, { cast: false });
      const used = live(wall, g.at) || !!g.trailer;
      kit.box(m.lamp, u + 1.92, 1.5, T, u + 2.12, 2.0, T + 0.12);
      kit.box(used ? m.red : m.lamp, u + 1.95, 1.77, T + 0.12, u + 2.09, 1.94, T + 0.15, { cast: false });
      kit.box(used ? m.lamp : m.green, u + 1.95, 1.56, T + 0.12, u + 2.09, 1.73, T + 0.15, { cast: false });
      if (!live(wall, g.at)) {
        kit.block(m.door, u, 0, -0.02, w * 2, top, 0.08);
        for (const k of [-1, 1]) kit.box(m.pad, u + k * 1.3 - 0.15, -0.42, T, u + k * 1.3 + 0.15, -0.04, T + 0.14);
      } else {
        // The view's own dock frame fills the opening; close the gap round it.
        kit.box(m.trim, u - w - 0.02, top - 0.02, -T, u + w + 0.02, top + 0.06, T);
      }
      // Wheel guides and bollards in front, on the yard.
      for (const k of [-1, 1]) {
        kit.bar(m.safety, [u + k * 1.75, -f.drop + 0.14, T + 0.9], [u + k * 1.75, -f.drop + 0.14, T + 4.2], 0.2);
        kit.post(m.safety, u + k * 2.3, -f.drop, T + 0.95, 0.22, 1.15);
        kit.post(m.pad, u + k * 2.3, -f.drop + 0.72, T + 0.95, 0.226, 0.16);
      }
    }

    // Windows high in the walls without docks, and a fire exit with its stair.
    if (!doors.some((d) => d.kind === 'dock')) {
      for (let a = s.a0 + 3; a + 6 < s.a1 - 1; a += 9) {
        const [p, q] = span(a, a + 6);
        kit.box(m.trim, p - 0.1, H * 0.56 - 0.1, T, q + 0.1, H * 0.56 + 1.5, T + 0.04);
        kit.box(m.glass, p, H * 0.56, T + 0.02, q, H * 0.56 + 1.4, T + 0.07);
      }
    } else {
      const gap = doors.length > 1 ? doors[0]!.at - 2.9 : s.a0 + 2;
      if (gap > s.a0 + 1.2) {
        const u = U(gap);
        kit.box(m.trim, u - 0.6, 0, T, u + 0.6, 2.25, T + 0.05);
        kit.box(m.band, u - 0.5, 0.02, T, u + 0.5, 2.15, T + 0.08);
        kit.box(m.steel, u - 0.8, -0.06, T, u + 0.8, 0, T + 1.3);
        const n = 6;
        for (let i = 0; i < n; i++) kit.box(m.steel, u - 0.6, -f.drop * ((i + 1) / n) - 0.03, T + 1.3 + i * 0.28, u + 0.6, -f.drop * ((i + 1) / n), T + 1.6 + i * 0.28);
        for (const k of [-1, 1]) {
          kit.bar(m.safety, [u + k * 0.72, 1, T + 0.1], [u + k * 0.72, 1, T + 1.3], 0.045);
          kit.bar(m.safety, [u + k * 0.72, 1, T + 1.3], [u + k * 0.62, 1 - f.drop, T + 2.95], 0.045);
          kit.post(m.safety, u + k * 0.72, -0.05, T + 1.27, 0.045, 1.05);
          kit.post(m.safety, u + k * 0.62, -f.drop, T + 2.9, 0.045, 1);
        }
      }
    }
    // Inside: a painted lower wall between the doors, posts and rails, and lit exit signs over the fire exits.
    const edges = [s.a0, ...doors.flatMap((g) => [g.at - (g.width ?? 3.2) / 2 - 0.12, g.at + (g.width ?? 3.2) / 2 + 0.12]), s.a1];
    for (let i = 0; i + 1 < edges.length; i += 2) {
      const [p, q] = span(edges[i]!, edges[i + 1]!);
      kit.box(m.liner, p, 0, -T - 0.03, q, 2.4, -T, { cast: false });
      kit.box(m.line, p, 2.4, -T - 0.035, q, 2.5, -T, { cast: false });
    }
    for (let a = s.a0 + 5.5; a < s.a1 - 2; a += 5.5) {
      const near = doors.find((g) => Math.abs(g.at - a) < (g.width ?? 3.2) / 2 + 0.4);
      kit.box(m.steel, U(a) - 0.13, near ? (near.height ?? 4) + 0.3 : 0, -T - 0.26, U(a) + 0.13, H - 0.1, -T, { cast: false });
    }
    for (const y of [4.4, 6.6, 8.8]) if (y < H - 1) kit.box(m.steel, lo, y, -T - 0.12, hi, y + 0.14, -T, { cast: false });
    for (const g of doors) {
      if (g.kind !== 'dock') continue;
      // Over each door, inside: its number, and a red or green lamp for the driver of the truck.
      const u = U(g.at);
      const top = g.height ?? 4;
      kit.add(inner, insideSign.get(g)!, placed(u, top + 0.75, -T - 0.14, Math.PI, 0.8, 0.8, 1), { cast: false });
      for (const k of [-1, 1]) kit.box(m.safety, u + k * ((g.width ?? 3.2) / 2 + 0.28) - 0.07, 0, -T - 0.5, u + k * ((g.width ?? 3.2) / 2 + 0.28) + 0.07, 1.1, -T - 0.36);
    }
    kit.build(s.into, `facade:${wall}`);

    // The sign panel: on the wall with the docks, towards one end, clear of the doors.
    if (doors.some((d) => d.kind === 'dock') && o.sign !== false) {
      const sw = Math.min(14, (hi - lo) * 0.3);
      const sh = Math.min(3, (H - 1.5 - 5.2) * 0.86);
      if (sh > 0.8) {
        const at = o.sign?.at !== undefined ? U(o.sign.at) : lo + 2 + sw / 2;
        const y = 5.35 + sh / 2;
        kit.box(m.trim, at - sw / 2 - 0.08, y - sh / 2 - 0.08, T, at + sw / 2 + 0.08, y + sh / 2 + 0.08, T + 0.1);
        kit.box(own(paint(shade(c.trailer, 1.02), 0.4, 0.05)), at - sw / 2, y - sh / 2, T + 0.1, at + sw / 2, y + sh / 2, T + 0.14);
        for (let i = 0; i < 4; i++) {
          const u = at - sw / 2 + (sw * (i + 0.5)) / 4;
          kit.bar(m.lamp, [u, y + sh / 2 + 0.1, T + 0.1], [u, y + sh / 2 + 0.35, T + 0.7], 0.05);
          kit.box(m.glow, u - 0.16, y + sh / 2 + 0.26, T + 0.62, u + 0.16, y + sh / 2 + 0.34, T + 0.8, { cast: false });
        }
        kit.build(s.into, 'sign');
        if (f.logo) {
          const k = Math.min(1, (sw * 0.9) / f.logo.width, (sh * 0.84) / f.logo.height);
          const p = new Mesh(new PlaneGeometry(f.logo.width * k, f.logo.height * k), new MeshStandardMaterial({ map: f.logo.texture, transparent: true, alphaTest: 0.02, roughness: 0.5 }));
          p.name = 'logo';
          p.applyMatrix4(placed(at, y, T + 0.16).premultiply(kit.frame!));
          p.receiveShadow = true;
          s.into.add(p);
        }
      }
    }
  }
  kit.frame = null;

  // The office annexe: two storeys of glass at the corner, part of the x1 side.
  if (o.office) {
    const into = shell.sides.find((s) => s.name === 'side:x1')!;
    const d = 9;
    const z1 = o.z1 - 1.2;
    const z0 = Math.max(o.z0 + 1, z1 - 20);
    const h = Math.min(7.6, H - 2);
    const x0 = o.x1 + T;
    const x1 = x0 + d;
    const g = kit.geometry(new BoxGeometry(1, 1, 1));
    kit.box(m.plinth, x0, -f.drop, z0, x1, -f.drop + 0.5, z1);
    kit.add(g, m.glass, placed((x0 + x1) / 2, (h - f.drop + 0.5) / 2, (z0 + z1) / 2, 0, d - 0.1, h + f.drop - 0.5, z1 - z0 - 0.1));
    kit.box(m.band, x0, h / 2 - f.drop / 2 + 0.1, z0 - 0.02, x1 + 0.06, h / 2 - f.drop / 2 + 0.55, z1 + 0.06);
    kit.box(m.band, x0, h, z0 - 0.3, x1 + 0.5, h + 0.55, z1 + 0.5);
    kit.box(m.band, x1 - 4.4, 1.7, z1, x1 - 1, 1.9, z1 + 2);
    for (const x of [x1 - 4.2, x1 - 1.2]) kit.post(m.steel, x, -f.drop, z1 + 1.8, 0.12, f.drop + 1.7);
    kit.build(into, 'office');
  }

  // On the roof: rooflights, air handling units and a kerb; under it: trusses, purlins and high-bay lights.
  const roof = shell.roof;
  const W = o.x1 - o.x0;
  const D = o.z1 - o.z0;
  const topY = H + (o.thickness ?? 0.25);
  for (let x = o.x0 + 6; x < o.x1 - 5; x += 11) for (let z = o.z0 + 4; z + 7 < o.z1 - 2; z += 11) kit.box(m.sky, x - 0.9, topY, z, x + 0.9, topY + 0.18, z + 7, { cast: false });
  for (let i = 0; i < Math.max(2, Math.floor(W / 16)); i++) {
    const x = o.x0 + 9 + i * 16;
    const z = o.z0 + D * (i % 2 ? 0.3 : 0.62);
    if (x > o.x1 - 4) break;
    kit.box(m.steel, x - 1.6, topY, z - 1.1, x + 1.6, topY + 1.5, z + 1.1);
    kit.post(m.lamp, x - 0.7, topY + 1.5, z, 1.1, 0.16);
    kit.post(m.lamp, x + 0.7, topY + 1.5, z, 1.1, 0.16);
  }
  // Trusses across the shorter span, every 8 m or so.
  const acrossX = W <= D;
  const L = acrossX ? D : W;
  const S = acrossX ? W : D;
  const n = Math.max(1, Math.round(L / 8));
  const P = (l: number, y: number, s: number): [number, number, number] => (acrossX ? [o.x0 + s, y, o.z0 + l] : [o.x0 + l, y, o.z0 + s]);
  const depth = Math.min(1.1, H * 0.12);
  for (let i = 1; i < n; i++) {
    const l = (L * i) / n;
    for (const y of [H - 0.12, H - depth]) kit.bar(m.steel, P(l, y, 0.2), P(l, y, S - 0.2), 0.16, { cast: false });
    const panels = Math.round(S / 2.4);
    for (let k = 0; k < panels; k++) kit.bar(m.steel, P(l, k % 2 ? H - 0.12 : H - depth, (S * k) / panels), P(l, k % 2 ? H - depth : H - 0.12, (S * (k + 1)) / panels), 0.07, { cast: false });
  }
  for (let s = 2; s < S; s += 4) kit.bar(m.steel, P(0.1, H - 0.05, s), P(L - 0.1, H - 0.05, s), 0.12, { cast: false });
  // Linear high-bay lights in rows along the hall, between the trusses.
  for (let i = 0; i < n; i++)
    for (let s = 4; s < S - 1; s += 5.5) {
      const l = (L * (i + 0.5)) / n;
      const [x, , z] = P(l, 0, s);
      const y = H - depth - 0.5;
      const [w, d] = acrossX ? [0.3, 2.2] : [2.2, 0.3];
      kit.box(m.lamp, x - w / 2 - 0.05, y, z - d / 2 - 0.05, x + w / 2 + 0.05, y + 0.1, z + d / 2 + 0.05, { cast: false });
      kit.box(m.bay, x - w / 2, y - 0.03, z - d / 2, x + w / 2, y, z + d / 2, { cast: false, receive: false });
      kit.bar(m.lamp, [x, y + 0.1, z], [x, H - 0.1, z], 0.02, { cast: false });
    }
  kit.build(roof, 'roof-detail');

  return {
    update(night) {
      m.glow.emissiveIntensity = 0.6 + 7 * night;
      m.glass.emissiveIntensity = 0.06 + 0.9 * night;
    },
    dispose() {
      kit.dispose();
      for (const x of [...Object.values(m), ...extra]) x.dispose();
    },
  };
}

/** A rounded box as an extruded profile (for cabs and machines): `w` long (x), `h` high (y), `d` deep (z). */
export function roundedBox(w: number, h: number, d: number, r: number): ExtrudeGeometry {
  return profile([[-w / 2 + r, r], [w / 2 - r, r], [w / 2 - r, h - r], [-w / 2 + r, h - r]], d, r);
}

/** A side profile (x, y points) extruded across z with rounded edges of radius `r` (which grows the outline by r). */
export function profile(pts: readonly (readonly [number, number])[], d: number, r: number): ExtrudeGeometry {
  const s = new Shape();
  pts.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y)));
  s.closePath();
  const g = new ExtrudeGeometry(s, { depth: Math.max(1e-3, d - 2 * r), bevelEnabled: r > 0, bevelSize: r, bevelThickness: r, bevelSegments: 4, curveSegments: 4 });
  g.translate(0, 0, -(d - 2 * r) / 2);
  return g;
}


