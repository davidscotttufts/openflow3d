// <track>.divertBlocked: loads held at a divert because the exit their route chose was full, each counted once,
// and named by the "keeping up" sanity check as a likely cause.
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { FlowMonitor, sanityChecks } from '../src/ai/index.js';
import { buildScenario } from '../src/scenario/index.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const SPUR = JSON.parse(readFileSync(new URL('../docs/cookbook/spur-station.json', import.meta.url), 'utf8'));

const run = (processTime: unknown, duration = 3600) => {
  const s = structuredClone(SPUR);
  s.nodes.find((n: { id: string }) => n.id === 'pack').processTime = processTime;
  const sim = new Simulation({ seed: 3 });
  const monitor = new FlowMonitor(sim);
  const built = buildScenario(sim, s);
  sim.run(duration);
  const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
  return { sim, checks: sanityChecks(sim, monitor, kpis) };
};

describe('divertBlocked', () => {
  it('counts each load held at the divert once, and only when its exit is full', async () => {
    const slow = run({ uniform: [40, 50] });
    const held = slow.sim.metrics.count('main1.divertBlocked');
    expect(held).toBeGreaterThan(0);
    // Once per load: never more than the loads that arrived (180 an hour).
    expect(held).toBeLessThanOrEqual(180);
    await breathe(); // each run is a simulated hour: let the worker answer between them
    const fast = run(5);
    expect(fast.sim.metrics.count('main1.divertBlocked')).toBe(0);
    expect(Object.keys(fast.sim.metrics.snapshot())).not.toContain('main1.divertBlocked');
  });

  it('is named as the likely cause when arrivals are turned away', async () => {
    await breathe();
    const { checks } = run({ uniform: [40, 50] }, 7200);
    const k = checks.find((c) => c.name === 'arrivals turned away')!;
    expect(k.status).toBe('warn');
    expect(k.detail).toMatch(/Loads waited at diverts because the exit their route chose was full: \d+ at "main1"/);
    expect(k.values!['main1.divertBlocked']).toBeGreaterThan(0);
  });
});
