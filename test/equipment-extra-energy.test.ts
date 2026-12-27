// The energy model's extra kinds for openflow3d/equipment-extra: a stacker crane,
// each cube-grid robot and each tugger train are metered with their own cited
// default figures (EXTRA_ENERGY_FIGURES), with low and high presets, and
// reported under "other" with `extraKind`; a scenario without them reports as before.
import { describe, expect, it } from 'vitest';
import '../src/equipment-extra/index.js';
import { DEFAULT_ENERGY_FIGURES, ENERGY_KINDS, EXTRA_ENERGY_FIGURES, EXTRA_ENERGY_KINDS, EXTRA_ENERGY_PRESETS, energyModelAt, energyOfScenario, energyOptionsFromFile, energyRange, validateEnergyModel } from '../src/energy/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const example = (f: string) => JSON.parse(readFileSync(new URL(`../examples/equipment-extra/${f}`, import.meta.url), 'utf8'));
const sumOf = (run: ReturnType<typeof energyOfScenario>, k: string) => run.report.equipment.filter((e) => e.extraKind === k).reduce((s, e) => s + e.kWh, 0);

describe('energy of the equipment-extra nodes', () => {
  it.each([
    ['stacker-crane.json', 'stacker', ['asrs/crane/0']],
    ['cube-grid.json', 'cubegrid', ['grid/robot/0', 'grid/robot/5']],
    ['tugger-milk-run.json', 'tugger', ['milkrun/train/0']],
  ] as const)('%s: its parts are metered as "%s", at that kind\'s watts, not the "other" ones', (file, kind, ids) => {
    const run = energyOfScenario(example(file), { duration: 3600 });
    const mine = run.report.equipment.filter((e) => e.extraKind === kind);
    expect(mine.map((e) => e.id)).toEqual(expect.arrayContaining([...ids]));
    // Every busy-time part of the node has the kind; the report counts them under "other".
    expect(run.report.equipment.filter((e) => e.kind === 'other' && !e.extraKind)).toEqual([]);
    const f = EXTRA_ENERGY_FIGURES[kind];
    expect(f).not.toEqual(DEFAULT_ENERGY_FIGURES.other);
    for (const e of mine) {
      expect(e.kind).toBe('other');
      // Watts × seconds in each state, as for any kind (no per-load joules: the busy watts hold it all).
      const J = f.busy * e.seconds.busy + f.idle * e.seconds.idle + f.standby * e.seconds.standby;
      expect(e.kWh).toBeCloseTo(J / 3.6e6, 6);
      expect(e.seconds.busy).toBeGreaterThan(0);
    }
    // The band: the low preset uses less, the high more, with the same KPIs.
    const r = energyRange(example(file), { duration: 3600 });
    expect(sumOf(r.low, kind)).toBeLessThan(sumOf(r.default, kind));
    expect(sumOf(r.high, kind)).toBeGreaterThan(sumOf(r.default, kind));
    expect(r.low.kpis).toEqual(r.default.kpis);
    // Four one-hour runs in one library call each: the cube grid takes about 5 s on a loaded machine.
  }, 30_000);

  it('the presets bracket the defaults; the core kinds are as they were', () => {
    expect(ENERGY_KINDS).not.toContain('stacker');
    expect(EXTRA_ENERGY_KINDS).toEqual(['stacker', 'cubegrid', 'tugger']);
    for (const k of EXTRA_ENERGY_KINDS)
      for (const f of ['busy', 'idle', 'standby'] as const) {
        expect(EXTRA_ENERGY_PRESETS.low.extraKinds[k][f]).toBeLessThanOrEqual(EXTRA_ENERGY_FIGURES[k][f]);
        expect(EXTRA_ENERGY_PRESETS.high.extraKinds[k][f]).toBeGreaterThanOrEqual(EXTRA_ENERGY_FIGURES[k][f]);
      }
    expect(energyModelAt('low', { extraKinds: { tugger: { busy: 1 } } }).extraKinds).toMatchObject({ tugger: { busy: 1, idle: 100 }, stacker: { busy: 2200 } });
  });

  it('own figures: by extra kind (in code or an energy file) and by equipment; kinds.other does not reach them; typos are named', () => {
    const run = energyOfScenario(example('stacker-crane.json'), { duration: 1800, model: { extraKinds: { stacker: { busy: 0, idle: 0, standby: 0 } }, kinds: { other: { busy: 1e6 } } } });
    expect(sumOf(run, 'stacker')).toBe(0);
    const file = energyOptionsFromFile({ extraKinds: { stacker: { busy: 0, idle: 0, standby: 0 } } });
    expect(sumOf(energyOfScenario(example('stacker-crane.json'), { duration: 1800, ...file }), 'stacker')).toBe(0);
    expect(validateEnergyModel({ extraKinds: { stakcer: {} } })[0]).toEqual({ path: '$.extraKinds.stakcer', message: expect.stringMatching(/is not an extra kind \(did you mean "stacker"\?\)/) });
    expect(validateEnergyModel({ extraKinds: { tugger: { batteryKWh: 2 } } })[0]!.message).toMatch(/is for vehicles with a battery/);
  });
});
