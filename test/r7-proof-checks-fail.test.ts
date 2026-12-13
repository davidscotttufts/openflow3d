// The proof's reference checks and determinism check, shown to fail. They
// exist to catch an engine that does not do what the scenario says, which a
// correct engine never gives: so these tests give the proof a broken engine.
// buildScenario is wrapped to build a different scenario than the one the
// proof reads (more arrivals, a faster station), and runFingerprint to end
// each run in a new state.
import { afterEach, describe, expect, it, vi } from 'vitest';

const broken = vi.hoisted(() => ({ spec: null as null | ((s: any) => any), fingerprint: false, n: 0 }));
vi.mock('../src/scenario/build.js', async (orig) => {
  const m = await orig<typeof import('../src/scenario/build.js')>();
  return { ...m, buildScenario: (sim: never, spec: never) => m.buildScenario(sim, broken.spec ? broken.spec(spec) : spec) };
});
vi.mock('../src/scenario/fingerprint.js', async (orig) => {
  const m = await orig<typeof import('../src/scenario/fingerprint.js')>();
  return { ...m, runFingerprint: (...a: Parameters<typeof m.runFingerprint>) => (broken.fingerprint ? `${m.runFingerprint(...a).slice(0, 60)}${String(broken.n++).padStart(4, '0')}` : m.runFingerprint(...a)) };
});
const { proveScenario } = await import('../src/ai/proof.js');

const P = (x: number, z: number) => [x, 0.8, z];
const line = (capacity = 1) => ({
  version: 1,
  name: 'checked line',
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval: { exp: 20 } },
    { type: 'track', id: 'belt', path: { start: P(0, 0), segments: [{ straight: 6 }] }, exits: ['pack'] },
    { type: 'station', id: 'pack', position: P(7, 0), processTime: 30, capacity, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Shipped / h', rate: 'out.consumed' }],
});
const opts = { seeds: [1, 2, 3], duration: 1800, selfTest: false };
const check = (p: ReturnType<typeof proveScenario>, name: string) => p.checks.find((c) => c.name === name)!;
afterEach(() => Object.assign(broken, { spec: null, fingerprint: false, n: 0 }));

describe('proof checks against an engine that does not do what the scenario says', () => {
  it('the correct engine passes them all', () => {
    const p = proveScenario(line(2), opts);
    expect(check(p, 'demand').status).toBe('pass');
    expect(check(p, 'capacity bound: pack').status).toBe('pass');
    expect(p.determinism.status).toBe('pass');
  });

  it('demand fails when the sources make twice the arrivals they are set to', () => {
    broken.spec = (s) => ({ ...s, nodes: s.nodes.map((n: any) => (n.type === 'source' ? { ...n, interval: { exp: 10 } } : n)) });
    const p = proveScenario(line(2), opts);
    const d = check(p, 'demand');
    expect(d.status).toBe('fail');
    expect(d.values!.simulated).toBeGreaterThan(d.values!.expected! + d.values!.tolerance!);
    expect(p.verdict).toBe('fail');
  });

  it('the capacity bound fails when a two-place station works faster than its process time allows', () => {
    // The scenario says 30 s each; the engine takes 2 s, and the arrivals are made 10× as often to keep it busy.
    broken.spec = (s) => ({ ...s, nodes: s.nodes.map((n: any) => (n.type === 'station' ? { ...n, processTime: 2 } : n.type === 'source' ? { ...n, interval: { exp: 2 } } : n)) });
    const p = proveScenario(line(2), opts);
    const c = check(p, 'capacity bound: pack');
    expect(c.status).toBe('fail');
    expect(c.values!.processed).toBeGreaterThan(c.values!.limit!);
    expect(c.detail).toMatch(/more than its 2 places and 30 s mean process time allow/);
  });

  it('determinism fails when the same seed ends in another state', () => {
    broken.fingerprint = true;
    const p = proveScenario(line(), opts);
    expect(p.determinism.status).toBe('fail');
    expect(p.determinism.detail).toMatch(/the model is not deterministic/);
    expect(p.verdict).toBe('fail');
  });
});
