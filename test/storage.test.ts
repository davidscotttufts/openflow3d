import { describe, expect, it } from 'vitest';
import { type Load, Path, Simulation, Sink, StorageAisle, vec3 } from '../src/core/index.js';

function build(opts: Partial<ConstructorParameters<typeof StorageAisle>[1]> = {}) {
  const sim = new Simulation({ seed: 11 });
  const sink = new Sink(sim, { id: 'out' });
  const outTrack = sim.track({ id: 'outfeed', path: Path.line(vec3(-1, 0.8, 0.4), vec3(-4, 0.8, 0.4)) }).connect(sink);
  const aisle = new StorageAisle(sim, {
    id: 'aisle',
    position: vec3(),
    levels: 4,
    bays: 10,
    output: outTrack,
    ...opts,
  });
  const inTrack = sim.track({ id: 'infeed', path: Path.line(vec3(-4, 0.8, -0.4), vec3(-1, 0.8, -0.4)) }).connect(aisle);
  return { sim, aisle, inTrack, sink };
}

describe('StorageAisle', () => {
  it('slot addressing round-trips', () => {
    const { aisle } = build({ depth: 2 });
    for (let i = 0; i < aisle.slotCount; i++) {
      expect(aisle.slotIndex(aisle.slotAddress(i))).toBe(i);
    }
    expect(aisle.slotCount).toBe(4 * 2 * 10 * 2);
  });

  it('stores incoming loads into slots', () => {
    const { sim, aisle, inTrack } = build();
    for (let i = 0; i < 6; i++) sim.schedule(i * 2, () => inTrack.canAccept({ length: 0.6 }) && inTrack.accept(sim.createLoad()));
    sim.run(300);
    expect(aisle.stored).toBe(6);
    expect(sim.metrics.count('aisle.stored')).toBe(6);
    for (const l of sim.loads) {
      expect(aisle.locate(l)?.at).toBe('slot');
      expect(l.history.some((h) => h.event === 'stored')).toBe(true);
    }
  });

  it('retrieves requested loads to the output', () => {
    const { sim, aisle } = build();
    const loads = aisle.fill(20);
    expect(aisle.stored).toBe(20);
    for (const l of loads.slice(0, 8)) expect(aisle.retrieve(l)).toBe(true);
    expect(aisle.retrieve(loads[0]!)).toBe(false); // already requested
    sim.run(600);
    expect(sim.metrics.count('out.consumed')).toBe(8);
    expect(aisle.stored).toBe(12);
  });

  it('retrieveWhere picks a matching load', () => {
    const { sim, aisle } = build();
    aisle.fill(10, (i) => ({ data: { sku: i % 2 ? 'odd' : 'even' } }));
    const got = aisle.retrieveWhere((l) => l.data.sku === 'odd', 'out');
    expect(got?.data.sku).toBe('odd');
    sim.run(200);
    expect(sim.metrics.count('out.consumed')).toBe(1);
  });

  it('handles stores and retrieves at the same time, two lifts', () => {
    const { sim, aisle, inTrack } = build({ lifts: 2 });
    const initial = aisle.fill(30);
    let k = 0;
    const tick = () => {
      if (inTrack.canAccept({ length: 0.6 })) inTrack.accept(sim.createLoad());
      const l = initial[k++];
      if (l) aisle.retrieve(l);
      if (k < 30) sim.schedule(5, tick);
    };
    tick();
    sim.run(1200);
    expect(sim.metrics.count('out.consumed')).toBe(30);
    expect(aisle.stored).toBeGreaterThanOrEqual(25);
    expect(aisle.liftUtilisation(0)).toBeGreaterThan(0);
    expect(aisle.liftUtilisation(1)).toBeGreaterThan(0);
  });

  it('never puts two loads in one slot', () => {
    const { sim, aisle, inTrack } = build({ levels: 2, bays: 3 });
    // 12 slots; push 20 loads in, only 12 can be stored.
    for (let i = 0; i < 20; i++)
      sim.schedule(i * 1.5, () => inTrack.canAccept({ length: 0.6 }) && inTrack.accept(sim.createLoad()));
    sim.run(900);
    expect(aisle.stored).toBe(12);
    const inSlots = aisle.slots.filter(Boolean) as Load[];
    expect(new Set(inSlots).size).toBe(12);
    expect(aisle.canAccept({ length: 0.6 })).toBe(false);
  });

  it('every load has a finite world pose while inside the aisle', () => {
    const { sim, aisle } = build();
    const loads = aisle.fill(10);
    for (const l of loads) aisle.retrieve(l);
    for (let i = 0; i < 200; i++) {
      sim.run(1);
      sim.forEachLoad((_l, p) => {
        expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true);
      });
    }
  });
});

describe('multi-load lifts', () => {
  const timeToRetrieve = (liftLoads: number) => {
    const { sim, aisle } = build({ levels: 8, liftLoads, queueCapacity: 6 });
    const loads = aisle.fill(40);
    for (const l of loads.slice(0, 24)) aisle.retrieve(l);
    let t = 0;
    while (sim.time < 3000 && sim.metrics.count('out.consumed') < 24) sim.advanceTo(sim.time + 1);
    t = sim.time;
    return { t, out: sim.metrics.count('out.consumed'), stored: aisle.stored };
  };

  it('carries several loads per trip and finishes sooner, losing none', () => {
    const one = timeToRetrieve(1);
    const three = timeToRetrieve(3);
    expect(one.out).toBe(24);
    expect(three.out).toBe(24);
    expect(three.stored).toBe(16);
    expect(three.t).toBeGreaterThan(0);
    expect(three.t).toBeLessThan(one.t);
  });

  it('loads on a lift ride inside its carriage, clear of the queues and buffers', () => {
    const { sim, aisle } = build({ levels: 8, liftLoads: 3, queueCapacity: 6 });
    expect(aisle.liftX - aisle.liftHalf).toBeCloseTo(-0.4); // front edge unchanged, by the queues
    expect(aisle.bufferX - 0.35).toBeGreaterThan(aisle.liftX + aisle.liftHalf); // buffers start behind it
    expect(aisle.frontLength).toBeGreaterThan(aisle.handoverX);
    const loads = aisle.fill(40);
    for (const l of loads.slice(0, 24)) aisle.retrieve(l);
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    let seen = 0;
    while (sim.time < 3000 && sim.metrics.count('out.consumed') < 24) {
      sim.advanceTo(sim.time + 0.48);
      const lastY = aisle.liftStates()[0]!.y;
      sim.advanceTo(sim.time + 0.02);
      // while the carriage travels (loads move on and off it only while it stands at a level)
      const moving = Math.abs(aisle.liftStates()[0]!.y - lastY) > 1e-6;
      if (!moving) continue;
      for (const l of sim.loads) {
        if (aisle.locate(l)?.at !== 'lift') continue;
        aisle.poseOf(l, p);
        seen++;
        expect(p.x - l.length / 2).toBeGreaterThanOrEqual(aisle.liftX - aisle.liftHalf - 1e-9);
        expect(p.x + l.length / 2).toBeLessThanOrEqual(aisle.liftX + aisle.liftHalf + 1e-9);
      }
    }
    expect(seen).toBeGreaterThan(10);
    expect(sim.metrics.count('out.consumed')).toBe(24);
    // One load per lift: the layout is as before.
    const single = build({ liftLoads: 1 }).aisle;
    expect(single.liftX).toBe(0);
    expect(single.handoverX).toBeCloseTo(0.8 + 2 * 0.7);
  });

  it('stores inbound loads on several levels in one trip', () => {
    const { sim, aisle, inTrack } = build({ levels: 6, liftLoads: 2 });
    for (let i = 0; i < 10; i++) sim.schedule(i * 1.5, () => inTrack.canAccept({ length: 0.6 }) && inTrack.accept(sim.createLoad()));
    sim.run(600);
    expect(aisle.stored).toBe(sim.loadCount);
    expect(aisle.stored).toBeGreaterThanOrEqual(8);
  });
});
