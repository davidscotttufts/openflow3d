// The energy_report MCP tool: its figures, an energy file given or by path,
// carbon by hour, provenance, operations, and argument checks. Needs `npm run build`.
import { afterEach, describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { breathe } from './helpers/yielding.js';
type Loose = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const mod = (m: string): Promise<Loose> => import(/* @vite-ignore */ m);
const built = distFresh();
const { handlers: h, checkArguments } = built ? await mod(new URL('../bin/mcp-tools.mjs', import.meta.url).pathname) : { handlers: {} as Loose, checkArguments: null as Loose };
afterEach(breathe);

const path = 'examples/scenarios/goods-to-person.json';

describe.skipIf(!built)('energy_report', () => {
  it('reports kWh, kinds, the curve, the defaults used and the KPIs, with provenance', async () => {
    const r = await h.energy_report({ path, duration: 600, carbon: 300, top: 3 });
    expect(r).toMatchObject({ scenario: 'Goods-to-person, 3 stations', seed: 7, simulated: 600, interval: 900, equipmentCount: 27, defaults: ['conveyor', 'shuttle', 'lift', 'station'] });
    expect(r.kWh).toBeGreaterThan(0);
    expect(r.equipment).toHaveLength(3);
    expect(r.equipment[0].kWh).toBeGreaterThanOrEqual(r.equipment[1].kWh);
    expect(r.co2.kg).toBeCloseTo(r.kWh * 0.3, 2);
    expect(r.note).toMatch(/assumptions, not measurements/);
    expect(r.kpis['Orders completed']).toBeGreaterThan(0);
    expect(r.provenance).toMatchObject({ tool: 'energy_report', scenarioHash: expect.stringMatching(/^[0-9a-f]{8}$/) });
    expect(r.provenance.energyHash).toBeUndefined();
    // Deterministic.
    const { provenance: _a, ...a } = r;
    const { provenance: _b, ...b } = await h.energy_report({ path, duration: 600, carbon: 300, top: 3 });
    expect(b).toEqual(a);
  });

  it('takes an energy file as an object or a path, and carbon by hour over it', async () => {
    const energy = { kinds: { lift: { busy: 0, idle: 0, standby: 0, perLoad: 0 } }, carbon: 999, interval: 300 };
    const r = await h.energy_report({ path, duration: 600, energy, carbon: Array.from({ length: 24 }, () => 100) });
    expect(r.byKind.lift).toBe(0);
    expect(r.curve).toHaveLength(2);
    expect(r.co2.gPerKWh).toBeCloseTo(100, 6);
    expect(r.defaults).not.toContain('lift');
    expect(r.provenance.energyHash).toMatch(/^[0-9a-f]{8}$/);
    await expect(h.energy_report({ path, energyPath: 'package.json' })).rejects.toThrow(/energyPath "package\.json": \$: is not part of|\$\.\w+: is not part of an energy file/);
    await expect(h.energy_report({ path, energy: { kinds: { lfit: {} } } })).rejects.toThrow(/energy: \$\.kinds\.lfit: is not a kind of equipment \(did you mean "lift"\?\)/);
    await expect(h.energy_report({ path, duration: 10, energy: { equipment: { aisel: { idle: 1 } } } })).rejects.toThrow(/energy: \$\.equipment\["aisel"\]: names no equipment in this simulation \(did you mean "aisle"\?\)/);
    await expect(h.energy_report({ path, carbon: [1, 2] })).rejects.toThrow(/\$\.carbon: must have 24 figures/);
  });

  it('runs with an operations file', async () => {
    const r = await h.energy_report({ path: 'examples/operations/forklift-crew.json', operationsPath: 'examples/operations/forklift-crew-operations.json', duration: 1800 });
    expect(r.byKind.vehicle).toBeGreaterThanOrEqual(0);
    expect(r.equipment.some((e: Loose) => e.fromBatteryKWh !== undefined)).toBe(true);
    expect(r.provenance.operationsHash).toMatch(/^[0-9a-f]{8}$/);
    expect(r.warnings).toBeUndefined();
    const long = await h.energy_report({ path: 'examples/operations/forklift-crew.json', operationsPath: 'examples/operations/forklift-crew-operations.json', duration: 14400 });
    expect(long.warnings).toEqual([expect.stringMatching(/^fleet "forklifts": .* set batteryKWh, or battery\.runtime, or the vehicle watts/)]);
    expect(long.equipment.find((e: Loose) => e.id === 'forklifts/vehicle/0').batteryDrainKWh).toBeGreaterThan(0);
  });

  it('runs on the seed and streams it is given, says which, and refuses a run shorter than half a step', async () => {
    const r = await h.energy_report({ path, duration: 300, seed: 2, streams: 'shared', top: 1 });
    expect(r).toMatchObject({ seed: 2, simulated: 300, streams: 'shared' });
    expect(r.provenance).toMatchObject({ seed: 2, duration: 300, streams: 'shared' });
    const own = await h.energy_report({ path, duration: 300, top: 1 });
    expect(own).toMatchObject({ seed: 7, streams: 'separate' });
    expect(own.provenance).toMatchObject({ seed: 7, streams: 'separate' });
    // Seed 2 is another run than the scenario's own seed 7.
    expect(r.kWh).not.toBe((await h.energy_report({ path, duration: 300, seed: 7, streams: 'shared', top: 1 })).kWh);
    await expect(h.energy_report({ path, duration: 0.001 })).rejects.toThrow(/duration: 0\.001 s is less than half a step \(dt 0\.\d+ s\): nothing would run/);
  });

  it('checks its arguments like the other tools', () => {
    expect(() => checkArguments('energy_report', { path, duration: -1 })).toThrow(/duration: must be/);
    expect(() => checkArguments('energy_report', { path, energy: {}, energyPath: 'e.json' })).toThrow(/Give `energy` or `energyPath`, not both/);
    expect(() => checkArguments('energy_report', { path, top: -1 })).toThrow(/top: must be 0 or more/);
    expect(() => checkArguments('energy_report', { path, energy: 3 })).toThrow(/energy: expected an object, got integer/);
    expect(() => checkArguments('energy_report', { path, carbn: 3 })).toThrow(/carbn: unknown argument/);
    expect(() => checkArguments('energy_report', {})).toThrow(/Give `scenario` \(an object\) or `path`/);
  });
});
