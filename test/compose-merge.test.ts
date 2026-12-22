// mergeScenarios: two people's edits of one scenario, merged by id and field by
// field; conflicts listed with their path and both values, never settled quietly.
import { describe, expect, it } from 'vitest';
import { mergeScenarios } from '../src/compose/index.js';

type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const base = (): Loose => ({
  version: 1,
  seed: 1,
  nodes: [
    { type: 'source', id: 'src', output: 'a', rate: 100 },
    { type: 'track', id: 'a', path: { start: [0, 0.8, 0], segments: [{ straight: 5 }] }, speed: 1, exits: ['b'] },
    { type: 'track', id: 'b', path: { start: [5, 0.8, 0], segments: [{ straight: 5 }] }, speed: 1, exits: ['end'] },
    { type: 'sink', id: 'end' },
  ],
  kpis: [{ name: 'Out / h', rate: 'end.consumed' }],
});
const edit = (f: (s: Loose) => void) => {
  const s = base();
  f(s);
  return s;
};
const node = (s: Loose | null, id: string) => s!.nodes.find((n: Loose) => n.id === id);

describe('mergeScenarios', () => {
  it('both sides change different fields: both changes are kept, cleanly', () => {
    const ours = edit((s) => (node(s, 'a').speed = 1.5));
    const theirs = edit((s) => {
      node(s, 'a').exits = ['b', 'end'];
      s.seed = 9;
    });
    const r = mergeScenarios(base(), ours, theirs);
    expect(r.clean).toBe(true);
    expect(r.conflicts).toEqual([]);
    expect(node(r.merged, 'a')).toMatchObject({ speed: 1.5, exits: ['b', 'end'] });
    expect(r.merged!.seed).toBe(9);
    expect(r.issues).toEqual([]);
  });

  it('both sides change one field the same way: no conflict', () => {
    const one = edit((s) => (node(s, 'b').speed = 2));
    const r = mergeScenarios(base(), one, edit((s) => (node(s, 'b').speed = 2)));
    expect(r.clean).toBe(true);
    expect(node(r.merged, 'b').speed).toBe(2);
  });

  it('both sides change one field differently: a conflict with the path and both values, and no merged scenario', () => {
    const ours = edit((s) => (node(s, 'b').speed = 2));
    const theirs = edit((s) => (node(s, 'b').speed = 0.5));
    const r = mergeScenarios(base(), ours, theirs);
    expect(r.clean).toBe(false);
    expect(r.merged).toBeNull();
    expect(r.conflicts).toEqual([{ path: 'nodes[id=b].speed', kind: 'both-changed', base: 1, ours: 2, theirs: 0.5 }]);
  });

  it('prefer takes one side for each conflict, still lists it, and keeps the clean changes of both', () => {
    const ours = edit((s) => {
      node(s, 'b').speed = 2;
      node(s, 'src').rate = 50;
    });
    const theirs = edit((s) => {
      node(s, 'b').speed = 0.5;
      node(s, 'a').speed = 3;
    });
    const o = mergeScenarios(base(), ours, theirs, { prefer: 'ours' });
    expect(o.clean).toBe(false);
    expect(o.conflicts).toEqual([{ path: 'nodes[id=b].speed', kind: 'both-changed', base: 1, ours: 2, theirs: 0.5, resolved: 'ours' }]);
    expect([node(o.merged, 'b').speed, node(o.merged, 'src').rate, node(o.merged, 'a').speed]).toEqual([2, 50, 3]);
    const t = mergeScenarios(base(), ours, theirs, { prefer: 'theirs' });
    expect([node(t.merged, 'b').speed, node(t.merged, 'src').rate, node(t.merged, 'a').speed]).toEqual([0.5, 50, 3]);
    expect(t.conflicts[0]!.resolved).toBe('theirs');
  });

  it('one side deletes a node the other edits: a delete-edit conflict; deleted on one side and untouched on the other: deleted', () => {
    const ours = edit((s) => (s.nodes = s.nodes.filter((n: Loose) => n.id !== 'b')));
    const theirs = edit((s) => (node(s, 'b').speed = 3));
    const r = mergeScenarios(base(), ours, theirs);
    expect(r.conflicts).toEqual([{ path: 'nodes[id=b]', kind: 'delete-edit', base: base().nodes[2], theirs: node(theirs, 'b') }]);
    // Preferring the side that deleted it deletes it; the other side keeps the edit.
    expect(node(mergeScenarios(base(), ours, theirs, { prefer: 'ours' }).merged!, 'b')).toBeUndefined();
    expect(node(mergeScenarios(base(), ours, theirs, { prefer: 'theirs' }).merged!, 'b').speed).toBe(3);
    // A field deleted on one side and changed on the other.
    const r2 = mergeScenarios(base(), edit((s) => delete node(s, 'a').speed), edit((s) => (node(s, 'a').speed = 4)));
    expect(r2.conflicts).toEqual([{ path: 'nodes[id=a].speed', kind: 'delete-edit', base: 1, theirs: 4 }]);
    // Untouched on the other side: the deletion is a clean change, and the validator says what it broke.
    const r3 = mergeScenarios(base(), ours, base());
    expect(r3.clean).toBe(true);
    expect(r3.merged!.nodes.map((n: Loose) => n.id)).toEqual(['src', 'a', 'end']);
    expect(r3.issues).toEqual([{ path: 'nodes[1].exits[0]', message: 'unknown node "b" (did you mean "a"?)' }]);
  });

  it('ids added on both sides: different ids are both kept, each after the node it follows; the same id the same way once; differently, a conflict', () => {
    const ours = edit((s) => s.nodes.splice(2, 0, { type: 'sink', id: 'ours-sink' }));
    const theirs = edit((s) => s.nodes.push({ type: 'sink', id: 'their-sink' }));
    const r = mergeScenarios(base(), ours, theirs);
    expect(r.clean).toBe(true);
    expect(r.merged!.nodes.map((n: Loose) => n.id)).toEqual(['src', 'a', 'ours-sink', 'b', 'end', 'their-sink']);
    const same = mergeScenarios(base(), theirs, theirs);
    expect(same.merged!.nodes.filter((n: Loose) => n.id === 'their-sink')).toHaveLength(1);
    const other = edit((s) => s.nodes.push({ type: 'sink', id: 'their-sink', position: [1, 0, 1] }));
    const c = mergeScenarios(base(), theirs, other);
    expect(c.conflicts).toEqual([{ path: 'nodes[id=their-sink]', kind: 'both-added', ours: { type: 'sink', id: 'their-sink' }, theirs: { type: 'sink', id: 'their-sink', position: [1, 0, 1] } }]);
  });

  it('a list reordered by one side keeps that order; reordered differently by both, a conflict', () => {
    const swap = (s: Loose, i: number, j: number) => ([s.nodes[i], s.nodes[j]] = [s.nodes[j], s.nodes[i]]);
    const ours = edit((s) => swap(s, 0, 3));
    const r = mergeScenarios(base(), ours, edit((s) => (node(s, 'a').speed = 2)));
    expect(r.merged!.nodes.map((n: Loose) => n.id)).toEqual(['end', 'a', 'b', 'src']);
    expect(node(r.merged, 'a').speed).toBe(2);
    const c = mergeScenarios(base(), ours, edit((s) => swap(s, 1, 2)));
    expect(c.conflicts).toEqual([{ path: 'nodes', kind: 'order', base: ['src', 'a', 'b', 'end'], ours: ['end', 'a', 'b', 'src'], theirs: ['src', 'b', 'a', 'end'] }]);
  });

  it('matches KPIs by name, and takes other lists whole', () => {
    const ours = edit((s) => s.kpis.push({ name: 'Mine', count: 'end.consumed' }));
    const theirs = edit((s) => (s.kpis[0].rate = 'b.out'));
    const r = mergeScenarios(base(), ours, theirs, { validate: false });
    expect(r.merged!.kpis).toEqual([{ name: 'Out / h', rate: 'b.out' }, { name: 'Mine', count: 'end.consumed' }]);
    // A path's segments are one value: two different edits of it conflict as a whole.
    const a = edit((s) => (node(s, 'a').path.segments = [{ straight: 4 }]));
    const b = edit((s) => (node(s, 'a').path.segments = [{ straight: 6 }]));
    expect(mergeScenarios(base(), a, b).conflicts.map((x) => x.path)).toEqual(['nodes[id=a].path.segments']);
  });

  it('leaves its inputs as they were, and refuses what it can\'t match', () => {
    const [b, o, t] = [base(), edit((s) => (node(s, 'a').speed = 2)), edit((s) => (node(s, 'b').speed = 2))];
    const copies = JSON.stringify([b, o, t]);
    mergeScenarios(b, o, t);
    expect(JSON.stringify([b, o, t])).toBe(copies);
    expect(() => mergeScenarios(base(), [], base())).toThrow('mergeScenarios: ours must be a scenario object, got a list');
    expect(() => mergeScenarios(base(), base(), edit((s) => s.nodes.push({ type: 'sink', id: 'a' })))).toThrow('mergeScenarios: theirs.nodes[4] has the id "a", already used by nodes[1]; ids must be unique to match items');
    expect(() => mergeScenarios(base(), base(), base(), { prefer: 'mine' as never })).toThrow('prefer must be "ours" or "theirs", not "mine"');
  });
});
