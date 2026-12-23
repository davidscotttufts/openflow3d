// The in-rack in-buffer is first in, first out: the shuttle takes the oldest tote, so it waits nearest the shuttle and a
// tote arriving from the lift stops behind it. Failed before the fix: index 0 (the oldest) was drawn at the lift end,
// so every newer tote was placed beyond it, passing through it.
import { describe, expect, it } from 'vitest';
import { type Load, Path, Simulation, Sink, StorageAisle, pose, vec3 } from '../src/core/index.js';

describe('StorageAisle in-buffer order', () => {
  it('the oldest tote in a level in-buffer is nearest the shuttle hand-over, the newest nearest the lift', () => {
    const sim = new Simulation({ seed: 11 });
    const sink = new Sink(sim, { id: 'out' });
    const outTrack = sim.track({ id: 'outfeed', path: Path.line(vec3(-1, 0.8, 0.4), vec3(-4, 0.8, 0.4)) }).connect(sink);
    // one level, a slow shuttle: totes queue in its in-buffer
    const aisle = new StorageAisle(sim, { id: 'aisle', position: vec3(), levels: 1, bays: 30, output: outTrack, shuttle: { speed: 0.3, accel: 0.5, handlingTime: 6 } });
    const inTrack = sim.track({ id: 'infeed', path: Path.line(vec3(-4, 0.8, -0.4), vec3(-1, 0.8, -0.4)) }).connect(aisle);
    for (let i = 0; i < 8; i++) sim.schedule(i, () => inTrack.canAccept({ length: 0.6 }) && inTrack.accept(sim.createLoad()));
    const p = pose(), seen = { pairs: 0, wrong: 0 }, first = new Map<Load, number>();
    for (let t = 0; t < 120; t += 0.25) {
      sim.advanceTo(t);
      const inBuf = [...sim.loads].filter((l) => aisle.locate(l)?.at === 'inBuffer');
      for (const l of inBuf) if (!first.has(l)) first.set(l, t);
      // along the aisle: distance from the lift end; older (arrived earlier) must be further on
      const along = (l: Load) => { aisle.poseOf(l, p); return Math.hypot(p.x, p.z); };
      const byAge = [...inBuf].sort((a, b) => first.get(a)! - first.get(b)! || a.id - b.id);
      for (let i = 1; i < byAge.length; i++) { seen.pairs++; if (along(byAge[i - 1]!) <= along(byAge[i]!)) seen.wrong++; }
    }
    expect(seen.pairs).toBeGreaterThan(0);
    expect(seen.wrong).toBe(0);
  });
});
