// openflow3d/equipment-extra/three (experimental): procedural 3D for the stacker
// crane, the cube grid and the tugger train, in the style of the built-in
// equipment. Importing it registers the renderers with every view.
import { Group, type Material, Mesh, type Object3D } from 'three';
import type { FlowNode } from '../core/load.js';
import { type BuildContext, type EquipmentRenderer, registerRenderer } from '../three/equipment.js';
import { applyYawPitch, boxMatrix, unitBox } from '../three/geometry.js';
import { instanced, shadow } from '../three/handling.js';
import { StackerCrane } from './stacker.js';
import { CubeGrid } from './cubegrid.js';
import { TuggerTrain } from './tugger.js';

const BOX = unitBox();

/** A box from (x0, y0, z0) to (x1, y1, z1), in its parent's frame. */
function box(m: Material, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Mesh {
  const mesh = new Mesh(BOX, m);
  mesh.applyMatrix4(boxMatrix(x0, y0, z0, x1, y1, z1));
  return mesh;
}

function root(kind: string, node: FlowNode & { frame: { origin: { x: number; y: number; z: number }; yaw: number } }): Group {
  const g = new Group();
  g.name = `${kind}:${node.id}`;
  g.position.set(node.frame.origin.x, node.frame.origin.y, node.frame.origin.z);
  applyYawPitch(g, node.frame.yaw);
  return g;
}

// ---------------------------------------------------------------- stacker crane

/** Racks either side of the aisle, the floor and top rails, the P/D conveyors, and the crane: a mast that travels and a carriage that lifts. */
export const stackerRenderer: EquipmentRenderer = (node, ctx: BuildContext) => {
  if (!(node instanceof StackerCrane)) return null;
  const c = node;
  const t = ctx.theme;
  const g = root('stacker', c);
  const L = c.bays * c.bayPitch;
  const top = c.levelY(c.levels - 1) + c.levelHeight * 0.6;
  const steel = ctx.material(t.upright, { metalness: 0.4, roughness: 0.5 });
  const uprights = [];
  const beams = [];
  for (const side of [-1, 1]) {
    for (const z of [0.75, 1.75]) {
      for (let b = 0; b <= c.bays; b++) uprights.push(boxMatrix(b * c.bayPitch - 0.04, 0, side * z - 0.04, b * c.bayPitch + 0.04, top, side * z + 0.04));
      for (let l = 0; l < c.levels; l++) {
        const y = c.levelY(l);
        beams.push(boxMatrix(0, y - 0.1, side * z - 0.03, L, y - 0.01, side * z + 0.03));
      }
    }
  }
  g.add(instanced(uprights, steel), instanced(beams, ctx.material(t.beam, { roughness: 0.6 })));
  const rail = ctx.material(t.frame, { metalness: 0.5 });
  g.add(box(rail, -0.6, 0, -0.08, L + 0.4, 0.12, 0.08), box(rail, -0.6, top + 0.3, -0.06, L + 0.4, top + 0.4, 0.06));
  const belt = ctx.material(t.belt, { roughness: 0.8 });
  for (const z of [-0.7, 0.7]) g.add(box(belt, -1.2 - (z < 0 ? c.inputCapacity : c.outputCapacity) * 1.4 + 0.6, c.pdHeight - 0.08, z - 0.45, -0.5, c.pdHeight, z + 0.45));
  // The crane: two masts on a travelling base, the carriage with its forks between them.
  const crane = new Group();
  crane.name = `stacker:${c.id}:crane`;
  const body = ctx.material(t.lift, { metalness: 0.4 });
  crane.add(box(body, -0.7, 0.12, -0.35, 0.7, 0.45, 0.35));
  for (const x of [-0.55, 0.45]) crane.add(box(body, x, 0.45, -0.12, x + 0.1, top + 0.3, 0.12));
  const carriage = new Group();
  carriage.name = 'carriage';
  carriage.add(box(ctx.material(t.shuttle, { metalness: 0.3, roughness: 0.4 }), -0.45, -0.12, -0.55, 0.45, -0.02, 0.55));
  crane.add(carriage);
  g.add(crane);
  const update = (n: FlowNode) => {
    const p = (n as StackerCrane).carriage();
    crane.position.x = p.x;
    carriage.position.y = p.y;
  };
  update(c);
  return { object: shadow(g as Object3D), update };
};

// ---------------------------------------------------------------- cube grid

/** The grid's frame (posts at the cell corners, rails on top), a pick station at each port, and the robots driving on the rails. */
export const cubeGridRenderer: EquipmentRenderer = (node, ctx: BuildContext) => {
  if (!(node instanceof CubeGrid)) return null;
  const g = node;
  const t = ctx.theme;
  const o = root('cubegrid', g);
  const c = g.cellSize;
  const W = g.columns * c;
  const D = g.rows * c;
  const top = g.top;
  const posts = [];
  for (let i = 0; i <= g.columns; i++) for (let j = 0; j <= g.rows; j++) posts.push(boxMatrix(i * c - 0.02, 0, j * c - 0.02, i * c + 0.02, top - 0.06, j * c + 0.02));
  const rails = [];
  for (let j = 0; j <= g.rows; j++) rails.push(boxMatrix(0, top - 0.08, j * c - 0.03, W, top - 0.02, j * c + 0.03));
  for (let i = 0; i <= g.columns; i++) rails.push(boxMatrix(i * c - 0.03, top - 0.08, 0, i * c + 0.03, top - 0.02, D));
  o.add(instanced(posts, ctx.material(t.frame, { metalness: 0.5, roughness: 0.4 })), instanced(rails, ctx.material(t.upright, { metalness: 0.4, roughness: 0.5 })));
  // Ports: a pick station in the port's cell, its top at the bin's height.
  const station = ctx.material(t.station, { roughness: 0.7 });
  const ports = g.ports.map((p) => {
    const [x, z] = g.cellXZ(p.x, p.z);
    return boxMatrix(x - c * 0.45, 0, z - c * 0.45, x + c * 0.45, 0.78, z + c * 0.45);
  });
  if (ports.length) o.add(instanced(ports, station));
  // Robots: a body and a lid, moved every frame.
  const body = ctx.material(t.shuttle, { metalness: 0.3, roughness: 0.4 });
  const lid = ctx.material(t.beam, { roughness: 0.5 });
  const robots = g.robots.map((_, i) => {
    const r = new Group();
    r.name = `cubegrid:${g.id}:robot:${i}`;
    r.add(box(body, -c * 0.45, 0, -c * 0.45, c * 0.45, 0.4, c * 0.45), box(lid, -c * 0.4, 0.4, -c * 0.4, c * 0.4, 0.46, c * 0.4));
    o.add(r);
    return r;
  });
  const update = (n: FlowNode) => {
    const grid = n as CubeGrid;
    robots.forEach((r, i) => {
      const [x, z] = grid.robotCell(i);
      const [lx, lz] = grid.cellXZ(x, z);
      r.position.set(lx, grid.top, lz);
    });
  };
  update(g);
  return { object: shadow(o as Object3D), update };
};

// ---------------------------------------------------------------- tugger train

/** A box `len` long, `w` wide and `h` high, its base centred on (x, z), turned to `yaw`. */
function laid(m: Material, x: number, z: number, yaw: number, len: number, w: number, y0: number, h: number): Group {
  const g = new Group();
  g.add(box(m, -len / 2, y0, -w / 2, len / 2, y0 + h, w / 2));
  g.position.set(x, 0, z);
  g.rotation.y = yaw;
  return g;
}

/** The route as a painted floor line, the depot and stop pads, and each train: a tug and its trailers, following the route. */
export const tuggerRenderer: EquipmentRenderer = (node, ctx: BuildContext) => {
  if (!(node instanceof TuggerTrain)) return null;
  const tg = node;
  const t = ctx.theme;
  const o = new Group();
  o.name = `tugger:${tg.id}`;
  const paint = ctx.material(t.station, { roughness: 0.9 });
  const n = tg.route.length;
  for (let i = 0; i < n; i++) {
    const [ax, az] = tg.route[i]!;
    const [bx, bz] = tg.route[(i + 1) % n]!;
    const len = Math.hypot(bx - ax, bz - az);
    if (len > 0) o.add(laid(paint, (ax + bx) / 2, (az + bz) / 2, Math.atan2(-(bz - az), bx - ax), len, 0.12, 0, 0.005));
  }
  const pad = ctx.material(t.frame, { roughness: 0.8 });
  const [dx, dz] = tg.route[0]!;
  o.add(laid(pad, dx, dz, tg.frame.yaw, 3, 3, 0, 0.01));
  for (const s of tg.stops) {
    const [x, z] = tg.route[s.at]!;
    o.add(laid(pad, x + 1.4, z, 0, 2, 2.6, 0, 0.01));
  }
  const tugM = ctx.material(t.shuttle, { metalness: 0.3, roughness: 0.4 });
  const cab = ctx.material(t.lift, { metalness: 0.3 });
  const deck = ctx.material(t.beam, { roughness: 0.6 });
  const trailerLen = 0.7 * Math.ceil(tg.trailerCapacity / 2);
  const trains = tg.trains.map((_, i) => {
    const tug = new Group();
    tug.name = `tugger:${tg.id}:train:${i}`;
    tug.add(box(tugM, -0.7, 0.1, -0.45, 0.7, 0.7, 0.45), box(cab, -0.6, 0.7, -0.4, 0, 1.6, 0.4));
    o.add(tug);
    const trailers = Array.from({ length: tg.trailers }, (_, k) => {
      const tr = new Group();
      tr.name = `tugger:${tg.id}:train:${i}:trailer:${k}`;
      tr.add(box(deck, -trailerLen / 2, 0.3, -0.55, trailerLen / 2, 0.45, 0.55));
      o.add(tr);
      return tr;
    });
    return { tug, trailers };
  });
  const place = (g: Group, s: number) => {
    const [x, z] = tg.pointAt(s);
    const [x2, z2] = tg.pointAt(s + 0.05);
    g.position.set(x, 0, z);
    g.rotation.y = Math.atan2(-(z2 - z), x2 - x);
  };
  const update = (nd: FlowNode) => {
    const tt = nd as TuggerTrain;
    trains.forEach(({ tug, trailers }, i) => {
      const s = tt.trainAt(i);
      place(tug, s);
      trailers.forEach((tr, k) => place(tr, s - tt.trailerOffset(k)));
    });
  };
  update(tg);
  return { object: shadow(o as Object3D), update };
};

/** The renderers of openflow3d/equipment-extra, for a view's `renderers` option (importing this entry registers them anyway). */
export const equipmentExtraRenderers: EquipmentRenderer[] = [stackerRenderer, cubeGridRenderer, tuggerRenderer];

for (const r of equipmentExtraRenderers) registerRenderer(r);
