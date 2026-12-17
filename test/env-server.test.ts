import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');
const node = (globalThis as any).process.execPath as string;
import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';

const built = distFresh(); // the built library, up to date (see helpers/dist.ts)

function server() {
  const p = spawn(node, [new URL('../bin/openflow3d-env.mjs', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map<number, (m: unknown) => void>();
  createInterface({ input: p.stdout }).on('line', (l: string) => {
    const m = JSON.parse(l) as { id: number };
    waiting.get(m.id)?.(m);
  });
  let next = 1;
  const call = (method: string, params: unknown = {}) =>
    new Promise<any>((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      p.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  return { call, close: () => p.kill() };
}

describe('openflow3d-env', () => {
  it.skipIf(!built)('takes an operations file, as JSON or a path, for an environment and for evaluate', async () => {
    const s = server();
    const at = (f: string) => new URL(`../examples/operations/${f}`, import.meta.url).pathname;
    const site = { scenario: at('person-to-goods.json'), operations: at('person-to-goods-operations.json') };
    const { result: info } = await s.call('create', { ...site, drive: ['pickers'], horizon: 900 });
    expect((await s.call('reset', { env: info.env, seed: 1 })).result.decisions[0].owner).toBe('pickers');
    const { result } = await s.call('evaluate', { ...site, variables: [{ name: 'people', path: 'nodes[id=pickers].size' }], candidates: [[2], [4]], seeds: [1], duration: 900 });
    expect(result).toHaveLength(2);
    expect((await s.call('create', { ...site, operations: { operations: 1, docks: { nowhere: {} } }, drive: ['pickers'] })).error.message).toContain('nowhere');
    expect((await s.call('create', { ...site, operations: 'none.json', drive: ['pickers'] })).error.message).toMatch(/^operations "none.json"/);
    s.close();
  }, 60_000);

  it.skipIf(!built)('creates environments, steps them by choice index, and repeats exactly', async () => {
    const s = server();
    const episode = async () => {
      const { result: info } = await s.call('create', { scenario: distributionCentreSpec(), drive: ['forklifts'], horizon: 900 });
      expect(info.featureCount).toBe(4);
      let r = (await s.call('reset', { env: info.env, seed: 5 })).result;
      let total = 0;
      let n = 0;
      while (!r.truncated) {
        r = (await s.call('step', { env: info.env, actions: { [r.decisions[0].id]: n++ % 3 } })).result;
        total += r.reward;
      }
      const kpis = (await s.call('kpis', { env: info.env })).result;
      await s.call('close', { env: info.env });
      return { total, n, kpis };
    };
    const a = await episode();
    const b = await episode();
    expect(b).toEqual(a);
    expect(a.n).toBeGreaterThan(5);
    expect((await s.call('step', { env: 99 })).error.message).toMatch(/No environment 99/);
    expect((await s.call('nope')).error.message).toMatch(/Unknown method/);
    expect((await s.call('policies')).result.map((p: { name: string }) => p.name)).toContain('fleet.mlp');
    s.close();
  }, 60_000);
});
