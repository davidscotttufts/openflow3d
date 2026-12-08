import { describe, expect, it } from 'vitest';
import { type Load, Path, Simulation, Sink, Source, VerticalLift, vec3 } from '../src/core/index.js';

/** Two floors feed a 3-level lift; loads are sent down to the ground outlet or up to the top one. */
function build(seed: number, loads = 2) {
  const sim = new Simulation({ seed });
  const got: Record<string, Load[]> = { ground: [], top: [] };
  const sink = (id: string) => new Sink(sim, { id, onConsume: (l) => got[id]!.push(l) });
  const lift = new VerticalLift(sim, {
    id: 'lift', position: vec3(0, 0, 0), levels: [0.8, 4.0, 8.0], carriage: { loads },
  });
  const ground = sim.track({ id: 'out0', path: Path.line(vec3(1, 0.8, 0), vec3(6, 0.8, 0)) }).connect(sink('ground'));
  const top = sim.track({ id: 'out2', path: Path.line(vec3(1, 8, 0), vec3(6, 8, 0)) }).connect(sink('top'));
  lift.setOutput(0, ground);
  lift.setOutput(2, top);
  const in1 = sim.track({ id: 'in1', path: Path.line(vec3(-8, 4, 0), vec3(-1, 4, 0)) }).connect(lift.inlet(1));
  const in0 = sim.track({ id: 'in0', path: Path.line(vec3(-8, 0.8, 0), vec3(-1, 0.8, 0)) }).connect(lift.inlet(0));
  new Source(sim, { id: 's1', output: in1, interval: 12, make: (s) => ({ dest: s.rng.next() < 0.5 ? 'ground' : 'top' }) });
  new Source(sim, { id: 's0', output: in0, interval: 18, make: () => ({ dest: 'top' }) });
  return { sim, lift, got };
}

describe('VerticalLift', () => {
  it('moves every load to the level of its destination', () => {
    const { sim, lift, got } = build(1);
    sim.advanceTo(1800);
    expect(got.ground!.length).toBeGreaterThan(55);
    expect(got.top!.length).toBeGreaterThan(150);
    expect(got.ground!.every((l) => l.dest === 'ground')).toBe(true);
    expect(got.top!.every((l) => l.dest === 'top')).toBe(true);
    // It keeps up: little waits at the inlets.
    expect(lift.queueLength(0) + lift.queueLength(1)).toBeLessThanOrEqual(4);
    expect(lift.utilisation()).toBeGreaterThan(0.2);
    expect(lift.tripCount).toBeGreaterThan(80);
  });

  it('carries loads with the carriage', () => {
    const { sim, lift } = build(2, 1);
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    let seen = 0;
    for (let t = 1; t < 300; t += 0.25) {
      sim.advanceTo(t);
      for (const l of lift.onCarriage) {
        lift.poseOf(l, p);
        expect(p.y).toBeCloseTo(lift.carriageY(), 6);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(50);
  });

  it('holds a load while its outlet is full, and is deterministic', () => {
    const run = () => {
      const { sim, got } = build(3, 3);
      sim.advanceTo(900);
      return [got.ground!.map((l) => l.id).join(','), got.top!.map((l) => l.id).join(',')];
    };
    expect(run()).toEqual(run());
    const sim = new Simulation({ seed: 4 });
    const lift = new VerticalLift(sim, { id: 'l', position: vec3(0, 0, 0), levels: [1, 5] });
    const out = sim.track({ id: 'o', path: Path.line(vec3(1, 5, 0), vec3(2, 5, 0)) }); // no exit: fills up
    lift.setOutput(1, out);
    const feed = sim.track({ id: 'f', path: Path.line(vec3(-5, 1, 0), vec3(-1, 1, 0)) }).connect(lift.inlet(0));
    new Source(sim, { id: 's', output: feed, interval: 3 });
    sim.advanceTo(600);
    expect(out.loads.length).toBeGreaterThan(0);
    expect(lift.onCarriage.length).toBe(1); // waiting for room, not lost
    let n = 0;
    for (const _ of sim.loads) n++;
    expect(n).toBe(out.loads.length + 1 + lift.queueLength(0) + feed.loads.length);
  });
});

describe('verticalLiftRenderer', () => {
  it('draws a mast and moves the carriage with the simulation', async () => {
    const { verticalLiftRenderer, materialCache, defaultTheme } = await import('../src/three/index.js');
    const { sim, lift } = build(5);
    const v = verticalLiftRenderer(lift, { theme: defaultTheme, material: materialCache() })!;
    expect(v).not.toBeNull();
    const car = v.object.getObjectByName('carriage')!;
    let moved = false;
    for (let t = 5; t < 120; t += 5) {
      sim.advanceTo(t);
      v.update!(lift, sim);
      expect(car.position.y).toBeCloseTo(lift.carriageY(), 6);
      if (Math.abs(car.position.y - 0.8) > 0.5) moved = true;
    }
    expect(moved).toBe(true);
  });
});
