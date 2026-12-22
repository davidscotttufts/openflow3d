// docs/defaults.md lists every built-in default figure with its published
// range and source. These tests keep the page and the code from drifting
// apart (each listed default equals the code's, each low/high column equals
// the presets, and no default is missing), show the drift check catches a
// changed default, and check that the low and high presets bracket the
// defaults' results without changing any KPI.
import { describe, expect, it } from 'vitest';
import { DEFAULT_ENERGY_FIGURES, ENERGY_KINDS, ENERGY_PRESETS, energyModelAt, energyOfScenario, energyRange } from '../src/energy/index.js';
import { TIMING_DEFAULTS, buildOperations, timingAt, timingPreset } from '../src/operations/index.js';
import { DEFAULT_DELIVERY_TIMING, DELIVERY_TIMING_PRESETS, simulateDelivery } from '../src/delivery/index.js';
import { Simulation } from '../src/core/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (f: string): string => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const json = (f: string) => JSON.parse(read(f));
const { makePlan } = await mod(new URL('../docs/cookbook/delivery/make-plan.mjs', import.meta.url).href);

/** A row of a defaults table: the key, its default, and the low and high preset (null: none). */
interface Row {
  key: string;
  value: number;
  low: number | null;
  high: number | null;
  status: string;
  source: string;
}

const num = (s: string): number | null => {
  const t = s.replace(/[,\s]/g, '').replace(/[–—-]$/, '');
  if (t === '' || t === '—' || t === '-') return null;
  const n = Number(t);
  if (!Number.isFinite(n)) throw new Error(`not a number in docs/defaults.md: ${JSON.stringify(s)}`);
  return n;
};

/** Every table row of the page whose first cell is a `key`: | `key` | default | range | low | high | unit | status | source |. */
function parseDefaults(md: string): Row[] {
  const rows: Row[] = [];
  for (const line of md.split('\n')) {
    const m = /^\|\s*`([\w.]+)`\s*\|(.*)\|\s*$/.exec(line);
    if (!m) continue;
    const cells = m[2]!.split('|').map((c) => c.trim());
    if (cells.length < 7) throw new Error(`docs/defaults.md: row ${m[1]} has ${cells.length + 1} cells, needs 8`);
    rows.push({ key: m[1]!, value: num(cells[0]!) as number, low: num(cells[2]!), high: num(cells[3]!), status: cells[5]!, source: cells[6]! });
  }
  return rows;
}

/** Where a default that isn't in an exported object is set in the code: the file and the option's name in `<name> ?? <value>`. */
const LITERALS: Record<string, [file: string, name: string]> = {
  'dock.maneuverTime': ['src/core/equipment/dock.ts', 'maneuverTime'],
  'dock.handlingTime': ['src/core/equipment/dock.ts', 'handlingTime'],
  'fleet.speed': ['src/core/equipment/fleet.ts', 'speed'],
  'fleet.handlingTime': ['src/core/equipment/fleet.ts', 'handlingTime'],
  'crew.speed': ['src/core/equipment/crew.ts', 'speed'],
  'workstation.pickTime': ['src/core/equipment/workstation.ts', 'pickTime'],
  'pickArea.pickTime': ['src/operations/pick-area.ts', 'pickTime'],
  'pickArea.setupTime': ['src/operations/pick-area.ts', 'setupTime'],
  'pickArea.dropTime': ['src/operations/pick-area.ts', 'dropTime'],
  'drivers.boardTime': ['src/operations/managed-fleet.ts', 'boardTime'],
  'staging.loadTime': ['src/operations/staging.ts', 'loadTime'],
  'battery.low': ['src/operations/managed-fleet.ts', 'low'],
  'battery.resume': ['src/operations/managed-fleet.ts', 'resume'],
  'dock.capacity': ['src/core/equipment/dock.ts', 'capacity'],
  'conveyor.speed': ['src/core/track.ts', 'speed'],
  'sorter.speed': ['src/core/equipment/sorter.ts', 'speed'],
  'storageShuttle.speed': ['src/core/equipment/storage.ts', 'shuttle\\?\\.speed'],
  'storageShuttle.accel': ['src/core/equipment/storage.ts', 'shuttle\\?\\.accel'],
  'storageShuttle.handlingTime': ['src/core/equipment/storage.ts', 'shuttle\\?\\.handlingTime'],
  'storageLift.speed': ['src/core/equipment/storage.ts', 'lift\\?\\.speed'],
  'storageLift.accel': ['src/core/equipment/storage.ts', 'lift\\?\\.accel'],
  'storageLift.handlingTime': ['src/core/equipment/storage.ts', 'lift\\?\\.handlingTime'],
  'verticalLift.speed': ['src/core/equipment/lift.ts', 'speed'],
  'verticalLift.accel': ['src/core/equipment/lift.ts', 'accel'],
};

/** Every default `<name> ?? <number>` (or `<name> = <number>` in a destructuring) in a source file. */
const literalsIn = (text: string, name: string): number[] => [...text.matchAll(new RegExp(`\\b${name} (?:\\?\\?|=) (\\d+(?:\\.\\d+)?)\\b`, 'g'))].map((m) => Number(m[1]));

/** The figures of the delayed-truck example site the page lists, read from its files. */
function exampleFigures(): Record<string, number> {
  const sc = json('examples/operations/forklift-dock.json');
  const ops = json('examples/operations/forklift-dock-operations.json');
  const node = (id: string) => sc.nodes.find((n: { id: string }) => n.id === id);
  const appts = ops.yards[0].appointments as { at: number; leaveBy: number; noShow: number; late: { triangular: number[] }; loads: number }[];
  const one = <T>(xs: T[], what: string): T => {
    if (new Set(xs.map((x) => JSON.stringify(x))).size !== 1) throw new Error(`the example's trucks differ in ${what}`);
    return xs[0]!;
  };
  const late = one(appts.map((a) => a.late.triangular), 'late');
  return {
    'example.dock.handlingTime': node('door-1').handlingTime,
    'example.dock.capacity': node('door-1').capacity,
    'example.conveyor.speed': node('infeed').speed,
    'example.crew.speed': node('floor').speed,
    'example.crew.breakAfter': node('floor').breaks.after,
    'example.crew.breakLength': node('floor').breaks.length,
    'example.fleet.speed': node('forklifts').speed,
    'example.fleet.handlingTime': node('forklifts').handlingTime,
    'example.drivers.boardTime': ops.fleets.forklifts.drivers.boardTime,
    'example.battery.runtime': ops.fleets.forklifts.battery.runtime,
    'example.battery.chargeTime': ops.fleets.forklifts.battery.chargeTime,
    'example.truck.window': one(appts.map((a) => a.leaveBy - a.at), 'leaveBy - at'),
    'example.truck.early': -late[0]!,
    'example.truck.late': late[2]!,
    'example.truck.noShow': one(appts.map((a) => a.noShow), 'noShow'),
    'example.truck.loadsMin': Math.min(...appts.map((a) => a.loads)),
    'example.truck.loadsMax': Math.max(...appts.map((a) => a.loads)),
  };
}

interface Code {
  energy: typeof DEFAULT_ENERGY_FIGURES;
  energyPresets: typeof ENERGY_PRESETS;
  timing: readonly { key: string; value: number; low: number; high: number }[];
  literals: Record<string, number[]>;
  delivery: Record<string, number>;
  deliveryFast: Record<string, number>;
  deliverySlow: Record<string, number>;
  example: Record<string, number>;
}

const flat = (o: object, at = ''): Record<string, number> =>
  Object.fromEntries(Object.entries(o).flatMap(([k, v]) => (typeof v === 'number' ? [[`${at}${k}`, v]] : v && typeof v === 'object' ? Object.entries(flat(v, `${at}${k}.`)) : [])));

function codeNow(): Code {
  const delivery = flat(DEFAULT_DELIVERY_TIMING);
  delete delivery.seed;
  return {
    energy: DEFAULT_ENERGY_FIGURES,
    energyPresets: ENERGY_PRESETS,
    timing: TIMING_DEFAULTS,
    literals: Object.fromEntries(Object.entries(LITERALS).map(([k, [file, name]]) => [k, literalsIn(read(file), name)])),
    delivery,
    deliveryFast: flat(DELIVERY_TIMING_PRESETS.fast),
    deliverySlow: flat(DELIVERY_TIMING_PRESETS.slow),
    example: exampleFigures(),
  };
}

/** Every difference between the page and the code; empty when they agree. */
function drift(rows: readonly Row[], code: Code): string[] {
  const out: string[] = [];
  const byKey = new Map<string, Row>();
  for (const r of rows) {
    if (byKey.has(r.key)) out.push(`${r.key}: listed twice`);
    byKey.set(r.key, r);
    if (!/^(within range|adjusted|assumption|outside published range, proposed new value .+)/.test(r.status)) out.push(`${r.key}: status "${r.status}" is not within range, adjusted, assumption or outside published range, proposed new value X`);
    if (!r.source) out.push(`${r.key}: no source`);
  }
  const seen = new Set<string>();
  const want = (key: string, value: number, low?: number | null, high?: number | null) => {
    seen.add(key);
    const r = byKey.get(key);
    if (!r) return void out.push(`${key}: default ${value} in the code is not listed`);
    if (r.value !== value) out.push(`${key}: the page says ${r.value}, the code ${value}`);
    if (low !== undefined && r.low !== low) out.push(`${key}: low preset on the page ${r.low}, in the code ${low}`);
    if (high !== undefined && r.high !== high) out.push(`${key}: high preset on the page ${r.high}, in the code ${high}`);
  };
  // Energy: every figure above 0 (0 means the kind has no such use), and the battery.
  for (const k of ENERGY_KINDS)
    for (const [f, v] of Object.entries(code.energy[k]))
      if (typeof v === 'number' && v > 0) {
        const lo = (code.energyPresets.low.kinds[k] as Record<string, number | undefined>)[f];
        const hi = (code.energyPresets.high.kinds[k] as Record<string, number | undefined>)[f];
        // Efficiency: the low-energy end has the high efficiency; the page lists the figure's low and high.
        if (f === 'chargeEfficiency') want(`energy.${k}.${f}`, v, hi, lo);
        else want(`energy.${k}.${f}`, v, lo, hi);
      }
  // Timing: TIMING_DEFAULTS, and each one where the code sets it.
  for (const d of code.timing) want(d.key, d.value, d.low, d.high);
  for (const [key, vals] of Object.entries(code.literals)) {
    if (!vals.length) out.push(`${key}: no default for ${LITERALS[key]![1]} found in ${LITERALS[key]![0]}`);
    const t = code.timing.find((d) => d.key === key);
    const listed = t?.value ?? byKey.get(key)?.value;
    for (const v of vals) if (v !== listed) out.push(`${key}: ${LITERALS[key]![0]} has a default of ${v}, the page and TIMING_DEFAULTS ${listed}`);
    if (!t) seen.add(key);
    if (!byKey.has(key)) out.push(`${key}: default in ${LITERALS[key]![0]} is not listed`);
  }
  // Delivery: the defaults, with the fast and slow presets (for a speed the fast end is the high one).
  for (const [k, v] of Object.entries(code.delivery)) {
    const fast = code.deliveryFast[k]!;
    const slow = code.deliverySlow[k]!;
    want(`delivery.${k}`, v, Math.min(fast, slow), Math.max(fast, slow));
  }
  for (const [k, v] of Object.entries(code.example)) want(k, v);
  for (const key of byKey.keys()) if (!seen.has(key)) out.push(`${key}: listed on the page but not a default in the code`);
  return out;
}

const page = read('docs/defaults.md');
const rows = parseDefaults(page);

describe('docs/defaults.md matches the code', () => {
  it('lists every default with the value, presets and status the code has', () => {
    expect(rows.length).toBeGreaterThan(60);
    expect(drift(rows, codeNow())).toEqual([]);
  });

  it('every row has a source, and every non-assumption row a published range', () => {
    for (const line of page.split('\n').filter((l: string) => /^\|\s*`[\w.]+`/.test(l))) {
      const cells = line.split('|').map((c: string) => c.trim());
      const [, key, , range, , , , status, source] = cells;
      expect(source, key).toBeTruthy();
      if (!/^assumption/.test(status!)) expect(range, `${key} needs a published range`).toMatch(/\d/);
    }
  });

  it('catches a changed default, a changed preset and a missing row', () => {
    const code = codeNow();
    // A default changed in the code.
    const energy = { ...code.energy, lift: { ...code.energy.lift, busy: 6500 } } as typeof code.energy;
    expect(drift(rows, { ...code, energy })).toEqual(['energy.lift.busy: the page says 6000, the code 6500']);
    const timing = code.timing.map((d) => (d.key === 'dock.maneuverTime' ? { ...d, value: 90 } : d));
    expect(drift(rows, { ...code, timing }).join('\n')).toMatch(/dock\.maneuverTime: the page says 60, the code 90/);
    // A literal in a source file that no longer matches (as if dock.ts said `maneuverTime ?? 90`).
    expect(drift(rows, { ...code, literals: { ...code.literals, 'dock.maneuverTime': [90, 60] } })).toEqual(['dock.maneuverTime: src/core/equipment/dock.ts has a default of 90, the page and TIMING_DEFAULTS 60']);
    expect(drift(rows, { ...code, delivery: { ...code.delivery, park: 100 } })).toEqual(['delivery.park: the page says 120, the code 100']);
    expect(drift(rows, { ...code, example: { ...code.example, 'example.fleet.speed': 2.5 } })).toEqual(['example.fleet.speed: the page says 2, the code 2.5']);
    // A preset changed.
    const presets = { ...code.energyPresets, high: { kinds: { ...code.energyPresets.high.kinds, sorter: { ...code.energyPresets.high.kinds.sorter, idle: 1 } } } } as typeof code.energyPresets;
    expect(drift(rows, { ...code, energyPresets: presets }).join('\n')).toMatch(/energy\.sorter\.idle: high preset/);
    // A row edited, dropped, or added.
    const edited = parseDefaults(page.replace(/^(\|\s*`crew\.speed`\s*\|\s*)1\.2/m, '$11.4'));
    expect(drift(edited, code).join('\n')).toMatch(/crew\.speed: the page says 1\.4, the code 1\.2/);
    expect(drift(rows.filter((r) => r.key !== 'energy.conveyor.idle'), code)).toEqual(['energy.conveyor.idle: default 4 in the code is not listed']);
    expect(drift([...rows, { ...rows[0]!, key: 'energy.conveyor.travel' }], code)).toEqual(['energy.conveyor.travel: listed on the page but not a default in the code']);
    expect(drift(rows.map((r) => (r.key === 'crew.speed' ? { ...r, status: 'fine' } : r)), code).join('\n')).toMatch(/crew\.speed: status "fine"/);
  });

  it('finds every literal it checks, and the docs, energy and operations pages link to it', () => {
    for (const [key, [file, name]] of Object.entries(LITERALS)) expect(literalsIn(read(file), name).length, `${key} in ${file}`).toBeGreaterThan(0);
    expect(read('docs/energy.md')).toContain('(defaults.md)');
    expect(read('docs/operations.md')).toContain('(defaults.md)');
    expect(read('scripts/build-docs.mjs')).toContain("'docs/defaults.md'");
  });
});

/** Totes on a conveyor to a station: every kind's figures left to the defaults. */
const line = {
  version: 1,
  name: 'line',
  seed: 1,
  dt: 0.25,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', rate: 300 },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [12, 0.8, 0] }] }, speed: 0.8, exits: ['pack'] },
    { type: 'station', id: 'pack', position: [13, 0.8, 0], processTime: 10, capacity: 2, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Out', count: 'out.consumed' }],
};

describe('energy presets', () => {
  it('low and high bracket the defaults, and change no KPI', () => {
    const r = energyRange(line, { duration: 1800, carbon: 250 });
    expect(r.low.report.kWh).toBeLessThan(r.default.report.kWh);
    expect(r.default.report.kWh).toBeLessThan(r.high.report.kWh);
    expect(r.low.report.co2!.kg).toBeLessThan(r.high.report.co2!.kg);
    expect(r.low.kpis).toEqual(r.default.kpis);
    expect(r.high.kpis).toEqual(r.default.kpis);
    // The same as running with the preset as the model.
    expect(energyOfScenario(line, { duration: 1800, carbon: 250, model: ENERGY_PRESETS.high }).report.kWh).toBe(r.high.report.kWh);
  });

  it('brackets a battery fleet too (charging at the high end uses more)', () => {
    const sc = json('examples/operations/forklift-dock.json');
    const ops = json('examples/operations/forklift-dock-operations.json');
    const r = energyRange(sc, { operations: ops, duration: 3600 });
    expect(r.low.report.kWh).toBeLessThan(r.default.report.kWh);
    expect(r.default.report.kWh).toBeLessThan(r.high.report.kWh);
    expect(r.high.kpis).toEqual(r.default.kpis);
  });

  it('keeps your own figures and moves only the defaults', () => {
    const m = energyModelAt('high', { kinds: { station: { busy: 600 } }, equipment: { belt: { idle: 1 } } });
    expect(m.kinds!.station).toEqual({ ...ENERGY_PRESETS.high.kinds.station, busy: 600 });
    expect(m.kinds!.conveyor).toEqual(ENERGY_PRESETS.high.kinds.conveyor);
    expect(m.equipment).toEqual({ belt: { idle: 1 } });
    const own = { kinds: Object.fromEntries(ENERGY_KINDS.map((k) => [k, { ...DEFAULT_ENERGY_FIGURES[k] }])) };
    const a = energyRange(line, { duration: 900, model: own });
    expect(a.low.report.kWh).toBe(a.default.report.kWh);
    expect(a.high.report.kWh).toBe(a.default.report.kWh);
  });

  it('checks its input', () => {
    expect(() => energyModelAt('middle' as 'low')).toThrow(/end must be "low" or "high", got "middle"/);
    expect(() => energyModelAt('low', { kinds: { lift: { busy: -1 } } })).toThrow(/\$\.kinds\.lift\.busy: must be a finite number, 0 or more/);
    expect(() => energyRange(line, { model: { kinds: { lfit: {} } } as never })).toThrow(/Invalid energyRange model[\s\S]*did you mean "lift"/);
    expect(() => energyRange(line, { sead: 1 } as never)).toThrow(/sead/);
    expect(() => energyRange(line, null as never)).toThrow(/options must be an object/);
  });

  it('presets are frozen and every end sits on its side of the default', () => {
    expect(Object.isFrozen(ENERGY_PRESETS.low.kinds)).toBe(true);
    for (const k of ENERGY_KINDS)
      for (const [f, v] of Object.entries(DEFAULT_ENERGY_FIGURES[k])) {
        const lo = (ENERGY_PRESETS.low.kinds[k] as Record<string, number>)[f]!;
        const hi = (ENERGY_PRESETS.high.kinds[k] as Record<string, number>)[f]!;
        if (f === 'chargeEfficiency') expect(lo, `${k}.${f}`).toBeGreaterThanOrEqual(v as number);
        else expect(lo, `${k}.${f}`).toBeLessThanOrEqual(v as number);
        if (f === 'chargeEfficiency') expect(hi, `${k}.${f}`).toBeLessThanOrEqual(v as number);
        else expect(hi, `${k}.${f}`).toBeGreaterThanOrEqual(v as number);
      }
  });
});

/** One inbound door, its defaults left out, onto a conveyor; a crew and a fleet that don't need setting. */
const dockSite = {
  version: 1,
  name: 'one door',
  seed: 3,
  dt: 0.25,
  duration: 7200,
  nodes: [
    { type: 'dock', id: 'door', position: [0, 0, 0], mode: 'inbound', interval: 1200, capacity: 20, output: 'belt' },
    { type: 'track', id: 'belt', path: { start: [1.5, 0.4, 0], segments: [{ straight: 6 }] }, speed: 1.5, exits: ['out'] },
    { type: 'sink', id: 'out' },
  ],
  kpis: [
    { name: 'Unloaded', count: 'out.consumed' },
    { name: 'Trucks', count: 'door.trucks' },
    { name: 'Dwell (s)', mean: 'door.dwell' },
  ],
};

const kpisOf = (sc: unknown, ops?: unknown): Record<string, number> => {
  const sim = new Simulation({ seed: 3, dt: 0.25 });
  const b = buildOperations(sim, sc, ops ?? { operations: 1 });
  sim.run((sc as { duration: number }).duration);
  return Object.fromEntries(b.kpis.map((k) => [k.name, k.value(sim)]));
};

describe('timing presets', () => {
  it('fast and slow bracket the defaults on a door', () => {
    const base = kpisOf(dockSite);
    const fast = timingPreset(dockSite, undefined, 'fast');
    const slow = timingPreset(dockSite, undefined, 'slow');
    const f = kpisOf(fast.scenario);
    const s = kpisOf(slow.scenario);
    // Each truck is at the door while it is unloaded; the fast end of the unload time is the default (it lies below every published range).
    expect(f['Dwell (s)']).toBeLessThanOrEqual(base['Dwell (s)']!);
    expect(base['Dwell (s)']).toBeLessThan(s['Dwell (s)']!);
    expect(f.Unloaded).toBe(base.Unloaded);
  });

  it('brackets the person-to-goods example (its order cycle time)', () => {
    const sc = json('examples/operations/person-to-goods.json');
    const ops = json('examples/operations/person-to-goods-operations.json');
    const cycle = (a: unknown, b: unknown) => kpisOf(a, b)['Order cycle time (s)']!;
    const base = cycle(sc, ops);
    const f = timingPreset(sc, ops, 'fast');
    const s = timingPreset(sc, ops, 'slow');
    expect(cycle(f.scenario, f.operations)).toBeLessThan(base);
    expect(cycle(s.scenario, s.operations)).toBeGreaterThan(base);
  });

  it('fills only what is left out, and changes neither input', () => {
    const sc = { ...dockSite, nodes: [{ ...dockSite.nodes[0], handlingTime: 45 }, ...dockSite.nodes.slice(1), { type: 'crew', id: 'c', home: [0, 0, 0] }] };
    const ops = { operations: 1, pickAreas: [{ id: 'p', pickTime: 9 }], fleets: { f: { drivers: { crew: 'c' } } }, docks: { door: { staging: { capacity: 4 } } } };
    const before = JSON.stringify([sc, ops]);
    const s = timingPreset(sc, ops, 'slow');
    expect(JSON.stringify([sc, ops])).toBe(before);
    const door = s.scenario.nodes[0] as Record<string, unknown>;
    expect(door.handlingTime).toBe(45);
    expect(door.maneuverTime).toBe(timingAt(TIMING_DEFAULTS.find((d) => d.key === 'dock.maneuverTime')!, 'slow'));
    expect((s.scenario.nodes[3] as Record<string, unknown>).speed).toBe(0.8); // crew, slow end
    expect(s.operations.pickAreas[0]).toEqual({ id: 'p', pickTime: 9, setupTime: 180, dropTime: 40 });
    expect(s.operations.fleets.f.drivers).toEqual({ crew: 'c', boardTime: 20 });
    expect((s.operations.docks.door.staging as Record<string, unknown>).loadTime).toBe(17);
    expect((s.scenario.nodes[1] as Record<string, unknown>).speed).toBe(1.5); // a conveyor is equipment, not in the presets
  });

  it('every end sits on its side of the default; a speed is fast at its high end', () => {
    for (const d of TIMING_DEFAULTS) {
      expect(d.low, d.key).toBeLessThanOrEqual(d.value);
      expect(d.high, d.key).toBeGreaterThanOrEqual(d.value);
      expect(timingAt(d, 'fast')).toBe(d.unit === 'm/s' ? d.high : d.low);
      expect(timingAt(d, 'slow')).toBe(d.unit === 'm/s' ? d.low : d.high);
    }
  });

  it('checks its input', () => {
    expect(() => timingPreset(dockSite, undefined, 'quick' as 'fast')).toThrow(/end must be "fast" or "slow", got "quick"/);
    expect(() => timingPreset({}, undefined, 'fast')).toThrow(/scenario must be a scenario object with a nodes list/);
    expect(() => timingPreset(dockSite, [] as never, 'fast')).toThrow(/operations must be an operations file object/);
  });
});

describe('delivery presets', () => {
  it('fast and slow bracket the default stop times', () => {
    const plan = makePlan();
    const total = (timing: object) => simulateDelivery(plan, { access: true, timing }).stops.reduce((s: number, x: { time?: number }) => s + (x.time ?? 0), 0);
    const base = total(DEFAULT_DELIVERY_TIMING);
    expect(total(DELIVERY_TIMING_PRESETS.fast)).toBeLessThan(base);
    expect(base).toBeLessThan(total(DELIVERY_TIMING_PRESETS.slow));
    expect(Object.isFrozen(DELIVERY_TIMING_PRESETS.slow.trips)).toBe(true);
  });
});
