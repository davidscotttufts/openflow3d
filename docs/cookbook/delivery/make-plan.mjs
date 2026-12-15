#!/usr/bin/env node
// Writes the invented delivery load plan used by docs/delivery.md:
// 3 compartments, 10 pallets, about 450 cases, 6 stops. Seeded, so the same
// seed always gives the same plan. No dependencies.
//
//   node docs/cookbook/delivery/make-plan.mjs            writes plan.json and plan.csv here
//   node docs/cookbook/delivery/make-plan.mjs --seed 3   another plan, printed to stdout
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** mulberry32, the same generator as openflow3d's Rng. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    let t = (s = (s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STOPS = ['stop-1', 'stop-2', 'stop-3', 'stop-4', 'stop-5', 'stop-6'];
// Compartments front (nose) to back (door): each with its pallets' rows of up to two lanes.
const COMPARTMENTS = [
  { id: 'frozen', pallets: 2, maxHeight: 1.4, sizes: [[0.4, 0.3, 0.2], [0.3, 0.2, 0.15]] },
  { id: 'chilled', pallets: 3, maxHeight: 1.6, sizes: [[0.4, 0.3, 0.25], [0.3, 0.2, 0.2], [0.4, 0.4, 0.2]] },
  { id: 'ambient', pallets: 5, maxHeight: 1.6, sizes: [[0.4, 0.3, 0.25], [0.6, 0.4, 0.3], [0.3, 0.2, 0.2], [0.4, 0.4, 0.3]] },
];
const PALLET = [1.2, 0.8];
const r3 = (v) => Math.round(v * 1000) / 1000;

/** The plan for a seed. */
export function makePlan(seed = 7) {
  const rand = rng(seed);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  // Fisher-Yates, so the order does not depend on the engine's sort.
  const shuffle = (list) => {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const pallets = [];
  const cases = [];
  const compartments = [];
  let n = 0;
  for (const comp of COMPARTMENTS) {
    const ids = [];
    for (let k = 1; k <= comp.pallets; k++) {
      const id = `${comp.id[0].toUpperCase()}${k}`;
      ids.push(id);
      pallets.push({ id, size: PALLET, maxHeight: comp.maxHeight, compartment: comp.id });
      // Two to four stops per pallet, the later ones meant to go lower.
      const stops = shuffle(STOPS).slice(0, 2 + Math.floor(rand() * 3)).sort((a, b) => STOPS.indexOf(b) - STOPS.indexOf(a));
      // Layers of one case size each: a full grid, less a few places; a place
      // above the first layer is used only if something below holds it up.
      const onPallet = [];
      let z = 0;
      for (;;) {
        const [l, w, h] = pick(comp.sizes);
        if (z + h > comp.maxHeight) break;
        const rotated = Math.floor(PALLET[0] / w) * Math.floor(PALLET[1] / l) > Math.floor(PALLET[0] / l) * Math.floor(PALLET[1] / w);
        const [dx, dy] = rotated ? [w, l] : [l, w];
        const layer = [];
        for (let i = 0; i < Math.floor(PALLET[0] / dx + 1e-9); i++)
          for (let j = 0; j < Math.floor(PALLET[1] / dy + 1e-9); j++) {
            if (rand() < 0.12) continue;
            const box = { x0: i * dx, y0: j * dy, x1: (i + 1) * dx, y1: (j + 1) * dy };
            const held = z === 0 || onPallet.some((c) => Math.abs(c.top - z) < 1e-9 && Math.min(c.box.x1, box.x1) - Math.max(c.box.x0, box.x0) > 0.01 && Math.min(c.box.y1, box.y1) - Math.max(c.box.y0, box.y0) > 0.01);
            if (held) layer.push({ size: [l, w, h], position: [r3(i * dx), r3(j * dy), r3(z)], rotated, box, top: z + h });
          }
        if (!layer.length) break;
        onPallet.push(...layer);
        z += h;
        if (onPallet.length > 40 + rand() * 20) break;
      }
      // Stops by layer, bottom up, latest first; then about one case in six swapped with another, as a planner would get some wrong.
      onPallet.forEach((c, i) => (c.stop = stops[Math.min(stops.length - 1, Math.floor((i / onPallet.length) * stops.length))]));
      for (const c of onPallet)
        if (rand() < 0.16) {
          const other = pick(onPallet);
          [c.stop, other.stop] = [other.stop, c.stop];
        }
      for (const c of onPallet) {
        // Weight: 300 kg/m³, a round invented density.
        const item = { id: `c${String(++n).padStart(4, '0')}`, size: c.size, position: c.position, pallet: id, order: `${c.stop}-${comp.id}`, stop: c.stop, weight: Math.round(c.size[0] * c.size[1] * c.size[2] * 3000) / 10 };
        if (c.rotated) item.rotated = true;
        const { weight } = item;
        delete item.weight;
        item.weight = weight; // after rotated, as loadPlanFromCsv writes it
        cases.push(item);
      }
    }
    // Floor places: two lanes, in a shuffled order (a plan to improve).
    const shuffled = shuffle(ids);
    const rows = [];
    for (let i = 0; i < shuffled.length; i += 2) rows.push([shuffled[i], shuffled[i + 1] ?? null]);
    compartments.push({ id: comp.id, rows });
  }
  return { version: 1, name: `Invented 6-stop delivery (seed ${seed})`, stops: STOPS, pallets, cases, trailer: { compartments } };
}

/** The same plan as the flat CSV, one row per case (see docs/delivery.md). */
export function planToCsv(plan) {
  const place = new Map();
  let row = 0;
  for (const c of plan.trailer.compartments)
    for (const r of c.rows) {
      row++;
      r.forEach((id, lane) => id && place.set(id, [row, lane + 1]));
    }
  const pallet = new Map(plan.pallets.map((p) => [p.id, p]));
  const head = 'case,order,stop,stop_seq,pallet,pallet_length,pallet_width,pallet_max_height,compartment,row,lane,length,width,height,x,y,z,rotated,weight';
  const lines = plan.cases.map((c) => {
    const p = pallet.get(c.pallet);
    const [r, l] = place.get(c.pallet);
    return [c.id, c.order, c.stop, plan.stops.indexOf(c.stop) + 1, p.id, p.size[0], p.size[1], p.maxHeight, p.compartment, r, l, ...c.size, ...c.position, c.rotated ? 1 : 0, c.weight ?? ''].join(',');
  });
  return `${[head, ...lines].join('\n')}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf('--seed');
  if (i > 0) {
    const seed = Number(process.argv[i + 1]);
    if (!Number.isInteger(seed)) throw new Error('--seed needs a whole number');
    console.log(JSON.stringify(makePlan(seed), null, 1));
  } else {
    const plan = makePlan();
    writeFileSync(new URL('plan.json', import.meta.url), `${JSON.stringify(plan, null, 1)}\n`);
    writeFileSync(new URL('plan.csv', import.meta.url), planToCsv(plan));
    console.log(`plan.json and plan.csv: ${plan.pallets.length} pallets, ${plan.cases.length} cases, ${plan.stops.length} stops`);
  }
}
