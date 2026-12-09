// A steel mezzanine for the showcase: a grating deck on columns, railings with a toe board
// round its open edges, a straight stair down one side and a few desks on top. It gives the
// walk view somewhere to climb to (its deck and stair are walk surfaces, its columns obstacles).
import { BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import type { WalkSurface } from '../../src/three/index.js';

export interface MezzanineOptions {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** Top of the deck. Default 3.5 m. */
  height?: number;
  /** The stair: down from the deck's south edge (+z), centred at this x. */
  stairX: number;
}

export interface Mezzanine {
  group: Group;
  /** The deck and the stair, for `view.walker.setSurfaces`. */
  surfaces: WalkSurface[];
  /** Columns and desks as boxes (x, z footprint from `y` up `height` metres), for `view.walkWorld`. */
  obstacles: { id: string; x0: number; z0: number; x1: number; z1: number; y: number; height: number }[];
}

const RISE = 0.18;
const GOING = 0.25;
const WIDE = 1.2;

const unit = new BoxGeometry(1, 1, 1);
/** A box from (x0, y0, z0) to (x1, y1, z1). */
const boxM = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
  new Matrix4().compose(new Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), new Quaternion(), new Vector3(Math.abs(x1 - x0) || 0.01, Math.abs(y1 - y0) || 0.01, Math.abs(z1 - z0) || 0.01));

function instanced(list: Matrix4[], mat: MeshStandardMaterial, shadows = true): InstancedMesh {
  const m = new InstancedMesh(unit, mat, list.length);
  list.forEach((x, i) => m.setMatrixAt(i, x));
  m.castShadow = shadows;
  m.receiveShadow = true;
  return m;
}

const steel = new MeshStandardMaterial({ color: 0x8d949b, roughness: 0.55, metalness: 0.6 });
const grating = new MeshStandardMaterial({ color: 0xa7adb3, roughness: 0.7, metalness: 0.5 });
const yellow = new MeshStandardMaterial({ color: 0xf2c230, roughness: 0.6 });
const desk = new MeshStandardMaterial({ color: 0xd9d4c7, roughness: 0.8 });
const screen = new MeshStandardMaterial({ color: 0x1e2328, roughness: 0.3, emissive: 0x16324a, emissiveIntensity: 0.6 });

export function makeMezzanine(o: MezzanineOptions): Mezzanine {
  const H = o.height ?? 3.5;
  const T = 0.3; // deck and edge beam
  const group = new Group();
  group.name = 'mezzanine';
  const { x0, z0, x1, z1 } = o;

  // Deck, edge beams and columns (every ~5 m along both long edges).
  group.add(instanced([boxM(x0, H - 0.05, z0, x1, H, z1)], grating));
  const frame: Matrix4[] = [boxM(x0, H - T, z0, x1, H - 0.05, z0 + 0.15), boxM(x0, H - T, z1 - 0.15, x1, H - 0.05, z1), boxM(x0, H - T, z0, x0 + 0.15, H - 0.05, z1), boxM(x1 - 0.15, H - T, z0, x1, H - 0.05, z1)];
  const obstacles: Mezzanine['obstacles'] = [];
  const nx = Math.max(1, Math.round((x1 - x0) / 5));
  for (let i = 0; i <= nx; i++) {
    const x = x0 + 0.15 + ((x1 - x0 - 0.3) * i) / nx;
    for (const z of [z0 + 0.15, z1 - 0.15]) {
      frame.push(boxM(x - 0.1, 0, z - 0.1, x + 0.1, H - T, z + 0.1));
      obstacles.push({ id: `mezzanine-column-${obstacles.length}`, x0: x - 0.1, z0: z - 0.1, x1: x + 0.1, z1: z + 0.1, y: 0, height: H - T });
    }
    frame.push(boxM(x - 0.06, H - T, z0, x + 0.06, H - 0.05, z1)); // a joist across
  }
  group.add(instanced(frame, steel));

  // The stair: down from the south edge.
  const steps = Math.round(H / RISE);
  const run = steps * GOING;
  const sx = o.stairX;
  const treads: Matrix4[] = [];
  for (let k = 0; k < steps; k++) {
    const y = H - ((k + 1) / steps) * H;
    const z = z1 + (k + 0.5) * GOING;
    treads.push(boxM(sx - WIDE / 2, y, z - GOING / 2 - 0.02, sx + WIDE / 2, y + 0.04, z + GOING / 2));
  }
  group.add(instanced(treads, grating));
  // Stringers and handrails on both sides: boxes along the pitch.
  const len = Math.hypot(run, H);
  const pitch = Math.atan2(H, run);
  for (const side of [-1, 1]) {
    for (const [lift, t] of [[0, 0.25], [1.0, 0.05]] as const) {
      const m = new Mesh(new BoxGeometry(0.06, t, len), steel);
      m.position.set(sx + side * (WIDE / 2 + 0.04), H / 2 + lift, z1 + run / 2);
      m.rotation.x = pitch;
      m.castShadow = true;
      group.add(m);
    }
  }

  // Railings (posts every metre, a top rail, a mid rail and a yellow toe board) on every edge,
  // open where the stair leaves the deck.
  const rails: Matrix4[] = [];
  const toes: Matrix4[] = [];
  const edge = (ax: number, az: number, bx: number, bz: number) => {
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az)));
    for (let i = 0; i < n; i++) {
      const [px, pz] = [ax + ((bx - ax) * i) / n, az + ((bz - az) * i) / n];
      const [qx, qz] = [ax + ((bx - ax) * (i + 1)) / n, az + ((bz - az) * (i + 1)) / n];
      const mx = (px + qx) / 2;
      if (pz === z1 && qz === z1 && Math.abs(mx - sx) < WIDE / 2 + 0.3) continue; // the stair's head
      rails.push(boxM(px - 0.025, H, pz - 0.025, px + 0.025, H + 1.1, pz + 0.025));
      for (const y of [H + 1.05, H + 0.55]) rails.push(boxM(Math.min(px, qx) - 0.02, y, Math.min(pz, qz) - 0.02, Math.max(px, qx) + 0.02, y + 0.05, Math.max(pz, qz) + 0.02));
      toes.push(boxM(Math.min(px, qx), H, Math.min(pz, qz) - 0.01, Math.max(px, qx), H + 0.12, Math.max(pz, qz) + 0.01));
    }
  };
  edge(x0, z0, x1, z0);
  edge(x1, z0, x1, z1);
  edge(x1, z1, x0, z1);
  edge(x0, z1, x0, z0);
  group.add(instanced(rails, steel, false), instanced(toes, yellow, false));

  // A row of desks with screens along the north rail, looking out over the floor.
  const desks: Matrix4[] = [];
  const screens: Matrix4[] = [];
  for (let x = x0 + 2; x + 1.6 <= x1 - 1; x += 2.4) {
    desks.push(boxM(x, H, z0 + 0.6, x + 1.6, H + 0.74, z0 + 1.4));
    obstacles.push({ id: `mezzanine-desk-${desks.length}`, x0: x, z0: z0 + 0.6, x1: x + 1.6, z1: z0 + 1.4, y: H, height: 0.74 });
    screens.push(boxM(x + 0.3, H + 0.74, z0 + 0.75, x + 1.3, H + 1.3, z0 + 0.8));
  }
  group.add(instanced(desks, desk), instanced(screens, screen, false));

  const surfaces: WalkSurface[] = [
    { kind: 'deck', x0, z0, x1, z1, y: H },
    { kind: 'stair', from: { x: sx, y: H, z: z1 }, to: { x: sx, y: 0, z: z1 + run }, width: WIDE },
  ];
  return { group, surfaces, obstacles };
}
