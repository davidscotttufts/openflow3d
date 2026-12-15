// three.js objects for a load plan: each case a box coloured by its stop, on
// its pallet, at its place in the trailer. three.js is passed in (`import *
// as THREE from 'three'`), so openflow3d/delivery stays free of three.js for
// Node and the CLI, and no page bundle carries this code.
import type * as ThreeNS from 'three';
import { caseBox } from './geometry.js';
import type { LoadPlan } from './plan.js';
import { palletPlaces } from './unload.js';

/** The three.js classes `deliveryObjects` uses: pass `THREE` itself. */
export type DeliveryThree = Pick<typeof ThreeNS, 'Group' | 'Mesh' | 'BoxGeometry' | 'MeshStandardMaterial' | 'Color'>;

/** Options for `deliveryObjects`. */
export interface DeliveryObjectsOptions {
  /** A colour per stop id (CSS colour or 0xRRGGBB). Stops not listed get a colour from a fixed palette, in stop order. */
  stopColours?: Record<string, string | number>;
  /** Gap between pallets in a row and between rows, m. Default 0.05. */
  gap?: number;
  /** Extra gap between compartments, m. Default 0.15. */
  compartmentGap?: number;
  /** Height of the pallet's deck the cases stand on, m. Default 0.144. */
  deck?: number;
}

/** What a page changes as it steps through the stops. */
export interface DeliveryHighlight {
  /** Cases to hide (already unloaded). */
  hidden?: Iterable<string>;
  /** Cases being unloaded now: drawn glowing. */
  unloading?: Iterable<string>;
  /** Cases moved off and put back: drawn red. */
  moved?: Iterable<string>;
}

/** The objects of a load plan and a way to highlight cases. */
export interface DeliveryObjects {
  /** The whole load: add it to a scene. Metres, +Y up, the trailer's nose at x = 0 and the door towards +x, lanes along +z. */
  group: ThreeNS.Group;
  /** Each case's mesh, by case id (`mesh.name` is the id; `userData` holds its stop, order and pallet). */
  cases: Map<string, ThreeNS.Mesh>;
  /** Each pallet's deck mesh, by pallet id. */
  pallets: Map<string, ThreeNS.Mesh>;
  /** The colour of each stop, as 0xRRGGBB. */
  stopColours: Map<string, number>;
  /** Set what is hidden and highlighted; everything not listed is drawn plain. */
  highlight(h?: DeliveryHighlight): void;
  /** Free the geometries and materials. */
  dispose(): void;
}

// Distinct colours, readable on light and dark backgrounds; repeated past the end.
const PALETTE = [0x3b7dd8, 0xe08a1e, 0x2e9e5b, 0x9b59b6, 0xd4b106, 0x1aa3a3, 0xc0507a, 0x6d7f3a, 0x8a6d3b, 0x5470c6];

/**
 * Build three.js objects for a load plan: each pallet a deck, each case a
 * box coloured by its stop, laid out as the trailer arrangement says. Use
 * `highlight` to step through a `simulateDelivery` result: hide the cases
 * of earlier stops, glow the stop's `unloadedIds`, redden its `rehandledIds`.
 * The plan is not validated here; validate it first.
 */
export function deliveryObjects(plan: LoadPlan, three: DeliveryThree, opts: DeliveryObjectsOptions = {}): DeliveryObjects {
  if (!three || typeof three.Group !== 'function') throw new TypeError('deliveryObjects: pass three.js as the second argument (import * as THREE from "three")');
  const gap = opts.gap ?? 0.05;
  const compGap = opts.compartmentGap ?? 0.15;
  const deck = opts.deck ?? 0.144;
  const group = new three.Group();
  group.name = plan.name ?? 'load plan';
  const stopColours = new Map<string, number>();
  plan.stops.forEach((s, i) => {
    const given = opts.stopColours?.[s];
    stopColours.set(s, given === undefined ? PALETTE[i % PALETTE.length]! : new three.Color(given).getHex());
  });

  // Floor places: rows along +x from the nose, lanes along +z.
  const palletById = new Map(plan.pallets.map((p) => [p.id, p]));
  const origin = new Map<string, [number, number]>();
  let x = 0;
  for (const c of plan.trailer.compartments) {
    for (const row of c.rows) {
      const length = Math.max(0, ...row.map((id) => (id === null ? 0 : (palletById.get(id)?.size[0] ?? 0))));
      let z = 0;
      for (const id of row) {
        const width = id === null ? Math.max(0, ...plan.pallets.map((p) => p.size[1])) : (palletById.get(id)?.size[1] ?? 0);
        if (id !== null) origin.set(id, [x, z]);
        z += width + gap;
      }
      x += length + gap;
    }
    x += compGap;
  }

  const geometries: ThreeNS.BufferGeometry[] = [];
  const materials: ThreeNS.Material[] = [];
  const pallets = new Map<string, ThreeNS.Mesh>();
  const deckMaterial = new three.MeshStandardMaterial({ color: 0x9c7a4f, roughness: 0.9 });
  materials.push(deckMaterial);
  const places = palletPlaces(plan);
  for (const p of plan.pallets) {
    const at = origin.get(p.id);
    if (!at) continue;
    const g = new three.BoxGeometry(p.size[0], deck, p.size[1]);
    geometries.push(g);
    const m = new three.Mesh(g, deckMaterial);
    m.name = p.id;
    m.position.set(at[0] + p.size[0] / 2, deck / 2, at[1] + p.size[1] / 2);
    m.userData = { pallet: p.id, compartment: places.get(p.id)?.compartment };
    group.add(m);
    pallets.set(p.id, m);
  }

  // One geometry per case size, one material per case (its highlight changes alone).
  const boxes = new Map<string, ThreeNS.BoxGeometry>();
  const cases = new Map<string, ThreeNS.Mesh>();
  const base = new Map<string, number>();
  for (const c of plan.cases) {
    const at = origin.get(c.pallet);
    if (!at) continue;
    const b = caseBox(c);
    const [dx, dy, dz] = [b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0];
    const key = `${dx},${dz},${dy}`;
    let g = boxes.get(key);
    if (!g) {
      g = new three.BoxGeometry(dx * 0.98, dz * 0.98, dy * 0.98); // a hair smaller, so neighbours show an edge
      boxes.set(key, g);
      geometries.push(g);
    }
    const colour = stopColours.get(c.stop) ?? 0x888888;
    const mat = new three.MeshStandardMaterial({ color: colour, roughness: 0.8 });
    materials.push(mat);
    const m = new three.Mesh(g, mat);
    m.name = c.id;
    m.position.set(at[0] + (b.x0 + b.x1) / 2, deck + (b.z0 + b.z1) / 2, at[1] + (b.y0 + b.y1) / 2);
    m.userData = { case: c.id, stop: c.stop, order: c.order, pallet: c.pallet };
    group.add(m);
    cases.set(c.id, m);
    base.set(c.id, colour);
  }

  const highlight = (h: DeliveryHighlight = {}) => {
    const hidden = new Set(h.hidden ?? []);
    const unloading = new Set(h.unloading ?? []);
    const moved = new Set(h.moved ?? []);
    for (const [id, m] of cases) {
      const mat = m.material as ThreeNS.MeshStandardMaterial;
      m.visible = !hidden.has(id);
      if (moved.has(id)) {
        mat.color.setHex(0xd62828);
        mat.emissive.setHex(0x5a0000);
      } else if (unloading.has(id)) {
        mat.color.setHex(base.get(id)!);
        mat.emissive.setHex(0x666666);
      } else {
        mat.color.setHex(base.get(id)!);
        mat.emissive.setHex(0x000000);
      }
    }
  };
  return {
    group,
    cases,
    pallets,
    stopColours,
    highlight,
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}
