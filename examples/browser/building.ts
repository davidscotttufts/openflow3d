// A generic warehouse shell for the showcase: floor slab, clad walls with dock-door openings,
// steel columns and open roof trusses. Walls on the camera's side are hidden as it moves
// (a "dollhouse" cut), so the building never blocks the view of the equipment inside.
import { BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, type Camera, Quaternion, Vector3 } from 'three';

export interface BuildingOptions {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  /** Eaves height. Default 10 m. */
  height?: number;
  /** Door openings: the wall they're in, and their centre along it (x for north/south, z for east/west). */
  doors?: { wall: 'north' | 'south' | 'east' | 'west'; at: number; width?: number; height?: number }[];
}

export interface Building {
  group: Group;
  /** Hide the walls between the camera and the inside. Call every frame. */
  update(camera: Camera): void;
}

const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
const m4 = new Matrix4();
const q = new Quaternion();

/** A box from (x0, y0, z0) to (x1, y1, z1). */
function boxM(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Matrix4 {
  return m4.clone().compose(new Vector3((x0 + x1) / 2, y0, (z0 + z1) / 2), q, new Vector3(Math.abs(x1 - x0), y1 - y0, Math.abs(z1 - z0)));
}

function instanced(list: Matrix4[], mat: MeshStandardMaterial, shadows = true): InstancedMesh {
  const m = new InstancedMesh(box, mat, list.length);
  list.forEach((x, i) => m.setMatrixAt(i, x));
  m.castShadow = shadows;
  m.receiveShadow = true;
  return m;
}

export function makeBuilding(o: BuildingOptions): Building {
  const H = o.height ?? 10;
  const T = 0.25; // wall thickness
  const group = new Group();
  group.name = 'building';
  const cladding = new MeshStandardMaterial({ color: 0xdfe4ea, roughness: 0.85, metalness: 0.05 });
  const plinth = new MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.9 });
  const steel = new MeshStandardMaterial({ color: 0x8a96a3, roughness: 0.6, metalness: 0.3 });
  const slab = new MeshStandardMaterial({ color: 0xd4d8dd, roughness: 0.95 });
  const paint = new MeshStandardMaterial({ color: 0xf2c230, roughness: 0.8 });

  // Floor slab, a little proud of the ground grid, with a painted walkway line round the inside.
  const floor = new Mesh(box, slab);
  floor.applyMatrix4(boxM(o.x0, -0.06, o.z0, o.x1, 0.005, o.z1));
  floor.receiveShadow = true;
  group.add(floor);
  const w = 0.12, inset = 1.2;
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

  // Walls: cladding panels between door openings, a lintel over each door, a darker plinth.
  const walls: Record<'north' | 'south' | 'east' | 'west', Group> = { north: new Group(), south: new Group(), east: new Group(), west: new Group() };
  const along = { north: [o.x0, o.x1], south: [o.x0, o.x1], east: [o.z0, o.z1], west: [o.z0, o.z1] } as const;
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
    // In wall coordinates: u along the wall, the wall's plane at the building edge.
    const place = (u0: number, u1: number, y0: number, y1: number) => {
      if (side === 'north') return boxM(u0, y0, o.z1, u1, y1, o.z1 + T);
      if (side === 'south') return boxM(u0, y0, o.z0 - T, u1, y1, o.z0);
      if (side === 'east') return boxM(o.x1, y0, u0, o.x1 + T, y1, u1);
      return boxM(o.x0 - T, y0, u0, o.x0, y1, u1);
    };
    const panels = spans.filter(([u0, u1]) => u1 - u0 > 0.05).map(([u0, u1]) => place(u0, u1, 1, H));
    const bases = spans.filter(([u0, u1]) => u1 - u0 > 0.05).map(([u0, u1]) => place(u0, u1, 0, 1));
    const lintels = doors.map((d) => place(d.at - (d.width ?? 3.6) / 2, d.at + (d.width ?? 3.6) / 2, d.height ?? 4.6, H));
    walls[side].add(instanced([...panels, ...lintels], cladding), instanced(bases, plinth));
    walls[side].name = `wall-${side}`;
    group.add(walls[side]);
  }

  // Steel: columns round the edge every 8 m, and a roof truss across the short span every 8 m.
  const cols: Record<'north' | 'south' | 'east' | 'west', Matrix4[]> = { north: [], south: [], east: [], west: [] };
  const beams: Matrix4[] = [];
  const spanX = o.x1 - o.x0 < o.z1 - o.z0; // trusses run across x when the building is longer in z
  const [l0, l1] = spanX ? [o.z0, o.z1] : [o.x0, o.x1];
  const n = Math.max(1, Math.round((l1 - l0) / 8));
  for (let i = 0; i <= n; i++) {
    const u = l0 + ((l1 - l0) * i) / n;
    if (spanX) {
      cols.west.push(boxM(o.x0 + 0.05, 0, u - 0.12, o.x0 + 0.29, H, u + 0.12));
      cols.east.push(boxM(o.x1 - 0.29, 0, u - 0.12, o.x1 - 0.05, H, u + 0.12));
      beams.push(boxM(o.x0, H - 0.05, u - 0.08, o.x1, H + 0.4, u + 0.08));
    } else {
      cols.south.push(boxM(u - 0.12, 0, o.z0 + 0.05, u + 0.12, H, o.z0 + 0.29));
      cols.north.push(boxM(u - 0.12, 0, o.z1 - 0.29, u + 0.12, H, o.z1 - 0.05));
      beams.push(boxM(u - 0.08, H - 0.05, o.z0, u + 0.08, H + 0.4, o.z1));
    }
  }
  // Purlins along the length, tying the trusses.
  for (let k = 1; k < 6; k++) {
    if (spanX) {
      const x = o.x0 + ((o.x1 - o.x0) * k) / 6;
      beams.push(boxM(x - 0.05, H + 0.3, l0, x + 0.05, H + 0.42, l1));
    } else {
      const z = o.z0 + ((o.z1 - o.z0) * k) / 6;
      beams.push(boxM(l0, H + 0.3, z - 0.05, l1, H + 0.42, z + 0.05));
    }
  }
  for (const side of ['north', 'south', 'east', 'west'] as const) if (cols[side].length) walls[side].add(instanced(cols[side], steel));
  const roof = instanced(beams, steel);
  roof.name = 'roof-steel';
  group.add(roof);

  const update = (camera: Camera) => {
    const p = camera.position;
    walls.west.visible = p.x > o.x0;
    walls.east.visible = p.x < o.x1;
    walls.south.visible = p.z > o.z0;
    walls.north.visible = p.z < o.z1;
    // Roof steel only from inside: from above it would cross the view of everything.
    roof.visible = p.y < H + 2;
  };
  return { group, update };
}
