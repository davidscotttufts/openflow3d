// Round 10, site operations finding 6, the sixth break: reversing the handover's task list went unnoticed.
import { expect, it } from 'vitest';
import { handover } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const read = (f: string): Loose => JSON.parse(readFileSync(new URL(`../examples/operations/${f}.json`, import.meta.url), 'utf8'));
// The cases below were set up with a 20 s setup at the pick desk (the default until it became 180 s); kept so the tasks stay the same.
const ops = (): Loose => {
  const o = read('ship-waves-operations');
  for (const p of o.pickAreas) p.setupTime = 20;
  return o;
};

it('the handover lists tasks most pressing first, and tasks of one kind soonest first', () => {
  const s = read('ship-waves');
  for (const n of s.nodes) if (n.type === 'crew') n.size = 1;
  s.dt = 0.5;
  const h = handover(s, ops(), { now: 16_200, ahead: 7200, seeds: [1] });
  expect(h.tasks.map((t) => [t.kind, t.from])).toEqual([
    ['orders', undefined],
    ['short', 16_200],
    ['short', 21_600],
  ]);
}, 60_000);

it('doors down at once are listed in door order', () => {
  const s = read('ship-waves');
  s.dt = 0.5;
  s.failures = [
    { target: 'door-1', at: 9000, duration: 3600 },
    { target: 'door-2', at: 9000, duration: 3600 },
  ];
  const h = handover(s, read('ship-waves-operations'), { now: 10_800, ahead: 3600, seeds: [1] });
  expect(h.tasks.filter((t) => t.kind === 'down').map((t) => t.what)).toEqual(['door-1', 'door-2']);
}, 60_000);
