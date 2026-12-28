// The layout editor's rename and remove keep a valid scenario valid: every
// place a scenario names a node follows a rename and lets go on removal
// (round 14: equipment records, a removed sorter's or fleet's own ids, and the
// node types of openflow3d/equipment-extra were missed).
import { describe, expect, it } from 'vitest';
import '../src/equipment-extra/index.js';
import { applyEdit, emptyLayout, fieldsFor } from '../src/editor/index.js';
import { validateScenario, type ScenarioSpec } from '../src/core/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (p: string): ScenarioSpec => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const problems = (s: ScenarioSpec) => validateScenario(s).map((i) => `${i.path}: ${i.message}`);

describe('editor: references follow a rename and go with a removal', () => {
  it('equipment records follow their node, and go with it', () => {
    const s = { ...emptyLayout(), equipment: [{ node: 'track-1', id: 'conv-x', version: '1', digest: 'abc' }] } as ScenarioSpec;
    expect(problems(s)).toEqual([]);
    const renamed = applyEdit(s, { op: 'set', id: 'track-1', key: 'id', value: 'main' });
    expect(problems(renamed)).toEqual([]);
    expect(renamed.equipment).toEqual([{ node: 'main', id: 'conv-x', version: '1', digest: 'abc' }]);
    const removed = applyEdit(s, { op: 'remove', id: 'track-1' });
    expect(problems(removed)).toEqual([]);
    expect(removed.equipment).toEqual([]);
  });

  it.each([
    ['examples/scenarios/distribution-centre.json', 'sorter'],
    ['examples/scenarios/distribution-centre.json', 'fleet'],
    ['examples/scenarios/fulfilment-centre.json', 'sorter'],
    ['examples/scenarios/fulfilment-centre.json', 'fleet'],
  ])('removing the %s %s takes references to its inducts, pickups and drop-offs with it', (file, type) => {
    const s = read(file);
    const node = s.nodes.find((n) => n.type === type);
    expect(node, `${file} has a ${type}`).toBeDefined();
    expect(problems(s)).toEqual([]);
    expect(problems(applyEdit(s, { op: 'remove', id: node!.id }))).toEqual([]);
  });

  it.each([
    ['stacker-crane', 'outfeed', 'out2'],
    ['tugger-milk-run', 'empties', 'e2'],
    ['tugger-milk-run', 'use1', 'u1'],
    ['cube-grid', 'pack1', 'p1'],
  ])('equipment-extra (%s): renaming %s rewrites the references, and removing it drops them', (file, id, to) => {
    const s = read(`examples/equipment-extra/${file}.json`);
    expect(problems(s)).toEqual([]);
    const renamed = applyEdit(s, { op: 'set', id, key: 'id', value: to });
    expect(problems(renamed)).toEqual([]);
    expect(JSON.stringify(renamed)).not.toContain(`"${id}"`);
    expect(problems(applyEdit(s, { op: 'remove', id }))).toEqual([]);
  });
});

describe('editor: a load\'s route and the lift groups (since 1.4)', () => {
  const cookbook = () => read('docs/cookbook/lift-groups.json');
  it('a group follows a renamed lift, and goes when a removed lift leaves one member', () => {
    const s = cookbook();
    expect(s.liftGroups![0]!.members).toEqual(['lift-a.L2.in', 'lift-b.L2.in']);
    const renamed = applyEdit(s, { op: 'set', id: 'lift-a', key: 'id', value: 'hoist' });
    expect(renamed.liftGroups![0]!.members).toEqual(['hoist.L2.in', 'lift-b.L2.in']);
    expect(problems(renamed)).toEqual([]);
    expect(applyEdit(s, { op: 'remove', id: 'lift-a' })).not.toHaveProperty('liftGroups');
    const other = s.nodes.find((n) => n.type === 'sink')!.id;
    expect(applyEdit(s, { op: 'set', id: other, key: 'id', value: 'way-out' }).liftGroups).toEqual(s.liftGroups);
  });

  const routed = (): ScenarioSpec => {
    const track = (id: string, x: number, exits: string[]) => ({ type: 'track', id, path: { start: [x, 0.8, 0], segments: [{ straight: 3 }] }, exits });
    const station = (id: string, x: number, output: string) => ({ type: 'station', id, position: [x, 0.8, 0], processTime: 2, output });
    return {
      version: 1,
      nodes: [
        { type: 'source', id: 'src', output: 'a', rate: 60, load: { route: ['w1', ['w2', 'w1'], 'out'] } },
        track('a', 0, ['w1']), station('w1', 4, 'b'), track('b', 5, ['w2']), station('w2', 9, 'c'), track('c', 10, ['out']), { type: 'sink', id: 'out', position: [14, 0.8, 0] },
      ],
    } as unknown as ScenarioSpec;
  };
  const route = (s: ScenarioSpec) => (s.nodes[0] as { load?: { route?: unknown } }).load?.route;
  it('a route follows a renamed stop, and lets go of a removed one', () => {
    const s = routed();
    expect(problems(s)).toEqual([]);
    const renamed = applyEdit(s, { op: 'set', id: 'w1', key: 'id', value: 'bench' });
    expect(route(renamed)).toEqual(['bench', ['w2', 'bench'], 'out']);
    expect(problems(renamed)).toEqual([]);
    expect(route(applyEdit(s, { op: 'remove', id: 'w1' }))).toEqual([['w2'], 'out']);
    let left = s;
    for (const id of ['w1', 'w2', 'out']) left = applyEdit(left, { op: 'remove', id });
    expect(route(left)).toBeUndefined();
    expect(route(s)).toEqual(['w1', ['w2', 'w1'], 'out']);
    expect(route(applyEdit(s, { op: 'set', id: 'c', key: 'id', value: 'last' }))).toBe(route(s));
  });

  it('a workstation\'s properties have passThrough', () => {
    const ws = { type: 'workstation', id: 'w', position: [0, 0, 0] } as never;
    expect(fieldsFor(ws, emptyLayout()).filter((f) => f.key === 'passThrough')).toMatchObject([{ kind: 'boolean', required: false }]);
  });
});
