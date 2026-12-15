// The surroundings of a filmed building: an asphalt yard below dock height, a
// concrete apron with a painted bay for every dock, road markings, kerbs,
// fence, lights, parked trailers, trees and neighbouring sheds out to the
// haze. Placed by a seed from the building's own outline, so it is the same
// every time and needs no files.
import { BoxGeometry, BufferGeometry, Color, Float32BufferAttribute, DoubleSide, Group, Mesh, type MeshStandardMaterial, type Texture, Vector3 } from 'three';
import type { BuildingShellOptions } from './cutaway.js';
import { Kit, paint, placed } from './kit.js';
import { hash01 } from './math.js';
import { leafTexture } from './signs.js';
import { profile } from './facade.js';
import { shade, surfaceMaterial } from './surface.js';
import type { SurfaceName, SurfaceSpec, ThemeColors } from './theme.js';
import { makeTruck } from './truck.js';

export interface YardOptions {
  /** How far the yard lies below the hall floor, m. Default 1.2, dock height, so trailers back on level. */
  drop?: number;
  /** Metres of yard in front of the docks, and on the other sides. Default 78 and 26. */
  depth?: number;
  margin?: number;
  /** Trailers parked in the row across the yard. Default 9. */
  parked?: number;
  /** Trees, neighbouring buildings and fence. Default true. */
  surroundings?: boolean;
  seed?: number;
}

export interface YardLook {
  colors: Record<keyof ThemeColors, number>;
  surfaces?: Partial<Record<SurfaceName, SurfaceSpec>>;
  maps?: Partial<Record<SurfaceName, Texture>>;
  /** A logo for the parked trailers. */
  logo?: { texture: Texture; aspect: number } | null;
  /** Built-in texture size, pixels. */
  textureSize?: number;
  /** A trailer to park in place of the built-in one: its rear doors at the origin, front towards +x, wheels on y = 0. */
  trailer?: (() => import('three').Object3D) | null;
}

/** A yard: its group, and `update(night)` (0 day, 1 night) for its lights. */
export interface Yard {
  group: Group;
  drop: number;
  update(night: number): void;
  dispose(): void;
}

/** A flat rectangle facing up. */
function ground(x0: number, z0: number, x1: number, z1: number, y: number, holes: [number, number, number, number][] = []): BufferGeometry {
  // Cut round the holes by splitting along their edges.
  const xs = [...new Set([x0, x1, ...holes.flatMap((h) => [h[0], h[2]])])].filter((x) => x >= x0 && x <= x1).sort((a, b) => a - b);
  const zs = [...new Set([z0, z1, ...holes.flatMap((h) => [h[1], h[3]])])].filter((z) => z >= z0 && z <= z1).sort((a, b) => a - b);
  const pos: number[] = [];
  for (let i = 0; i + 1 < xs.length; i++)
    for (let k = 0; k + 1 < zs.length; k++) {
      const [a, b, c, d] = [xs[i]!, zs[k]!, xs[i + 1]!, zs[k + 1]!];
      if (holes.some((h) => (a + c) / 2 > h[0] && (a + c) / 2 < h[2] && (b + d) / 2 > h[1] && (b + d) / 2 < h[3])) continue;
      pos.push(a, y, b, a, y, d, c, y, d, a, y, b, c, y, d, c, y, b);
    }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** A tree crown: sprigs of leaves on a few lumps, lit as if the lumps were round, darker inside. */
function crown(seed: number, sprigs: number): BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const lumps = [0, 1, 2, 3, 4, 5].map((k) => ({ x: (hash01(seed, k, 1) - 0.5) * 1.1, y: (hash01(seed, k, 2) - 0.35) * 1.1, z: (hash01(seed, k, 3) - 0.5) * 1.1, r: 0.46 + hash01(seed, k) * 0.28 }));
  const n = new Vector3();
  const a = new Vector3();
  const b = new Vector3();
  for (let i = 0; i < sprigs; i++) {
    const l = lumps[i % lumps.length]!;
    const y = hash01(seed, i, 11) * 1.8 - 0.8;
    const t = hash01(seed, i, 12) * Math.PI * 2;
    const q = Math.sqrt(Math.max(0, 1 - y * y));
    n.set(Math.cos(t) * q, y, Math.sin(t) * q).normalize();
    const deep = 0.72 + hash01(seed, i, 13) * 0.34;
    const c = [l.x + n.x * l.r * deep, l.y + n.y * l.r * deep * 0.9, l.z + n.z * l.r * deep] as const;
    // A square turned any way, leaning out.
    a.set(hash01(seed, i, 14) - 0.5, hash01(seed, i, 15) - 0.5, hash01(seed, i, 16) - 0.5).cross(n).normalize();
    b.crossVectors(n, a).addScaledVector(n, (hash01(seed, i, 17) - 0.5) * 1.2).normalize();
    const w = (0.2 + hash01(seed, i, 18) * 0.12) * Math.sqrt(420 / sprigs);
    // Light falls off towards the middle and the underside of the tree.
    const out = Math.min(1, Math.hypot(c[0], c[1], c[2]) / 1.05);
    const k = Math.min(1, (0.4 + 0.6 * out) * (0.72 + 0.28 * Math.min(1, c[1] + 0.75)));
    for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]] as const) {
      pos.push(c[0] + (a.x * u + b.x * v) * w, c[1] + (a.y * u + b.y * v) * w, c[2] + (a.z * u + b.z * v) * w);
      nor.push(n.x, n.y, n.z);
      uv.push((u + 1) / 2, (v + 1) / 2);
      col.push(k, k, k);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  return g;
}

/** Make the yard round a building. The docks are the openings of kind "dock" (drawn bays in front of each). */
export function makeYard(b: BuildingShellOptions, o: YardOptions = {}, look: YardLook): Yard {
  const c = look.colors;
  const drop = o.drop ?? 1.2;
  const depth = o.depth ?? 78;
  const margin = o.margin ?? 26;
  const seed = o.seed ?? 1;
  for (const [k, v] of [['drop', drop], ['depth', depth], ['margin', margin]] as const) if (!Number.isFinite(v) || v < 0) throw new RangeError(`yard: ${k} must be a number of metres >= 0, got ${String(v)}`);
  const rnd = (...k: number[]) => hash01(seed, ...k);
  const group = new Group();
  group.name = 'yard';
  const kit = new Kit();
  const Y = -drop;
  const size = look.textureSize ?? 512;
  const mat = (n: SurfaceName, color: number) => surfaceMaterial(n, color, look.surfaces?.[n], look.maps?.[n] ?? null, size);
  const leaves = { map: leafTexture(), alphaTest: 0.45, side: DoubleSide, vertexColors: true, envMapIntensity: 0.7 };
  const m = {
    yard: mat('yard', c.yard),
    apron: mat('apron', 0xb3b1aa),
    grass: mat('grass', 0x5d7040),
    line: paint(c.yardLine, 0.75, 0),
    yellow: paint(c.line, 0.75, 0),
    kerb: paint(0xa9a9a4, 0.95, 0),
    pole: paint(0x5c6268, 0.5, 0.6),
    wire: paint(0x6f7a74, 0.6, 0.5),
    glow: paint(0xfff1d8, 0.4, 0, { emissive: new Color(0xffdcaa), emissiveIntensity: 0.5 }),
    trunk: paint(0x4d3d2d, 1, 0),
    leaf: paint(0x6d8c45, 0.85, 0, leaves),
    leaf2: paint(0x8a9a4c, 0.85, 0, leaves),
    shed: paint(0xaeb6bd, 0.8, 0.1),
    shed2: paint(0x8794a0, 0.8, 0.1),
    roof: paint(0x70777d, 0.9, 0.1),
    safety: paint(c.safety, 0.6, 0.1),
    cone: paint(0xe4572e, 0.7, 0),
    glass: paint(0x11171c, 0.08, 0.5),
    tyre: paint(0x17181a, 0.95, 0),
  };
  for (const x of [m.line, m.yellow]) {
    x.polygonOffset = true;
    x.polygonOffsetFactor = -2;
    x.polygonOffsetUnits = -2;
  }
  const owned: BufferGeometry[] = [];
  const add = (g: BufferGeometry, material: MeshStandardMaterial, name: string) => {
    owned.push(g);
    const mesh = new Mesh(g, material);
    mesh.receiveShadow = true;
    mesh.name = name;
    group.add(mesh);
  };
  const docks = (b.openings ?? []).filter((d) => d.kind === 'dock');
  const front = docks[0]?.wall ?? 'z1';
  // Everything below is laid out in a frame with the docks' wall along u and the yard towards +v.
  const alongX = front[0] === 'z';
  const sign = front === 'z1' || front === 'x1' ? 1 : -1;
  const fixed = front === 'z1' ? b.z1 : front === 'z0' ? b.z0 : front === 'x1' ? b.x1 : b.x0;
  const u0 = alongX ? b.x0 : b.z0;
  const u1 = alongX ? b.x1 : b.z1;
  const back = alongX ? b.z1 - b.z0 : b.x1 - b.x0;
  const rect = (a: number, v: number, a2: number, v2: number): [number, number, number, number] => {
    const p = fixed + sign * v;
    const q = fixed + sign * v2;
    return alongX ? [a, Math.min(p, q), a2, Math.max(p, q)] : [Math.min(p, q), a, Math.max(p, q), a2];
  };
  const strip = (material: MeshStandardMaterial, a: number, v: number, a2: number, v2: number, y = 0.006, t = 0.004) => {
    const [x0, z0, x1, z1] = rect(Math.min(a, a2), v, Math.max(a, a2), v2);
    kit.box(material, x0, Y + y - t, z0, x1, Y + y + t, z1, { cast: false });
  };
  const spot = (a: number, v: number): [number, number] => (alongX ? [a, fixed + sign * v] : [fixed + sign * v, a]);

  const apronDepth = 19;
  const site = rect(u0 - margin, -back - margin, u1 + margin, depth);
  const apron = rect(u0 - 1, 0, u1 + 1, apronDepth);
  const inner: [number, number, number, number] = [b.x0, b.z0, b.x1, b.z1];
  add(ground(...site, Y, [apron, inner]), m.yard, 'yard-asphalt');
  add(ground(...apron, Y, []), m.apron, 'yard-apron');
  add(ground(site[0] - 900, site[1] - 900, site[2] + 900, site[3] + 900, Y - 0.06, [site]), m.grass, 'yard-grass');

  // A bay for every dock, numbered lines either side, and a worn yellow guide.
  const at = docks.map((d) => d.at).sort((p, q) => p - q);
  const pitch = at.length > 1 ? Math.min(...at.slice(1).map((x, i) => x - at[i]!)) : 5;
  for (const a of at) {
    for (const k of [-1, 1]) strip(m.line, a + (k * pitch) / 2 - 0.07, 3.2, a + (k * pitch) / 2 + 0.07, apronDepth - 0.4);
    strip(m.yellow, a - pitch / 2, apronDepth - 0.4, a + pitch / 2, apronDepth - 0.25);
  }
  // The yard road: a dashed centre line, edge lines and arrows, beyond the turning room.
  const road = Math.min(depth - 22, 52);
  for (let a = u0 - margin + 3; a < u1 + margin - 3; a += 6) strip(m.line, a, road - 0.07, a + 3, road + 0.07);
  for (const v of [road - 5.5, road + 5.5]) strip(m.line, u0 - margin + 2, v - 0.06, u1 + margin - 2, v + 0.06);
  const arrow = new BufferGeometry();
  arrow.setAttribute('position', new Float32BufferAttribute([0.1, 0, -0.12, -2, 0, -0.12, -2, 0, 0.12, 0.1, 0, -0.12, -2, 0, 0.12, 0.1, 0, 0.12, 1.4, 0, 0, 0, 0, -0.55, 0, 0, 0.55], 3));
  arrow.computeVertexNormals();
  owned.push(arrow);
  for (let i = 0; i < 4; i++) {
    const a = u0 + ((u1 - u0) * (i + 0.5)) / 4;
    for (const k of [-1, 1]) {
      const [x, z] = spot(a, road + k * 2.7);
      kit.add(arrow, m.line, placed(x, Y + 0.012, z, (alongX ? 0 : Math.PI / 2) + (k * sign > 0 ? 0 : Math.PI)), { cast: false });
    }
  }
  // Hatched keep-clear boxes at the ends of the apron.
  for (const a of [u0 - 1 - 5, u1 + 2]) for (let i = 0; i < 7; i++) strip(m.yellow, a, 1 + i * 1.2, a + 4, 1.16 + i * 1.2);

  // Trailer park across the yard: a row facing the building, some places empty.
  const parkV = depth - 3;
  const places = Math.max(0, Math.floor(o.parked ?? 9));
  const gap = 4.2;
  const pu = (u0 + u1) / 2 - ((places + 2) * gap) / 2;
  for (let i = 0; i <= places + 2; i++) strip(m.line, pu + i * gap - 0.06, parkV - 15.5, pu + i * gap + 0.06, parkV);
  const models = [0, 1].map((i) => makeTruck({ xray: false, parked: true, bodyColor: i ? shade(c.trailer, 0.9) : c.trailer, stripeColor: c.stripe, logo: look.logo ?? null }));
  const park = (a: number, v: number, h: number, i: number, y = Y) => {
    const t = look.trailer?.() ?? models[i % 2]!.group.clone();
    const [x, z] = spot(a, v);
    t.position.set(x, y, z);
    t.rotation.set(0, h, 0);
    t.visible = true;
    group.add(t);
  };
  // Heading that points out of the dock wall.
  const out = front === 'z1' ? -Math.PI / 2 : front === 'z0' ? Math.PI / 2 : front === 'x1' ? 0 : Math.PI;
  let n = 0;
  for (let i = 0; i < places + 2 && n < places; i++) {
    if (rnd(i, 5) > 0.84) continue;
    n++;
    park(pu + (i + 0.5) * gap, parkV - 0.6, out + Math.PI, i);
  }
  // Trailers left on docks (openings with `trailer`).
  docks.forEach((d, i) => d.trailer && park(d.at, 0.12, out, i));

  // Site edge: kerb, grass verge, fence, light columns.
  const K = 0.14;
  for (const [x0, z0, x1, z1] of [[site[0], site[1], site[2], site[1]], [site[0], site[3], site[2], site[3]], [site[0], site[1], site[0], site[3]], [site[2], site[1], site[2], site[3]]] as const)
    kit.box(m.kerb, x0 - 0.12, Y - 0.1, z0 - 0.12, x1 + 0.12, Y + K, z1 + 0.12);
  for (const a of [u0 - margin * 0.55, (u0 * 2 + u1) / 3, (u0 + u1 * 2) / 3, u1 + margin * 0.55]) {
    const [x, z] = spot(a, road + 9.2);
    const h = 11;
    kit.post(m.kerb, x, Y, z, 0.7, 0.7);
    kit.post(m.pole, x, Y + 0.6, z, 0.2, h);
    for (const k of [-1, 1]) {
      const [x2, z2] = spot(a, road + 9.2 + k * 1.5);
      kit.bar(m.pole, [x, Y + h + 0.5, z], [x2, Y + h + 0.65, z2], 0.09);
      kit.block(m.pole, x2, Y + h + 0.6, z2, 0.42, 0.1, 0.8, alongX ? 0 : Math.PI / 2);
      kit.block(m.glow, x2, Y + h + 0.585, z2, 0.34, 0.02, 0.66, alongX ? 0 : Math.PI / 2, { cast: false });
    }
  }
  // Staff cars in a row along the side, past the end of the docks.
  const cars = Math.max(0, Math.min(14, Math.floor((back - 6) / 2.9)));
  const body = kit.geometry(profile([[-2.05, 0.4], [2.05, 0.4], [2.1, 0.72], [1.15, 0.88], [-1.95, 0.92], [-2.12, 0.72]], 1.74, 0.09));
  const cabin = kit.geometry(profile([[-1.75, 0.95], [0.98, 0.93], [0.35, 1.36], [-1.2, 1.38]], 1.5, 0.07));
  const paints = [0xd5d8da, 0x2a2e33, 0x7c858c, 0x8c2f2a, 0x2f4d70, 0xb9b5a8].map((k) => paint(k, 0.25, 0.35));
  for (let i = 0; i < cars; i++) {
    strip(m.line, u1 + margin - 8.2, -4 - i * 2.9, u1 + margin - 3.2, -4.1 - i * 2.9);
    if (rnd(i, 61) > 0.74) continue;
    const [x, z] = spot(u1 + margin - 5.7, -5.5 - i * 2.9);
    const h = (alongX ? 0 : Math.PI / 2) + (rnd(i, 62) > 0.3 ? 0 : Math.PI);
    const p = paints[Math.floor(rnd(i, 63) * paints.length)]!;
    kit.frame = placed(x, Y, z, h);
    kit.add(body, p, placed(0, 0, 0));
    kit.add(cabin, m.glass, placed(0, 0, 0));
    kit.box(p, -1.15, 1.43, -0.66, 0.3, 1.47, 0.66);
    for (const wx of [-1.32, 1.35]) for (const wz of [-0.8, 0.8]) kit.bar(m.tyre, [wx, 0.33, wz - 0.1], [wx, 0.33, wz + 0.1], 0.66);
    kit.frame = null;
  }
  // Cones where the bays end.
  const cone = kit.geometry(new BoxGeometry(1, 1, 1));
  for (let i = 0; i < 4; i++) {
    const [x, z] = spot(u1 + 2.2 + i * 1.3, 10.5);
    kit.add(cone, m.cone, placed(x, Y + 0.03, z, 0, 0.36, 0.05, 0.36));
    for (let k = 0; k < 4; k++) kit.post(k === 2 ? m.line : m.cone, x, Y + 0.05 + k * 0.15, z, 0.26 - k * 0.06, 0.15);
  }

  if (o.surroundings ?? true) {
    const fx0 = site[0] - 5;
    const fz0 = site[1] - 5;
    const fx1 = site[2] + 5;
    const fz1 = site[3] + 5;
    const fence = (ax: number, az: number, bx: number, bz: number) => {
      const len = Math.hypot(bx - ax, bz - az);
      const k = Math.round(len / 3);
      for (let i = 0; i <= k; i++) kit.post(m.wire, ax + ((bx - ax) * i) / k, Y - 0.05, az + ((bz - az) * i) / k, 0.07, 2.3, { cast: false });
      for (const y of [0.25, 0.8, 1.35, 1.9, 2.15]) kit.bar(m.wire, [ax, Y + y, az], [bx, Y + y, bz], 0.025, { cast: false });
    };
    fence(fx0, fz0, fx1, fz0);
    fence(fx0, fz1, fx1, fz1);
    fence(fx0, fz0, fx0, fz1);
    fence(fx1, fz0, fx1, fz1);
    // Trees along the fence and in belts further off; none where the road leaves the yard.
    const crowns = [1, 2, 3].map((s) => kit.geometry(crown(seed * 7 + s, size > 256 ? 420 : 160)));
    const far = [1, 2, 3].map((s) => kit.geometry(crown(seed * 7 + s, 80)));
    const tree = (x: number, z: number, i: number, set = crowns) => {
      const s = 2 + rnd(i, 1) * 2.2;
      const h = s * (0.9 + rnd(i, 2) * 0.5);
      kit.post(m.trunk, x, Y - 0.1, z, 0.22 + s * 0.05, h, { receive: false });
      kit.add(set[i % 3]!, i % 5 < 2 ? m.leaf2 : m.leaf, placed(x, Y + h + s * 0.45, z, rnd(i, 3) * 6.28, s, s * (0.9 + rnd(i, 4) * 0.4), s));
    };
    let k = 0;
    const wx = fx1 - fx0;
    const wz = fz1 - fz0;
    for (let i = 0; i < 46; i++) {
      const p = (i + rnd(i, 11) * 0.8) / 46;
      const off = 4 + rnd(i, 12) * 7;
      tree(fx0 + p * wx, fz1 + off, k++);
      tree(fx0 + p * wx, fz0 - off, k++);
      if (i % 2) tree(fx0 - off, fz0 + p * wz, k++);
      else tree(fx1 + off, fz0 + p * wz, k++);
    }
    const cx = (fx0 + fx1) / 2;
    const cz = (fz0 + fz1) / 2;
    const R = Math.hypot(wx, wz) / 2;
    for (let i = 0; i < 420; i++) {
      const a = rnd(i, 21) * Math.PI * 2;
      const r = R + 90 + Math.pow(rnd(i, 22), 0.7) * 240;
      tree(cx + Math.cos(a) * r, cz + Math.sin(a) * r, k++, far);
    }
    // Neighbouring sheds, clear of the site.
    for (let i = 0; i < 11; i++) {
      const a = ((i + rnd(i, 31) * 0.6) / 11) * Math.PI * 2;
      const r = R + 75 + rnd(i, 32) * 90;
      const w = 34 + rnd(i, 33) * 50;
      const d = 24 + rnd(i, 34) * 34;
      const h = 8 + rnd(i, 35) * 8;
      const x = cx + Math.cos(a) * r;
      const z = cz + Math.sin(a) * r;
      const turn = rnd(i, 36) < 0.5 ? 0 : Math.PI / 2;
      kit.block(i % 2 ? m.shed : m.shed2, x, Y - 0.1, z, w, h, d, turn);
      kit.block(m.roof, x, Y + h - 1.4, z, w + 0.3, 1.5, d + 0.3, turn);
    }
  }
  kit.build(group, 'yard-detail');
  return {
    group,
    drop,
    update(night) {
      m.glow.emissiveIntensity = 0.3 + 9 * night;
    },
    dispose() {
      kit.dispose();
      for (const g of owned) g.dispose();
      for (const x of Object.values(m)) x.dispose();
      for (const t of models) t.dispose();
    },
  };
}
