// The layout editor's rename and remove keep a valid scenario valid: every
// place a scenario names a node follows a rename and lets go on removal
// (round 14: equipment records, a removed sorter's or fleet's own ids, and the
// node types of openflow3d/equipment-extra were missed).
import { describe, expect, it } from 'vitest';
import '../src/equipment-extra/index.js';
import { applyEdit, emptyLayout } from '../src/editor/index.js';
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
