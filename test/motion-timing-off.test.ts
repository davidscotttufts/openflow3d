// The motion timing options (right-angle transfers, swept merge clearance, timed hand-overs, lift boarding,
// station entry) are off by default and change nothing when off: every example scenario gives the same KPIs,
// the same load events and the same run fingerprint as before they existed (recorded from v1.2.0 in
// test/fixtures/motion-timing-off.json; WRITE_MOTION_BASELINE=1 writes it again).
import { describe, expect, it } from 'vitest';
import { Load } from '../src/core/load.js';
import { runFingerprint, sha256Hex } from '../src/scenario/index.js';
import { runScenarioYielding } from './helpers/yielding.js';
import { registerEquipmentExtra } from '../src/equipment-extra/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync, writeFileSync } = await mod('node:fs');
const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const FIXTURE = 'test/fixtures/motion-timing-off.json';

registerEquipmentExtra();

/** Example scenarios, run for 1800 s each (long enough for every queue, merge and station to be in use). */
const FILES = [
  'examples/scenarios/goods-to-person.json',
  'examples/scenarios/goods-to-person-5-stations.json',
  'examples/scenarios/goods-to-person-failures.json',
  'examples/scenarios/distribution-centre.json',
  'examples/scenarios/distribution-centre-failures.json',
  'examples/scenarios/fulfilment-centre.json',
  'examples/live/parcel-hub.json',
  'examples/live/parcel-hub-palletizer.json',
  'examples/operations/person-to-goods.json',
  'examples/cinema/distribution-centre.json',
  'examples/equipment-extra/stacker-crane.json',
  'examples/equipment-extra/cube-grid.json',
  'examples/equipment-extra/tugger-milk-run.json',
];

/** KPIs, a digest of every load event (load, time, place, event) and the run fingerprint. */
async function outcome(file: string) {
  const events: string[] = [];
  const log = Load.prototype.log;
  Load.prototype.log = function (this: Load, t: number, at: string, event: string) {
    // Times to the microsecond: full doubles can differ in the last bit between machines (the
    // fixture was written on one, CI runs on another); a real change in timing is far larger.
    events.push(`${this.id}|${t.toFixed(6)}|${at}|${event}`);
    return log.call(this, t, at, event);
  };
  try {
    const { sim, built } = await runScenarioYielding(read(file), { duration: 1800 });
    const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
    return { kpis, events: events.length, eventsDigest: sha256Hex(events.join('\n')), fingerprint: runFingerprint(sim, kpis) };
  } finally {
    Load.prototype.log = log;
  }
}

describe('motion timing options, when off', () => {
  const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
  if (env.WRITE_MOTION_BASELINE) {
    it('writes the baseline', async () => {
      const out: Record<string, unknown> = {};
      for (const f of FILES) out[f] = await outcome(f);
      writeFileSync(new URL(`../${FIXTURE}`, import.meta.url), `${JSON.stringify(out, null, 2)}\n`);
    }, 1_200_000);
    return;
  }
  const want = read(FIXTURE) as Record<string, Awaited<ReturnType<typeof outcome>>>;
  for (const f of FILES)
    it(`${f}: the same KPIs, load events and run fingerprint as v1.2.0`, async () => {
      const got = await outcome(f);
      expect(got.kpis).toEqual(want[f]!.kpis);
      expect(got.events).toBe(want[f]!.events);
      expect(got.eventsDigest).toBe(want[f]!.eventsDigest);
      expect(got.fingerprint).toBe(want[f]!.fingerprint);
    }, 300_000);
});
