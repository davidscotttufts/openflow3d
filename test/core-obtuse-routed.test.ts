// Core engine: a routed conveyor (custom router) turning back sharply onto its exit. With a router the exit isn't
// known ahead, and the load behind the front one wasn't held back from the turn: it closed up, leant over the exit
// where the front load lands, and the hand-over waited for it for ever. The 150° case failed before its fix.
import { describe, expect, it } from 'vitest';
import { Path, Simulation, Sink, Source, loadOverlaps, vec3 } from '../src/core/index.js';
import type { FlowNode } from '../src/core/index.js';
import { pacer } from './helpers/yielding.js';

const run = async (deg: number, routed: boolean) => {
  const sim = new Simulation({ seed: 3 });
  sim.on('warning', () => {});
  const k = new Sink(sim, { id: 'k' });
  let got = 0;
  const take = k.accept.bind(k);
  k.accept = (l) => {
    got++;
    take(l);
  };
  const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0, 0), vec3(8, 0, 0)) }).connect(k);
  const a = (deg * Math.PI) / 180;
  // Hold every load for the first 30 s (as a busy merge or station would), so the queue closes right up behind the turn.
  const router = routed ? (_l: unknown, t: { exits: FlowNode[] }) => (sim.time < 30 ? null : (t.exits[0] ?? null)) : undefined;
  const f = sim.track({ id: 'f', path: Path.line(vec3(-Math.cos(a) * 8, 0, -Math.sin(a) * 8), vec3(0, 0, 0)), ...(router ? { router } : {}) }).connect(out);
  new Source(sim, { id: 's', output: f, interval: 1.5, make: () => ({ length: 0.6, width: 0.4 }) });
  let overlaps = 0, at90 = 0;
  const pace = pacer();
  for (let t = 0; t < 150; t += 0.2) {
    sim.advanceTo(t);
    if (loadOverlaps(sim).length) overlaps++;
    if (Math.abs(t - 90) < 0.1) at90 = got;
    await pace();
  }
  return { got, overlaps, lastMinute: got - at90 };
};

describe('a routed conveyor turning back onto its exit', () => {
  for (const deg of [120, 150])
    it(`${deg}°: after a hold, the queue behind the turn drains as fast as without a router, and never locks`, async () => {
      const routed = await run(deg, true);
      const plain = await run(deg, false);
      expect(routed.overlaps).toBe(0);
      // the hold costs 30 s of the 150, so a little under the plain conveyor's count, never a lock
      expect(routed.got).toBeGreaterThan(plain.got * 0.6);
      expect(routed.lastMinute).toBeGreaterThan(plain.lastMinute * 0.8);
    }, 60_000);
});
