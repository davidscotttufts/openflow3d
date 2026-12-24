// "keeping up" names stations placed one after another, whose loads are worked at each (the benchmark's
// gtp-multi-line: three pick stations in series on a release loop).
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { FlowMonitor, sanityChecks } from '../src/ai/index.js';
import { buildScenario } from '../src/scenario/index.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync, readdirSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const dir = new URL('../bench/agents/published/', import.meta.url);
const submitted = (model: string, task: string, attempt: number): Loose => {
  for (const f of readdirSync(dir).filter((n: string) => n.includes(model) && n.endsWith('.json')).sort().reverse()) {
    const a = JSON.parse(readFileSync(new URL(f, dir), 'utf8')).attempts.find((x: Loose) => x.task === task && x.try === attempt);
    if (a?.submitted) return a.submitted;
  }
  throw new Error('not found');
};
const keepingUp = (spec: Loose, seed = 1) => {
  const sim = new Simulation({ seed });
  const monitor = new FlowMonitor(sim);
  buildScenario(sim, spec);
  sim.run(spec.duration ?? 3600);
  return sanityChecks(sim, monitor).find((c) => c.name === 'keeping up')!;
};

describe('stations in series', () => {
  it('are named when work piles up', async () => {
    const k = keepingUp(submitted('haiku', 'gtp-multi-line', 1));
    expect(k.status).toBe('warn');
    expect(k.detail).toContain('Loads go through stations one after another (ps1 → ps2 → ps3), so every load is worked at each of them');
    expect(k.values!.stationsInSeries).toBe(3);
    await breathe();
  });

  it('are not named when loads keep up, nor for stations on their own spurs', () => {
    // A 200 m infeed holds the backlog, so a slow line piles work up rather than turning arrivals away.
    const line = (pt: number) => ({
      version: 1,
      duration: 7200,
      nodes: [
        { type: 'source', id: 'in', output: 'a', rate: 60 },
        { type: 'track', id: 'a', path: { start: [0, 0.8, 0], segments: [{ to: [200, 0.8, 0] }] }, speed: 1, exits: ['label'] },
        { type: 'station', id: 'label', position: [200.6, 0.8, 0], processTime: pt, output: 'b' },
        { type: 'track', id: 'b', path: { start: [201.2, 0.8, 0], segments: [{ to: [206, 0.8, 0] }] }, speed: 1, exits: ['pack'] },
        { type: 'station', id: 'pack', position: [206.6, 0.8, 0], processTime: pt, output: 'out' },
        { type: 'sink', id: 'out' },
      ],
    });
    // A process line that keeps up: a pass, with nothing added.
    const ok = keepingUp(line(20));
    expect(ok.status).toBe('pass');
    expect(ok.detail).not.toMatch(/one after another/);
    // The same line, too slow: named.
    const slow = keepingUp(line(120));
    expect(slow.status).toBe('warn');
    expect(slow.detail).toContain('(label → pack)');
  });
});
