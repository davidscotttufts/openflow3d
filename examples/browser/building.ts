// A generic warehouse shell for the showcase: a concrete floor slab, clad walls with
// dock-door openings (dock shelters outside), steel columns, open roof
// trusses and high-bay lights. Walls on the camera's side are hidden as it moves (a
// "dollhouse" cut), so the building never blocks the view of the equipment inside.
//
// Textures (examples/assets): concrete from ambientCG "Concrete048" (CC0) and the rib
// pattern of ambientCG "CorrugatedSteel003" (CC0, normal map only, under our own paint).
import {
  BoxGeometry,
  CylinderGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  type Camera,
  Quaternion,
  RepeatWrapping,
  SRGBColorSpace,
  type Texture,
  TextureLoader,
  Vector2,
  Vector3,
} from 'three';

type Side = 'north' | 'south' | 'east' | 'west';

export interface BuildingOptions {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  /** Eaves height. Default 10 m. */
  height?: number;
  /** Door openings: the wall they're in, and their centre along it (x for north/south, z for east/west). */
  doors?: { wall: Side; at: number; width?: number; height?: number }[];
  /** Where the floor and cladding textures are (a URL folder ending in '/'). Without it, plain colours. */
  textures?: string;
}

export interface Building {
  group: Group;
  /** The outside of the walls' line, as given. */
  bounds: { x0: number; x1: number; z0: number; z1: number };
  /** Hide the walls between the camera and the inside. Call every frame. */
  update(camera: Camera): void;
}

const unit = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
const m4 = new Matrix4();
const q = new Quaternion();

/** A box from (x0, y0, z0) to (x1, y1, z1). */
function boxM(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Matrix4 {
  return m4.clone().compose(new Vector3((x0 + x1) / 2, y0, (z0 + z1) / 2), q, new Vector3(Math.abs(x1 - x0), y1 - y0, Math.abs(z1 - z0)));
}

function instanced(list: Matrix4[], mat: MeshStandardMaterial, shadows = true): InstancedMesh {
  const m = new InstancedMesh(unit, mat, list.length);
  list.forEach((x, i) => m.setMatrixAt(i, x));
  m.castShadow = shadows;
  m.receiveShadow = true;
  return m;
}

/** A box at its real size whose texture coordinates are in units of `tile` metres (so textures repeat, not stretch). */
function tiledBox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mat: MeshStandardMaterial, tile: number): Mesh {
  const w = Math.abs(x1 - x0);
  const h = y1 - y0;
  const d = Math.abs(z1 - z0);
  const g = new BoxGeometry(w, h, d);
  const uv = g.getAttribute('uv');
  const n = g.getAttribute('normal');
  for (let i = 0; i < uv.count; i++) {
    const [su, sv] = Math.abs(n.getX(i)) > 0.5 ? [d, h] : Math.abs(n.getZ(i)) > 0.5 ? [w, h] : [w, d];
    uv.setXY(i, (uv.getX(i) * su) / tile, (uv.getY(i) * sv) / tile);
  }
  const m = new Mesh(g, mat);
  m.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function load(loader: TextureLoader, url: string, color: boolean): Texture {
  const t = loader.load(url);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.anisotropy = 8;
  if (color) t.colorSpace = SRGBColorSpace;
  return t;
}

export function makeBuilding(o: BuildingOptions): Building {
  const H = o.height ?? 10;
  const T = 0.25; // wall thickness
  const group = new Group();
  group.name = 'building';
  const tex = o.textures ? new TextureLoader() : null;
  const cladding = new MeshStandardMaterial({ color: 0xe9edf1, roughness: 0.7, metalness: 0.05 });
  const plinth = new MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.9 });
  const steel = new MeshStandardMaterial({ color: 0x8a96a3, roughness: 0.6, metalness: 0.3 });
  const slab = new MeshStandardMaterial({ color: 0xd4d8dd, roughness: 0.9 });
  const paint = new MeshStandardMaterial({ color: 0xf2c230, roughness: 0.8 });
  const rubber = new MeshStandardMaterial({ color: 0x23262b, roughness: 0.95 });
  const lamp = new MeshStandardMaterial({ color: 0x3a3f46, roughness: 0.5, metalness: 0.5 });
  const glow = new MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff6e0, emissiveIntensity: 1.6 });
  if (tex) {
    const b = o.textures!;
    // Concrete repeats every 4 m; the cladding ribs every 1.2 m.
    const scale = new Vector2(1 / 4, 1 / 4);
    slab.map = load(tex, `${b}concrete-color.webp`, true);
    slab.normalMap = load(tex, `${b}concrete-normal.webp`, false);
    slab.roughnessMap = load(tex, `${b}concrete-rough.webp`, false);
    for (const t of [slab.map, slab.normalMap, slab.roughnessMap]) t.repeat.copy(scale);
    slab.normalScale.set(0.35, 0.35);
    slab.color.set(0xffffff);
    cladding.normalMap = load(tex, `${b}cladding-normal.webp`, false);
    cladding.normalScale.set(0.9, 0.9);
  }

  // Floor slab, a little proud of the ground grid, with a painted walkway line round the inside.
  const floor = tiledBox(o.x0, -0.06, o.z0, o.x1, 0.005, o.z1, slab, 1);
  floor.castShadow = false;
  group.add(floor);
  const w = 0.12;
  const inset = 1.2;
  group.add(
    instanced(
      [
        boxM(o.x0 + inset, 0.006, o.z0 + inset, o.x1 - inset, 0.012, o.z0 + inset + w),
        boxM(o.x0 + inset, 0.006, o.z1 - inset - w, o.x1 - inset, 0.012, o.z1 - inset),
        boxM(o.x0 + inset, 0.006, o.z0 + inset, o.x0 + inset + w, 0.012, o.z1 - inset),
        boxM(o.x1 - inset - w, 0.006, o.z0 + inset, o.x1 - inset, 0.012, o.z1 - inset),
      ],
      paint,
      false,
    ),
  );

  // Walls: cladding panels between door openings, a lintel over each door, a darker plinth;
  // outside each door a dock shelter (rubber pads).
  const walls: Record<Side, Group> = { north: new Group(), south: new Group(), east: new Group(), west: new Group() };
  const along = { north: [o.x0, o.x1], south: [o.x0, o.x1], east: [o.z0, o.z1], west: [o.z0, o.z1] } as const;
  const shelters: Matrix4[] = [];
  for (const side of ['north', 'south', 'east', 'west'] as const) {
    const [a0, a1] = along[side];
    const doors = (o.doors ?? []).filter((d) => d.wall === side).sort((p, r) => p.at - r.at);
    const spans: [number, number][] = [];
    let s = a0;
    for (const d of doors) {
      const half = (d.width ?? 3.6) / 2;
      spans.push([s, d.at - half]);
      s = d.at + half;
    }
    spans.push([s, a1]);
    // In wall coordinates: u along the wall, v out of the building (0 = outer face of the wall line), y up.
    const box = (u0: number, u1: number, y0: number, y1: number, v0 = 0, v1 = T): [number, number, number, number, number, number] => {
      if (side === 'north') return [u0, y0, o.z1 + v0, u1, y1, o.z1 + v1];
      if (side === 'south') return [u0, y0, o.z0 - v1, u1, y1, o.z0 - v0];
      if (side === 'east') return [o.x1 + v0, y0, u0, o.x1 + v1, y1, u1];
      return [o.x0 - v1, y0, u0, o.x0 - v0, y1, u1];
    };
    const m = (b: ReturnType<typeof box>) => boxM(...b);
    for (const [u0, u1] of spans.filter(([p, r]) => r - p > 0.05)) {
      walls[side].add(tiledBox(...box(u0, u1, 1, H), cladding, 1.2));
    }
    const bases = spans.filter(([p, r]) => r - p > 0.05).map(([u0, u1]) => m(box(u0, u1, 0, 1)));
    walls[side].add(instanced(bases, plinth));
    for (const d of doors) {
      const half = (d.width ?? 3.6) / 2;
      const top = d.height ?? 4.6;
      walls[side].add(tiledBox(...box(d.at - half, d.at + half, top, H), cladding, 1.2));
      // Shelter: two side pads and a head pad, standing 0.6 m out from the wall.
      shelters.push(
        m(box(d.at - half - 0.45, d.at - half + 0.05, -0.3, top + 0.3, T, T + 0.6)),
        m(box(d.at + half - 0.05, d.at + half + 0.45, -0.3, top + 0.3, T, T + 0.6)),
        m(box(d.at - half - 0.45, d.at + half + 0.45, top - 0.2, top + 0.6, T, T + 0.6)),
      );
      // (Bumpers, the dock leveler and the truck well are the engine's dock.)
    }
    walls[side].name = `wall-${side}`;
    group.add(walls[side]);
  }
  // The shelters belong to their walls (they hide with them).
  const shelterOf = (side: Side) => (o.doors ?? []).filter((d) => d.wall === side).length;
  let k = 0;
  for (const side of ['north', 'south', 'east', 'west'] as const) {
    const n = shelterOf(side);
    if (!n) continue;
    walls[side].add(instanced(shelters.slice(k * 3, (k + n) * 3), rubber));
    k += n;
  }

  // Steel: columns round the edge every 8 m, and a roof truss across the short span every 8 m.
  const cols: Record<Side, Matrix4[]> = { north: [], south: [], east: [], west: [] };
  const beams: Matrix4[] = [];
  const spanX = o.x1 - o.x0 < o.z1 - o.z0; // trusses run across x when the building is longer in z
  const [l0, l1] = spanX ? [o.z0, o.z1] : [o.x0, o.x1];
  const n = Math.max(1, Math.round((l1 - l0) / 8));
  // A column never stands in a door: one that would is moved to the nearer jamb, clear of the
  // opening and the dock shelter (doors sit between columns, as in real buildings).
  const clear = (side: Side, u: number) => {
    for (const d of (o.doors ?? []).filter((x) => x.wall === side)) {
      const half = (d.width ?? 3.6) / 2 + 0.3;
      if (Math.abs(u - d.at) < half) return u < d.at ? d.at - half : d.at + half;
    }
    return u;
  };
  for (let i = 0; i <= n; i++) {
    const u = l0 + ((l1 - l0) * i) / n;
    if (spanX) {
      const uw = clear('west', u);
      const ue = clear('east', u);
      cols.west.push(boxM(o.x0 + 0.05, 0, uw - 0.12, o.x0 + 0.29, H, uw + 0.12));
      cols.east.push(boxM(o.x1 - 0.29, 0, ue - 0.12, o.x1 - 0.05, H, ue + 0.12));
      beams.push(boxM(o.x0, H - 0.05, u - 0.08, o.x1, H + 0.4, u + 0.08));
    } else {
      const us = clear('south', u);
      const un = clear('north', u);
      cols.south.push(boxM(us - 0.12, 0, o.z0 + 0.05, us + 0.12, H, o.z0 + 0.29));
      cols.north.push(boxM(un - 0.12, 0, o.z1 - 0.29, un + 0.12, H, o.z1 - 0.05));
      beams.push(boxM(u - 0.08, H - 0.05, o.z0, u + 0.08, H + 0.4, o.z1));
    }
  }
  // Purlins along the length, tying the trusses.
  for (let k2 = 1; k2 < 6; k2++) {
    if (spanX) {
      const x = o.x0 + ((o.x1 - o.x0) * k2) / 6;
      beams.push(boxM(x - 0.05, H + 0.3, l0, x + 0.05, H + 0.42, l1));
    } else {
      const z = o.z0 + ((o.z1 - o.z0) * k2) / 6;
      beams.push(boxM(l0, H + 0.3, z - 0.05, l1, H + 0.42, z + 0.05));
    }
  }
  for (const side of ['north', 'south', 'east', 'west'] as const) if (cols[side].length) walls[side].add(instanced(cols[side], steel));
  const roof = new Group();
  roof.name = 'roof-steel';
  roof.add(instanced(beams, steel));

  // High-bay lights on a 10 m grid, hung under the trusses: a housing and a glowing lens.
  const housing = new CylinderGeometry(0.3, 0.42, 0.45, 16).translate(0, 0.225, 0);
  const lens = new CylinderGeometry(0.4, 0.4, 0.02, 16);
  const spots: Vector3[] = [];
  for (let x = o.x0 + 5; x < o.x1 - 2; x += 10) for (let z = o.z0 + 5; z < o.z1 - 2; z += 10) spots.push(new Vector3(x, H - 1.2, z));
  const hm = new InstancedMesh(housing, lamp, spots.length);
  const lm = new InstancedMesh(lens, glow, spots.length);
  spots.forEach((p, i) => {
    hm.setMatrixAt(i, m4.clone().makeTranslation(p.x, p.y, p.z));
    lm.setMatrixAt(i, m4.clone().makeTranslation(p.x, p.y - 0.01, p.z));
  });
  roof.add(hm, lm);
  group.add(roof);

  const update = (camera: Camera) => {
    const p = camera.position;
    walls.west.visible = p.x > o.x0;
    walls.east.visible = p.x < o.x1;
    walls.south.visible = p.z > o.z0;
    walls.north.visible = p.z < o.z1;
    // Roof steel and lights only from inside: from above they would cross the view of everything.
    roof.visible = p.y < H + 2;
  };
  return { group, update, bounds: { x0: o.x0, x1: o.x1, z0: o.z0, z1: o.z1 } };
}
