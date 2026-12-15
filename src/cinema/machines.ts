// Built-in machines and people to stand in when no model is given: a
// counterbalance forklift, a low automated vehicle and a plain figure in a
// hi-vis vest. Made of rounded shapes in the theme's colours; front along +X.
import { BoxGeometry, CapsuleGeometry, Color, CylinderGeometry, Group, Mesh, type MeshStandardMaterial, type Object3D, SphereGeometry } from 'three';
import { profile, roundedBox } from './facade.js';
import { paint } from './kit.js';
import { cartonsTexture } from './signs.js';
import { shade } from './surface.js';
import type { ThemeColors } from './theme.js';

type Colors = Record<keyof ThemeColors, number>;

const part = (to: Object3D, g: Mesh['geometry'], m: MeshStandardMaterial, x: number, y: number, z: number) => {
  const b = new Mesh(g, m);
  b.position.set(x, y, z);
  b.castShadow = b.receiveShadow = true;
  to.add(b);
  return b;
};

/** A forklift. The middle of a load on its forks is at x = 0.6; its part `carriage` is the forks, which go up and down. */
export function makeForklift(c: Colors): Group {
  const g = new Group();
  g.name = 'forklift';
  const body = paint(c.accent, 0.35, 0.2);
  const dark = paint(0x202326, 0.6, 0.3);
  const steel = paint(0x8d949b, 0.35, 0.8);
  const tyre = paint(0x151617, 0.95, 0);
  const red = paint(0xb3261e, 0.4, 0, { emissive: new Color(0xff2a1a), emissiveIntensity: 0.6 });
  const white = paint(0xffffff, 0.2, 0, { emissive: new Color(0xfff6e0), emissiveIntensity: 2 });
  part(g, profile([[-1.82, 0.32], [-0.38, 0.18], [-0.34, 0.5], [-0.72, 0.62], [-0.8, 0.95], [-1.5, 1.02], [-1.8, 0.8]], 1.06, 0.06), body, 0, 0, 0);
  part(g, roundedBox(0.36, 0.72, 1.1, 0.1), dark, -1.72, 0.26, 0);
  part(g, roundedBox(0.5, 0.14, 0.52, 0.05), dark, -1.08, 0.98, 0);
  const rest = part(g, roundedBox(0.12, 0.55, 0.5, 0.05), dark, -1.34, 1.06, 0);
  rest.rotation.z = 0.16;
  for (const s of [-1, 1]) {
    for (const [x, r] of [[-0.42, 0.3], [-1.45, 0.25]] as const) {
      part(g, new CylinderGeometry(r, r, 0.22, 24).rotateX(Math.PI / 2), tyre, x, r, s * 0.48);
      part(g, new CylinderGeometry(r * 0.5, r * 0.5, 0.23, 16).rotateX(Math.PI / 2), steel, x, r, s * 0.48);
    }
    // Overhead guard.
    const front = part(g, new BoxGeometry(0.06, 1.5, 0.06), dark, -0.5, 1.42, s * 0.46);
    front.rotation.z = 0.14;
    part(g, new BoxGeometry(0.06, 1.18, 0.06), dark, -1.5, 1.58, s * 0.46);
    part(g, new BoxGeometry(1.0, 0.06, 0.06), dark, -1.08, 2.15, s * 0.46);
    part(g, new BoxGeometry(0.1, 2.05, 0.09), dark, -0.12, 1.12, s * 0.3);
    part(g, new BoxGeometry(0.06, 0.12, 0.14), white, -0.46, 1.85, s * 0.52);
    part(g, new BoxGeometry(0.04, 0.12, 0.12), red, -1.92, 0.86, s * 0.4);
  }
  for (let i = 0; i < 6; i++) part(g, new BoxGeometry(0.05, 0.05, 0.92), dark, -1.5 + i * 0.17, 2.16, 0);
  part(g, new CylinderGeometry(0.04, 0.04, 1.9, 10), steel, -0.12, 1.1, 0);
  const wheel = part(g, new CylinderGeometry(0.17, 0.17, 0.03, 18), dark, -0.66, 1.2, 0);
  wheel.rotation.z = 0.5;
  const carriage = new Group();
  for (const y of [0.16, 0.48]) part(carriage, new BoxGeometry(0.06, 0.1, 0.95), dark, -0.02, y, 0);
  for (const z of [-0.3, -0.1, 0.1, 0.3]) part(carriage, new BoxGeometry(0.04, 0.8, 0.04), dark, -0.02, 0.85, z);
  for (const s of [-1, 1]) {
    part(carriage, new BoxGeometry(0.05, 0.5, 0.12), steel, 0.02, 0.3, s * 0.22);
    part(carriage, new BoxGeometry(1.1, 0.04, 0.12), steel, 0.55, 0.06, s * 0.22);
  }
  carriage.name = 'carriage';
  g.add(carriage);
  return g;
}

/** A low automated vehicle that carries a pallet on its deck, 0.36 m high. */
export function makeAgv(c: Colors): Group {
  const g = new Group();
  g.name = 'agv';
  const body = paint(0xe9ebed, 0.3, 0.15);
  const dark = paint(0x1d2023, 0.5, 0.3);
  const accent = paint(c.accent, 0.4, 0.1);
  const light = paint(0x3fd0ff, 0.2, 0, { emissive: new Color(0x2cc4ff), emissiveIntensity: 3 });
  part(g, roundedBox(1.3, 0.2, 0.84, 0.07), body, 0, 0.07, 0);
  part(g, roundedBox(1.36, 0.1, 0.88, 0.04), dark, 0, 0.03, 0);
  part(g, new BoxGeometry(1.12, 0.04, 0.72), dark, 0, 0.3, 0);
  for (const s of [-1, 1]) {
    part(g, new BoxGeometry(1.1, 0.025, 0.012), light, 0, 0.2, s * 0.424);
    part(g, new BoxGeometry(0.012, 0.03, 0.56), light, s * 0.656, 0.2, 0);
    part(g, new BoxGeometry(0.3, 0.07, 0.014), accent, -0.35, 0.145, s * 0.423);
    part(g, new CylinderGeometry(0.05, 0.05, 0.07, 14), dark, s * 0.58, 0.31, s * 0.34);
  }
  return g;
}

/** A plain standing figure in a vest, for people when no model is given. */
export function makeFigure(c: Colors, key = 0): Group {
  const g = new Group();
  g.name = 'figure';
  const skin = paint([0xe2bd9b, 0xb98560, 0x7d5238, 0xd2a27c][key % 4]!, 0.7, 0);
  const trousers = paint([0x2c3440, 0x3b3f46, 0x27313b][key % 3]!, 0.9, 0);
  const shirt = paint(0x4a5664, 0.9, 0);
  const vest = paint(c.vest, 0.7, 0);
  const tape = paint(0xe8ebe6, 0.25, 0.3);
  const hat = paint(0xf2f2ee, 0.35, 0);
  for (const s of [-1, 1]) {
    part(g, new CapsuleGeometry(0.075, 0.66, 6, 14), trousers, 0, 0.44, s * 0.095);
    part(g, roundedBox(0.27, 0.09, 0.1, 0.03), paint(shade(0x2a2522, 1), 0.8), 0.045, 0, s * 0.095);
    const arm = part(g, new CapsuleGeometry(0.048, 0.5, 6, 12), shirt, 0.03, 1.14, s * 0.235);
    arm.rotation.x = s * 0.1;
    part(g, new SphereGeometry(0.05, 12, 10), skin, 0.05, 0.84, s * 0.262);
  }
  part(g, new CapsuleGeometry(0.155, 0.34, 8, 18), vest, 0, 1.17, 0).scale.set(0.82, 1, 1.12);
  for (const y of [1.0, 1.16]) part(g, new CylinderGeometry(0.162, 0.162, 0.045, 20), tape, 0, y, 0).scale.set(0.83, 1, 1.12);
  part(g, new CylinderGeometry(0.05, 0.055, 0.1, 12), skin, 0, 1.48, 0);
  part(g, new SphereGeometry(0.105, 20, 16), skin, 0.01, 1.61, 0).scale.set(1, 1.18, 0.9);
  part(g, new SphereGeometry(0.122, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), hat, 0, 1.64, 0);
  part(g, new CylinderGeometry(0.15, 0.15, 0.012, 20), hat, 0.03, 1.645, 0);
  return g;
}

/** A taped carton, 1 × 1 × 1 m, to scale to a case. */
export function makeCarton(): Group {
  const g = new Group();
  g.name = 'carton';
  part(g, new BoxGeometry(1, 1, 1), paint(0xffffff, 0.88, 0, { map: cartonsTexture(1, 1, 6) }), 0, 0.5, 0);
  return g;
}

/** A full pallet of cartons, 1.2 × 0.8 m and 1.15 m high. */
export function makePalletLoad(): Group {
  const g = new Group();
  g.name = 'pallet';
  const wood = paint(0xa98255, 0.9, 0);
  for (const z of [-0.34, 0, 0.34]) part(g, new BoxGeometry(1.2, 0.1, 0.1), wood, 0, 0.05, z);
  for (const z of [-0.33, -0.165, 0, 0.165, 0.33]) part(g, new BoxGeometry(1.2, 0.024, 0.13), wood, 0, 0.112, z);
  part(g, new BoxGeometry(1.15, 1.02, 0.77), paint(0xffffff, 0.86, 0, { map: cartonsTexture(3, 4, 1) }), 0, 0.634, 0);
  return g;
}
