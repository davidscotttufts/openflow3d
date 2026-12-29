import { describe, expect, it } from 'vitest';
import { type Load, Path, Simulation, Sink, StorageAisle, vec3 } from '../src/core/index.js';
import { validateScenario } from '../src/scenario/index.js';
import { scenarioJsonSchema } from '../src/scenario/schema.js';

// feedBeside: the feeds and the aisle's lifts in the rack line, in line with the level buffers (bufferBeside).
const Z = 1.0;
const build = (extra: Record<string, unknown> = {}, z = Z) => {
  const sim = new Simulation({ seed: 7 });
  let shipped = 0;
  const sink = new Sink(sim, { id: 'out', onConsume: () => { shipped++; } });
  const outTrack = sim.track({ id: 'outfeed', path: Path.line(vec3(-1, 0.8, z), vec3(-4, 0.8, z)) }).connect(sink);
  const aisle = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 3, bays: 8, depth: 2, bayPitch: 0.45, slotDepth: 0.65, lifts: 2, output: outTrack, ...extra });
  const inTrack = sim.track({ id: 'infeed', path: Path.line(vec3(-4, 0.8, -z), vec3(-1, 0.8, -z)) }).connect(aisle);
  return { sim, aisle, inTrack, shipped: () => shipped };
};
const size = { kind: 'tote', length: 0.6, width: 0.4, height: 0.25 } as const;

describe('StorageAisle feedBeside', () => {
  it('is off by default: the feeds stay 0.4 m from the centre', () => {
    const { sim, aisle, inTrack } = build({ bufferBeside: Z }, 0.4);
    expect(aisle.feedBeside).toBe(false);
    const l = sim.createLoad({ ...size }); inTrack.accept(l);
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    for (let t = 0.1; t < 20 && aisle.locate(l)?.at !== 'infeed'; t += 0.1) sim.advanceTo(t);
    if (aisle.locate(l)?.at === 'infeed') { aisle.poseOf(l, p as never); expect(Math.abs(p.z)).toBeCloseTo(0.4, 6); }
  });

  it('puts the feeds and lifts in the rack line: a load goes from feed to buffer and back without crossing the front', () => {
    const { sim, aisle, inTrack, shipped } = build({ bufferBeside: Z, feedBeside: true });
    expect(aisle.feedBeside).toBe(true);
    const stored = aisle.fill(16, () => ({ ...size }));
    stored.slice(0, 8).forEach((l, i) => sim.schedule(i * 3, () => aisle.retrieve(l)));
    for (let i = 0; i < 8; i++) sim.schedule(i * 3, () => { const l = sim.createLoad({ ...size }); if (inTrack.canAccept(l)) inTrack.accept(l); });
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 }, seen = new Set<string>();
    let off = 0;
    for (let t = 0.05; t < 240; t += 0.05) {
      sim.advanceTo(t);
      for (const l of [...sim.loads] as Load[]) {
        if (l.holder !== aisle) continue;
        const at = aisle.locate(l)?.at ?? '-';
        if (!/^(infeed|outfeed|lift|inBuffer|outBuffer)$/.test(at)) continue;
        aisle.poseOf(l, p as never); seen.add(at);
        if (/Buffer$/.test(at) && Math.abs(p.x - aisle.handoverX) < 0.05) continue; // crossing to or from the shuttle at its stop
        const d = Math.abs(Math.abs(p.z) - Z); if (d > off) { off = d; (globalThis as { worstAt?: string }).worstAt = `${at} ${p.x.toFixed(2)} ${p.z.toFixed(2)}`; } // in the rack line, the whole way between feed and buffer
      }
    }
    expect(off).toBeLessThan(1e-6);
    for (const k of ['infeed', 'lift', 'inBuffer', 'outBuffer']) expect(seen.has(k)).toBe(true);
    expect(shipped()).toBe(8);
  });

  it('needs bufferBeside in code too, as in a scenario (false is fine without it)', () => {
    expect(() => build({ feedBeside: true }, 0.4)).toThrow('feedBeside must be true (with bufferBeside) or false');
    expect(build({ feedBeside: false }, 0.4).aisle.feedBeside).toBe(false);
  });

  it('is a scenario field: checked like the others', () => {
    expect(JSON.stringify(scenarioJsonSchema)).toContain('"feedBeside":{"type":"boolean"}');
    const scen = (aisle: Record<string, unknown>) => ({ version: 1, nodes: [{ type: 'aisle', id: 'a', position: [0, 0, 0], levels: 3, bays: 8, depth: 2, ...aisle }] });
    const at = (a: Record<string, unknown>) => validateScenario(scen(a) as never).filter((i) => /feedBeside/.test(i.path));
    expect(at({ bufferBeside: 1, feedBeside: true })).toEqual([]);
    expect(at({ bufferBeside: 1, feedBeside: 'yes' }).map((i) => i.message).join()).toMatch(/true \(with bufferBeside\) or false/);
    expect(at({ feedBeside: true }).map((i) => i.message).join()).toMatch(/with bufferBeside/);
  });
});
