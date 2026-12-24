// An invented warehouse, 40 × 30 m, as a location system would see it: 8
// pickers walking the aisles from a desk and 4 forklifts between the dock and
// the racks, every 2 s for 30 minutes, with ±0.15 m of position noise. All
// made up (no real site); deterministic, so docs, tests and the demo page agree.
import type { TagMap, TracksRecording, TrackPoint } from '../../src/tracks/index.js';

/** Aisles run along z at these x (metres); cross-aisles at z = 1 and z = 27. */
export const AISLES = [5, 10, 15, 20, 25, 30, 35];
export const DESK = { x: 2, z: 14 };
export const DOCK_X = 38.5;

export const warehouseTagMap: TagMap = {
  tagMap: 1,
  tags: {
    ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`P${i + 1}`, { kind: 'person' as const, name: `Picker ${i + 1}`, team: 'pickers' }])),
    ...Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`F${i + 1}`, { kind: 'forklift' as const, name: `Forklift ${i + 1}`, team: 'forklifts' }])),
  },
};

/** A small seeded generator (mulberry32), so the example is the same everywhere. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Leg = { x: number; z: number; speed: number; wait: number };

/** Where a tag is at every 0.5 s along its legs, sampled every `every` seconds. */
function follow(start: { x: number; z: number }, legs: () => Leg, until: number, every: number, noise: () => number): TrackPoint[] {
  const out: TrackPoint[] = [];
  let x = start.x;
  let z = start.z;
  let leg = legs();
  let waited = 0;
  const dt = 0.5;
  for (let t = 0, k = 0; t <= until + 1e-9; t += dt, k++) {
    if (k % Math.round(every / dt) === 0) out.push([Math.round(t * 10) / 10, Math.round((x + noise()) * 100) / 100, Math.round((z + noise()) * 100) / 100]);
    const d = Math.hypot(leg.x - x, leg.z - z);
    if (d > 1e-9) {
      const step = Math.min(d, leg.speed * dt);
      x += ((leg.x - x) / d) * step;
      z += ((leg.z - z) / d) * step;
    } else if ((waited += dt) >= leg.wait) {
      waited = 0;
      leg = legs();
    }
  }
  return out;
}

/** The recording: 8 pickers and 4 forklifts, 30 minutes, a position every 2 s. */
export function warehouseTracks(seed = 7): TracksRecording {
  const r = rng(seed);
  const noise = () => (r() - 0.5) * 0.3;
  const points: Record<string, TrackPoint[]> = {};
  for (let i = 0; i < 8; i++) {
    // A picker's tour: desk → a cross-aisle → down an aisle to a pick → (another pick) → back to the desk.
    const plan: Leg[] = [];
    const legs = (): Leg => {
      if (!plan.length) {
        const a = AISLES[Math.floor(r() * AISLES.length)]!;
        const end = r() < 0.5 ? 1 : 27;
        const p1 = 3 + r() * 22;
        const p2 = 3 + r() * 22;
        const walk = 1.1 + r() * 0.3;
        plan.push({ x: DESK.x, z: end, speed: walk, wait: 0 }, { x: a, z: end, speed: walk, wait: 0 }, { x: a, z: p1, speed: walk, wait: 10 + r() * 20 }, { x: a, z: p2, speed: walk, wait: 10 + r() * 20 }, { x: a, z: end, speed: walk, wait: 0 }, { x: DESK.x, z: end, speed: walk, wait: 0 }, { x: DESK.x, z: DESK.z, speed: walk, wait: 30 + r() * 60 });
      }
      return plan.shift()!;
    };
    points[`P${i + 1}`] = follow({ x: DESK.x, z: DESK.z + i * 0.6 - 2 }, legs, 1800, 2, noise);
  }
  for (let i = 0; i < 4; i++) {
    // A forklift: dock door → along the front cross-aisle → into an aisle end to put away → back.
    const plan: Leg[] = [];
    const door = 6 + i * 6;
    const legs = (): Leg => {
      if (!plan.length) {
        const a = AISLES[Math.floor(r() * AISLES.length)]!;
        const end = r() < 0.5 ? 1 : 27;
        const v = 2 + r();
        plan.push({ x: DOCK_X, z: end, speed: v, wait: 0 }, { x: a, z: end, speed: v, wait: 0 }, { x: a, z: end === 1 ? 3 + r() * 4 : 21 + r() * 4, speed: 1, wait: 20 + r() * 20 }, { x: a, z: end, speed: 1, wait: 0 }, { x: DOCK_X, z: end, speed: v, wait: 0 }, { x: DOCK_X, z: door, speed: v, wait: 40 + r() * 80 });
      }
      return plan.shift()!;
    };
    points[`F${i + 1}`] = follow({ x: DOCK_X, z: door }, legs, 1800, 2, noise);
  }
  return { tracks: 1, name: 'Invented warehouse, 30 minutes', source: 'example (invented)', tagMap: warehouseTagMap, points };
}
