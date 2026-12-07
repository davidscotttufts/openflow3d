import { describe, expect, it } from 'vitest';
import { EventQueue, Mover, Path, Rng, pose, travelTime, travelledAt, vec3 } from '../src/core/index.js';

describe('Rng', () => {
  it('repeats for the same seed and differs for another', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    const c = new Rng(43);
    const sa = Array.from({ length: 5 }, () => a.next());
    expect(Array.from({ length: 5 }, () => b.next())).toEqual(sa);
    expect(Array.from({ length: 5 }, () => c.next())).not.toEqual(sa);
    for (const v of sa) expect(v >= 0 && v < 1).toBe(true);
  });

  it('int stays in range', () => {
    const r = new Rng(7);
    for (let i = 0; i < 1000; i++) {
      const v = r.int(3, 6);
      expect(v >= 3 && v <= 6).toBe(true);
    }
  });
});

describe('EventQueue', () => {
  it('pops in time order, ties in insertion order', () => {
    const q = new EventQueue();
    const out: string[] = [];
    q.push(2, () => out.push('c'));
    q.push(1, () => out.push('a'));
    q.push(1, () => out.push('b'));
    q.push(0.5, () => out.push('first'));
    while (q.size) q.pop()!.fn();
    expect(out).toEqual(['first', 'a', 'b', 'c']);
  });
});

describe('motion', () => {
  const lim = { speed: 2, accel: 1 };
  it('trapezoid: long move', () => {
    // accel distance 4 m total; 10 m -> 10/2 + 2/1 = 7 s
    expect(travelTime(10, lim)).toBeCloseTo(7);
    expect(travelledAt(10, 7, lim)).toBeCloseTo(10);
    expect(travelledAt(10, 3.5, lim)).toBeCloseTo(5);
  });
  it('triangle: short move', () => {
    expect(travelTime(1, lim)).toBeCloseTo(2);
    expect(travelledAt(1, 1, lim)).toBeCloseTo(0.5);
  });
  it('Mover reports position mid-move', () => {
    const m = new Mover(0, lim);
    const d = m.start(0, 10);
    expect(d).toBeCloseTo(7);
    expect(m.positionAt(3.5)).toBeCloseTo(5);
    expect(m.positionAt(100)).toBe(10);
    m.start(100, 0);
    expect(m.positionAt(103.5)).toBeCloseTo(5);
  });
});

describe('Path', () => {
  it('straight and arc lengths are correct', () => {
    const p = Path.from(vec3(0, 0, 0)).straight(5).arc(2, 90).straight(3).build();
    expect(p.length).toBeCloseTo(5 + Math.PI + 3, 2);
    const end = p.pointAt(p.length, pose());
    expect(end.x).toBeCloseTo(7, 2);
    expect(end.z).toBeCloseTo(5, 2);
    expect(end.yaw).toBeCloseTo(Math.PI / 2, 2);
  });
  it('climb reports pitch', () => {
    const p = Path.from(vec3()).climb(4, 3).build();
    expect(p.length).toBeCloseTo(5);
    const q = p.pointAt(2.5, pose());
    expect(q.y).toBeCloseTo(1.5);
    expect(q.pitch).toBeCloseTo(Math.atan2(3, 4));
  });
  it('clamps outside [0, length]', () => {
    const p = Path.line(vec3(0, 0, 0), vec3(2, 0, 0));
    expect(p.pointAt(-1, pose()).x).toBe(0);
    expect(p.pointAt(9, pose()).x).toBe(2);
  });
});

describe('Path.tangentAt', () => {
  it('is a unit vector along travel', () => {
    const p = Path.from(vec3()).straight(2).arc(1, 90).build();
    const a = p.tangentAt(1);
    expect(a.x).toBeCloseTo(1);
    const b = p.tangentAt(p.length);
    expect(b.z).toBeCloseTo(1, 2);
    expect(Math.hypot(b.x, b.y, b.z)).toBeCloseTo(1);
  });
});

describe('Simulation clock', () => {
  it('does not drift', async () => {
    const { Simulation } = await import('../src/core/index.js');
    const sim = new Simulation();
    sim.run(20);
    expect(sim.time).toBe(20);
    sim.run(3580);
    expect(sim.time).toBe(3600);
  });
});
