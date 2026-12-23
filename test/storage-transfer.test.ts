import { describe, expect, it } from 'vitest';
import { type Load, Path, Simulation, Sink, StorageAisle, pose, vec3 } from '../src/core/index.js';

// A shuttle pulls a tote in or pushes it out square to the aisle: while a tote is handled it never moves along and
// across the aisle at once (a diagonal through the shuttle's front), and it never jumps.
describe('StorageAisle transfers', () => {
  it('moves totes on and off the shuttle in straight legs, without jumps', () => {
    const sim = new Simulation({ seed: 3 });
    const sink = new Sink(sim, { id: 'out' });
    const outTrack = sim.track({ id: 'outfeed', path: Path.line(vec3(-1, 0.8, 0.4), vec3(-4, 0.8, 0.4)) }).connect(sink);
    const aisle = new StorageAisle(sim, { id: 'aisle', position: vec3(), levels: 2, bays: 8, depth: 2, output: outTrack });
    const inTrack = sim.track({ id: 'infeed', path: Path.line(vec3(-4, 0.8, -0.4), vec3(-1, 0.8, -0.4)) }).connect(aisle);
    for (let i = 0; i < 6; i++) sim.schedule(i * 3, () => inTrack.canAccept({ length: 0.6 }) && inTrack.accept(sim.createLoad()));
    sim.schedule(60, () => { for (const l of sim.loads) if (aisle.locate(l)?.at === 'slot') aisle.retrieve(l); });
    const last = new Map<Load, [number, number, number]>(), was = new Map<Load, string>();
    let diagonal = 0, jumps = 0, moves = 0;
    const p = pose();
    for (let t = 0; t < 140; t += 0.05) {
      sim.advanceTo(t);
      for (const l of sim.loads) {
        if (l.holder !== aisle) { last.delete(l); continue; }
        const at = aisle.locate(l)?.at;
        aisle.poseOf(l, p);
        const q: [number, number, number] = [p.x, p.y, p.z], o = last.get(l);
        last.set(l, q); const w = was.get(l) ?? ''; was.set(l, String(at));
        // the shuttle's own moves: onto it, along the aisle on it, and off it (the front lift and buffer conveyors are separate)
        if (!o || !(at === 'shuttle' || w === 'shuttle' || (at === 'slot' && w === 'slot'))) continue;
        const dx = Math.abs(q[0] - o[0]), dz = Math.abs(q[2] - o[2]);
        if (dx > 1e-4 || dz > 1e-4) moves++;
        if (dx > 1e-3 && dz > 1e-3) diagonal++;
        if (Math.hypot(dx, dz) > 0.3) jumps++;
      }
    }
    expect({ diagonal, jumps }).toEqual({ diagonal: 0, jumps: 0 });
    expect(moves).toBeGreaterThan(30);
  });
});
