// The layout editor's model (openflow3d/editor): edits, undo and redo,
// snapping and connections, validation messages tied to items, export, and a
// round trip of every example scenario. Plain Node: no DOM.
import { describe, expect, it } from 'vitest';
import { LayoutModel, PALETTE_KINDS, TrackDraft, Viewport, applyEdit, arcThrough, emptyLayout, fieldText, parseField, tracePath, type Edit } from '../src/editor/index.js';
import { pathStateAfter } from '../src/editor/geometry.js';
import { runScenario, validateScenario, type ScenarioSpec, type StationSpec, type TrackSpec } from '../src/core/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync, readdirSync } = (await mod('node:fs')) as { readFileSync: (f: string, e: string) => string; readdirSync: (d: string) => string[] };
const root = new URL('..', import.meta.url).pathname;
const examples = [
  ...readdirSync(`${root}examples/scenarios`).filter((f) => f.endsWith('.json')).map((f) => `examples/scenarios/${f}`),
  ...readdirSync(`${root}docs/cookbook`).filter((f) => f.endsWith('.json')).map((f) => `docs/cookbook/${f}`),
];
const read = (f: string) => JSON.parse(readFileSync(`${root}${f}`, 'utf8')) as ScenarioSpec;
const deepFreeze = <T>(o: T): T => {
  if (o && typeof o === 'object') {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};
const track = (m: LayoutModel, id: string) => m.node(id) as TrackSpec;
const errors = (m: LayoutModel, build = false) => m.issues({ build }).filter((i) => i.severity === 'error');

describe('round trip', () => {
  it('covers the example scenarios and the cookbook', () => {
    expect(examples.length).toBeGreaterThanOrEqual(15);
  });
  for (const f of examples) {
    it(`load, change nothing, export: ${f}`, () => {
      const text = readFileSync(`${root}${f}`, 'utf8');
      const m = new LayoutModel(JSON.parse(text));
      expect(m.exportScenario()).toEqual(JSON.parse(text));
      // Same keys in the same order, so a saved file only differs where it was edited.
      expect(JSON.stringify(m.exportScenario())).toBe(JSON.stringify(JSON.parse(text)));
      expect(JSON.parse(m.exportJson())).toEqual(JSON.parse(text));
      // From its JSON text too.
      expect(new LayoutModel(text).exportScenario()).toEqual(JSON.parse(text));
      // The editor finds no errors in a valid scenario.
      expect(errors(m)).toEqual([]);
    });
  }
  it('an edit and its undo give back an equal scenario, for every node of an example', () => {
    const spec = read('examples/scenarios/distribution-centre.json');
    const m = new LayoutModel(spec);
    for (const n of spec.nodes) {
      m.move(n.id, [1.5, -2]);
      m.rotate(n.id, 30);
    }
    expect(m.exportScenario()).not.toEqual(spec);
    while (m.undo());
    expect(m.exportScenario()).toEqual(spec);
  });
  it('the export is a copy: changing it does not change the model', () => {
    const m = new LayoutModel(emptyLayout());
    const out = m.exportScenario();
    out.nodes.pop();
    expect(m.scenario.nodes).toHaveLength(3);
  });
  it('refuses what is not a scenario, naming the problem', () => {
    expect(() => new LayoutModel(42)).toThrow(/a scenario must be an object/);
    expect(() => new LayoutModel({ version: 1 })).toThrow(/no list of nodes/);
    expect(() => new LayoutModel({ version: 1, nodes: [{ type: 'sink' }] })).toThrow(/nodes\[0\] must be an object with a type and an id/);
    expect(() => new LayoutModel('{ nope')).toThrow(/not valid JSON/);
    expect(() => new LayoutModel(emptyLayout(), { grid: 0 })).toThrow(/grid must be a number > 0, got 0/);
    expect(() => new LayoutModel(emptyLayout(), { snap: 'yes' as unknown as boolean })).toThrow(/snap must be true or false/);
  });
});

describe('edits', () => {
  it('never change the scenario they are given', () => {
    const spec = deepFreeze(read('docs/cookbook/spur-station.json'));
    const edits: Edit[] = [
      { op: 'move', id: 'main1', by: [1, 1] },
      { op: 'rotate', id: 'pack', degrees: 90 },
      { op: 'set', id: 'pack', key: 'capacity', value: 2 },
      { op: 'set', id: 'pack', key: 'id', value: 'packing' },
      { op: 'moveEnd', id: 'spur', end: 'end', to: [12, 3] },
      { op: 'connect', from: 'main2', to: 'spur' },
      { op: 'disconnect', from: 'main1', to: 'spur' },
      { op: 'remove', id: 'main2' },
      { op: 'extend', id: 'main1', segment: { straight: 1 } },
      { op: 'add', node: { type: 'sink', id: 'new' } },
      { op: 'scenario', key: 'name', value: 'Changed' },
    ];
    let s = spec;
    for (const e of edits) s = applyEdit(s, e);
    expect(s).not.toBe(spec);
  });
  it('share the nodes they do not touch', () => {
    const spec = read('docs/cookbook/spur-station.json');
    const out = applyEdit(spec, { op: 'move', id: 'pack', by: [1, 0] });
    expect(out.nodes[0]).toBe(spec.nodes[0]);
    expect(out.nodes[4]).not.toBe(spec.nodes[4]);
  });
  it('name what is wrong with a bad edit', () => {
    const spec = emptyLayout();
    expect(() => applyEdit(spec, { op: 'nope' } as unknown as Edit)).toThrow(/an edit is \{ op:/);
    expect(() => applyEdit(spec, { op: 'move', id: 'zzz', by: [1, 1] })).toThrow('move: no node "zzz" in the scenario');
    expect(() => applyEdit(spec, { op: 'move', id: 'in', by: [1] as unknown as [number, number] })).toThrow(/by must be \[dx, dz\]/);
    expect(() => applyEdit(spec, { op: 'add', node: { type: 'sink', id: 'out' } })).toThrow('add: id "out" is already used');
    expect(() => applyEdit(spec, { op: 'set', id: 'out', key: 'type', value: 'track' })).toThrow(/type can't change/);
    expect(() => applyEdit(spec, { op: 'set', id: 'out', key: 'id', value: 'in' })).toThrow('set id: "in" is already used');
    expect(() => applyEdit(spec, { op: 'set', id: 'out', key: 'id', value: 'a/b' })).toThrow(/has a "\/"/);
    expect(() => applyEdit(spec, { op: 'moveEnd', id: 'out', end: 'end', to: [0, 0] })).toThrow(/only a track's ends/);
    expect(() => applyEdit(spec, { op: 'connect', from: 'track-1', to: 'track-1' })).toThrow(/can't lead into itself/);
    expect(() => applyEdit(spec, { op: 'connect', from: 'track-1', to: 'ghost' })).toThrow('connect: no node "ghost"');
    expect(() => applyEdit(spec, { op: 'scenario', key: 'nodes', value: [] })).toThrow(/can't be set/);
  });
  it('move every point of a track, a fleet and a crew, and keep heights', () => {
    const m = new LayoutModel(read('docs/cookbook/loop.json'));
    m.move('loop-b', [1, -1]);
    const t = track(m, 'loop-b');
    expect(t.path.start).toEqual([16, 0.8, -1]);
    expect(t.path.segments).toEqual([{ to: [21, 0.8, -1] }, { to: [21, 0.8, 3] }, { to: [6, 0.8, 3] }, { to: [6, 0.8, -1] }]);
    const f = new LayoutModel(read('docs/cookbook/amr-fleet.json'));
    const fleet = f.scenario.nodes.find((n) => n.type === 'fleet')!;
    const before = structuredClone(fleet.type === 'fleet' ? fleet.waypoints : {});
    f.move(fleet.id, [2, 3]);
    const after = (f.node(fleet.id) as typeof fleet & { waypoints: Record<string, number[]> }).waypoints;
    for (const [k, p] of Object.entries(before)) expect(after[k]).toEqual([p[0]! + 2, p[1], p[2]! + 3]);
  });
  it('turn a node about its own point; four quarter turns go back to the start', () => {
    const spec = read('docs/cookbook/spur-station.json');
    const m = new LayoutModel(spec);
    m.rotate('pack', 90);
    expect((m.node('pack') as StationSpec).yaw).toBe(180);
    expect((m.node('pack') as StationSpec).position).toEqual([11, 0.8, 3.6]);
    for (let i = 0; i < 3; i++) m.rotate('pack', 90);
    expect(m.node('pack')).toEqual(spec.nodes[4]);
    // A track turns about its start: a 10 m run along +x turned 90° runs along +z.
    m.rotate('main1', 90);
    expect(tracePath(track(m, 'main1').path)!.end).toEqual([0, 10]);
    for (let i = 0; i < 3; i++) m.rotate('main1', 90);
    expect(m.node('main1')).toEqual(spec.nodes[1]);
    // A relative track (start, heading, straight, arc) turns too.
    const r = new LayoutModel({ version: 1, nodes: [{ type: 'track', id: 't', path: { start: [0, 0.8, 0], segments: [{ straight: 4 }, { arc: [1, 90] }] } }] });
    r.rotate('t', 90);
    expect(track(r, 't').path.heading).toBe(90);
    const end = tracePath(track(r, 't').path)!.end;
    expect(end[0]).toBeCloseTo(-1, 6);
    expect(end[1]).toBeCloseTo(5, 6);
  });
  it('rename a node everywhere it is named', () => {
    const m = new LayoutModel(read('examples/scenarios/goods-to-person-failures.json'));
    m.setField('pick2', 'id', 'pick-two');
    const s = m.scenario;
    const json = JSON.stringify(s);
    expect(json).not.toMatch(/"pick2"/);
    expect(s.failures!.some((f) => f.target === 'pick-two')).toBe(true);
    expect(s.kpis!.some((k) => k.utilisation === 'pick-two')).toBe(true);
    expect(s.demand![0]!.release.to).toContain('pick-two');
    m.setField('aisle', 'id', 'store');
    expect(m.scenario.failures!.map((f) => f.target)).toContain('store/lift/0');
    expect(m.scenario.kpis!.map((k) => k.utilisation)).toContain('store/lift/0');
    expect(validateScenario(m.scenario)).toEqual([]);
    const d = new LayoutModel(read('examples/scenarios/distribution-centre.json'));
    d.setField('sorter', 'id', 'loop');
    expect(d.scenario.kpis!.map((k) => k.rate ?? k.count)).toContain('loop.sorted');
    expect(validateScenario(d.scenario)).toEqual([]);
  });
  it('a renamed selection stays selected', () => {
    const m = new LayoutModel(emptyLayout());
    m.select('out');
    m.setField('out', 'id', 'done');
    expect(m.selection).toBe('done');
    m.undo();
    expect(m.selection).toBe('out');
  });
  it('delete a node and what refers to it; the rest still validates', () => {
    const m = new LayoutModel(read('docs/cookbook/loop.json'));
    m.remove('pack');
    expect(m.node('pack')).toBeUndefined();
    expect(track(m, 'spur').exits).toBeUndefined();
    expect(JSON.stringify(m.scenario)).not.toMatch(/"pack"/);
    expect(errors(m)).toEqual([]);
    // A track takes the sources that feed it with it.
    m.remove('infeed');
    expect(m.node('in')).toBeUndefined();
    expect(track(m, 'loop-a')).toBeDefined();
    // Failures and KPIs on a removed node go too.
    const g = new LayoutModel(read('examples/scenarios/goods-to-person-failures.json'));
    g.remove('pick2');
    expect(g.scenario.failures!.map((f) => f.target)).not.toContain('pick2');
    expect(g.scenario.kpis!.map((k) => k.utilisation)).not.toContain('pick2');
  });
  it('a node id with a "." keeps its counter KPIs: renamed, removed, and not mixed up with a shorter id', () => {
    const s: ScenarioSpec = {
      ...emptyLayout(),
      nodes: emptyLayout().nodes.map((n) => (n.id === 'out' ? { ...n, id: 'line.1' } : n.type === 'track' ? { ...n, exits: ['line.1'] } : n)),
      kpis: [{ name: 'Done', count: 'line.1.received' }, { name: 'In', count: 'in.created' }, { name: 'Orders', count: 'orders.completed' }],
    };
    expect(validateScenario(s)).toEqual([]);
    const renamed = applyEdit(s, { op: 'set', id: 'line.1', key: 'id', value: 'done' });
    expect(renamed.kpis!.map((k) => k.count)).toEqual(['done.received', 'in.created', 'orders.completed']);
    expect(applyEdit(s, { op: 'remove', id: 'line.1' }).kpis!.map((k) => k.count)).toEqual(['in.created', 'orders.completed']);
    // "line" and "line.1" both nodes: renaming "line" leaves "line.1.received" alone.
    const both: ScenarioSpec = { ...s, nodes: [...s.nodes, { type: 'sink', id: 'line', position: [20, 0.8, 0] }] };
    expect(applyEdit(both, { op: 'set', id: 'line', key: 'id', value: 'other' }).kpis!.map((k) => k.count)).toContain('line.1.received');
  });
  it('removing a track takes the sources feeding it, and their failures and KPIs', () => {
    const s: ScenarioSpec = { ...emptyLayout(), kpis: [{ name: 'In', count: 'in.created' }, { name: 'Out', count: 'out.received' }] };
    const out = applyEdit(s, { op: 'remove', id: 'track-1' });
    expect(out.nodes.map((n) => n.id)).toEqual(['out']);
    expect(out.kpis!.map((k) => k.count)).toEqual(['out.received']);
    expect(validateScenario(out)).toEqual([]);
  });
  it('duplicate with fresh ids, offset, without a track’s exits', () => {
    const m = new LayoutModel(read('docs/cookbook/spur-station.json'));
    const id = m.duplicate('pack');
    expect(id).toBe('pack-1');
    expect(m.selection).toBe('pack-1');
    expect((m.node(id) as StationSpec).position).toEqual([12, 0.8, 4.6]);
    const t = m.duplicate('main1');
    expect(track(m, t).exits).toBeUndefined();
    const d = new LayoutModel(read('examples/scenarios/distribution-centre.json'));
    d.duplicate('sorter');
    expect(errors(d)).toEqual([]);
  });
});

describe('palette', () => {
  it('places every kind of equipment as a node that validates and builds', () => {
    const m = new LayoutModel(emptyLayout());
    let x = 0;
    for (const kind of PALETTE_KINDS) {
      x += 12;
      const id = kind === 'source' ? m.place(kind, [0, 0]) : m.place(kind, [x, 20]);
      expect(m.node(id)?.type).toBe(kind);
      expect(m.selection).toBe(id);
    }
    expect(errors(m, true)).toEqual([]);
    expect(validateScenario(m.exportScenario())).toEqual([]);
  });
  it('refuses a place outside the plant, before anything changes', () => {
    const m = new LayoutModel(emptyLayout());
    const before = JSON.stringify(m.exportScenario());
    expect(() => m.place('sink', [1e12, 0])).toThrow(/^place: a point must be within ±100000 m/);
    expect(() => new TrackDraft(m, [0, -2e5])).toThrow(/^TrackDraft: a point must be within ±100000 m/);
    expect(() => new TrackDraft(m, [0, 0]).add([3e5, 0])).toThrow(/^TrackDraft\.add: a point must be within/);
    expect(JSON.stringify(m.exportScenario())).toBe(before);
    expect(m.place('sink', [99_990, 0])).toBeTruthy();
  });
  it('a source must be dropped on a track', () => {
    const m = new LayoutModel(emptyLayout());
    expect(() => m.place('source', [50, 50])).toThrow(/drop it on the start of a track/);
    // With a track selected, it feeds that track.
    m.select('track-1');
    const id = m.place('source', [50, 50]);
    expect(m.node(id)).toMatchObject({ output: 'track-1' });
  });
  it('a station or sink dropped on a track end joins it', () => {
    const m = new LayoutModel(emptyLayout());
    m.remove('out');
    const s = m.place('station', [6.2, 0.1]);
    expect(track(m, 'track-1').exits).toEqual([s]);
    expect((m.node(s) as StationSpec).position).toEqual([6.6, 0.8, 0]);
    // A station dropped on a track's start feeds it.
    const id = m.drawTrack([20, 0], [{ to: [26, 0] }]);
    const feeder = m.place('station', [19.8, 0.2]);
    expect(m.node(feeder)).toMatchObject({ output: id, position: [19.4, 0.8, 0] });
  });
});

describe('snapping', () => {
  it('snaps to the grid, at the size set, or not at all', () => {
    const m = new LayoutModel(emptyLayout());
    expect(m.snapPoint([1.26, -0.74]).point).toEqual([1.5, -0.5]);
    m.grid = 1;
    expect(m.snapPoint([1.26, -0.74]).point).toEqual([1, -1]);
    m.grid = 0.25;
    expect(m.snapPoint([1.26, -0.74]).point).toEqual([1.25, -0.75]);
    m.snap = false;
    expect(m.snapPoint([1.26, -0.74])).toEqual({ point: [1.26, -0.74], target: null, grid: false });
    expect(() => (m.grid = -1)).toThrow(/grid must be a number > 0/);
    expect(() => m.snapPoint([Number.NaN, 0])).toThrow(/a point is \[x, z\]/);
  });
  it('an end near a port snaps onto it, before the grid; a node’s own ports are left out', () => {
    const m = new LayoutModel(emptyLayout());
    const s = m.snapTo([6.3, 0.2], { ports: ['end'] });
    expect(s.target).toMatchObject({ id: 'track-1', port: 'end' });
    expect(s.point).toEqual([6, 0]);
    expect(m.snapTo([6.3, 0.2], { ports: ['end'], exclude: 'track-1' }).target).toBeNull();
    // Too far away: the grid.
    expect(m.snapTo([7.3, 0.2], { ports: ['end'] })).toMatchObject({ target: null, grid: true, point: [7.5, 0] });
  });
});

describe('connections', () => {
  it('a track drawn from the end of another continues it, and makes a divert there', () => {
    const m = new LayoutModel(emptyLayout());
    const id = m.drawTrack([6.1, 0.1], [{ to: [8, 2], arc: true }]);
    // Leaves along the end's heading (+x) and turns 90° to the right side (+z).
    const t = track(m, id);
    expect(t.path.start).toEqual([6, 0.8, 0]);
    expect(t.path.segments).toEqual([{ arc: [2, 90] }]);
    expect(track(m, 'track-1').exits).toEqual(['out', id]);
    const j = m.junctions();
    expect(j).toEqual([{ kind: 'divert', id: 'track-1', ids: ['out', id], at: [6, 0] }]);
    expect(m.history.at(-1)).toMatchObject({ label: `Draw ${id}` });
    expect(m.history).toHaveLength(1);
  });
  it('a track drawn onto another’s start leads into it; two make a merge', () => {
    const m = new LayoutModel(emptyLayout());
    const a = m.drawTrack([-6, 4], [{ to: [-1, 4] }, { to: [-0.1, 0.2] }]);
    expect(track(m, a).exits).toEqual(['track-1']);
    const last = track(m, a).path.segments.at(-1)!;
    expect(last).toEqual({ to: [0, 0.8, 0] });
    expect(m.junctions()).toEqual([{ kind: 'merge', id: 'track-1', ids: ['in', a], at: [0, 0] }]);
    expect(errors(m, true)).toEqual([]);
  });
  it('dragging an end onto another’s start joins them, as one undo step', () => {
    const m = new LayoutModel(emptyLayout());
    const b = m.drawTrack([10, 3], [{ to: [16, 3] }]);
    m.begin('drag');
    m.dragEnd('track-1', 'end', [8, 1]);
    expect(track(m, 'track-1').exits).toEqual(['out']);
    const s = m.dragEnd('track-1', 'end', [9.7, 2.8]);
    m.commit();
    expect(s.target).toMatchObject({ id: b, port: 'start' });
    expect(track(m, 'track-1').exits).toEqual(['out', b]);
    expect(tracePath(track(m, 'track-1').path)!.end).toEqual([10, 3]);
    expect(m.history.at(-1)!.label).toBe('drag');
    m.undo();
    expect(track(m, 'track-1')).toEqual(emptyLayout().nodes[1]);
    // The start of a track dragged onto another's end: the other leads into it.
    m.dragEnd(b, 'start', [6.2, -0.2]);
    expect(track(m, 'track-1').exits).toEqual(['out', b]);
    expect(track(m, b).path.start).toEqual([6, 0.8, 0]);
    expect(tracePath(track(m, b).path)!.end).toEqual([16, 3]);
  });
  it('only where an end is dropped joins: passing over a port on the way joins nothing', () => {
    const m = new LayoutModel(emptyLayout());
    const b = m.drawTrack([10, 4], [{ to: [14, 4] }]);
    m.begin('drag');
    m.dragEnd('track-1', 'end', [9.9, 3.9]);
    expect(track(m, 'track-1').exits).toEqual(['out', b]);
    m.dragEnd('track-1', 'end', [8, 6]);
    m.commit();
    expect(track(m, 'track-1').exits).toEqual(['out']);
    expect(m.connections().filter((c) => c.to === b)).toEqual([]);
    // Over, off and back on: joined once.
    m.begin('drag');
    m.dragEnd('track-1', 'end', [9.9, 3.9]);
    m.dragEnd('track-1', 'end', [8, 6]);
    m.dragEnd('track-1', 'end', [10.1, 4.1]);
    m.commit();
    expect(track(m, 'track-1').exits).toEqual(['out', b]);
    // A start dragged over a station's out and off it leaves the station's output as it was.
    const st = m.place('station', [2, 8]);
    const before = (m.node(st) as StationSpec).output;
    const out = m.ports().find((p) => p.id === st && p.port === 'out')!.at;
    m.begin('drag');
    m.dragEnd(b, 'start', out);
    expect((m.node(st) as StationSpec).output).toBe(b);
    m.dragEnd(b, 'start', [20, 20]);
    m.commit();
    expect((m.node(st) as StationSpec).output).toBe(before);
    // The history still replays.
    let s = emptyLayout();
    for (const h of m.history) for (const e of h.edits) s = applyEdit(s, e);
    expect(s).toEqual(m.scenario);
  });
  it('moving a start leaves the rest of the track where it was, arcs and all', () => {
    const path = (segments: TrackSpec['path']['segments'], heading = 0) => ({ ...emptyLayout(), nodes: [{ type: 'source', id: 'in', output: 't', interval: 10 }, { type: 'track', id: 't', speed: 1, exits: ['out'], path: { start: [0, 0.8, 0], heading, segments } }, { type: 'sink', id: 'out' }] }) as ScenarioSpec;
    const points = (s: ScenarioSpec) => {
      const p = (s.nodes[1] as TrackSpec).path;
      return Array.from({ length: p.segments.length }, (_, k) => pathStateAfter(p, k + 1));
    };
    const cases: [TrackSpec['path']['segments'], [number, number], number?][] = [
      [[{ straight: 4 }, { arc: [2, 90] }, { straight: 3 }], [0, 2]],
      [[{ straight: 4 }, { arc: [2, 90] }, { straight: 3 }], [1, 0]],
      [[{ straight: 4 }, { arc: [2, 90] }, { straight: 3 }], [-2, -1]],
      [[{ arc: [2, 90] }, { straight: 3 }], [1, 0]],
      [[{ arc: [2, 90] }, { straight: 3 }], [-1, 1], 30],
      [[{ straight: 4 }, { straight: 3 }], [6, 1]],
      [[{ straight: 4 }, { straight: 3 }], [6, 0]],
      [[{ to: [4, 0.8, 2] }, { arc: [3, -45] }], [0, 3]],
      [[{ climb: [4, 1] }, { straight: 2 }], [0, 1]],
      [[{ arc: [2, 90] }], [1, 0]],
    ];
    for (const [segs, to, heading] of cases) {
      const s = path(segs, heading);
      const out = applyEdit(s, { op: 'moveEnd', id: 't', end: 'start', to });
      const p = (out.nodes[1] as TrackSpec).path;
      expect(p.start).toEqual([to[0], 0.8, to[1]]);
      const [a, b] = [points(s), points(out)];
      // Every point after the first segment is where it was, and so is the heading wherever a relative segment, or the track's end, follows.
      for (let k = 0; k < a.length; k++) {
        for (let j = 0; j < 3; j++) expect(b[k]!.at[j]).toBeCloseTo(a[k]!.at[j]!, 4);
        const next = p.segments[k + 1];
        if (a.length > 1 && (next ? !('to' in next) : true)) expect(Math.cos(((b[k]!.heading - a[k]!.heading) * Math.PI) / 180)).toBeCloseTo(1, 6);
      }
      expect(validateScenario(out)).toEqual([]);
    }
    // Shortening a first straight along its line keeps it a straight.
    const short = applyEdit(path([{ straight: 4 }, { arc: [2, 90] }]), { op: 'moveEnd', id: 't', end: 'start', to: [1, 0] });
    expect((short.nodes[1] as TrackSpec).path.segments[0]).toEqual({ straight: 3 });
  });
  it('a straight end dragged along its line stays a straight', () => {
    const m = new LayoutModel(emptyLayout());
    m.dragEnd('track-1', 'end', [9, 0]);
    expect(track(m, 'track-1').path.segments).toEqual([{ straight: 9 }]);
    m.dragEnd('track-1', 'end', [9, 2]);
    expect(track(m, 'track-1').path.segments).toEqual([{ to: [9, 0.8, 2] }]);
  });
  it('lists connections, and connect and disconnect them', () => {
    const m = new LayoutModel(read('docs/cookbook/spur-station.json'));
    expect(m.connections()).toContainEqual({ from: 'main1', to: 'spur', via: 'exits' });
    expect(m.connections()).toContainEqual({ from: 'pack', to: 'packed', via: 'output' });
    expect(m.connections()).toContainEqual({ from: 'in', to: 'main1', via: 'output' });
    m.disconnect('main1', 'spur');
    expect(track(m, 'main1').exits).toEqual(['main2']);
    m.connect('main1', 'spur');
    expect(track(m, 'main1').exits).toEqual(['main2', 'spur']);
    m.connect('pack', 'ship');
    expect((m.node('pack') as StationSpec).output).toBe('ship');
    expect(() => m.connect('ship', 'pack')).toThrow(/a sink \("ship"\) has no single output/);
  });
  it('points the layout warnings at the track: unjoined ends, leading nowhere', () => {
    const m = new LayoutModel(emptyLayout());
    const id = m.drawTrack([20, 0], [{ to: [25, 0] }]);
    const w = m.issuesFor(id).map((i) => i.message);
    expect(w).toContainEqual(expect.stringMatching(/leads nowhere/));
    expect(w).toContainEqual(expect.stringMatching(/nothing leads into it/));
    // Moved so it ends where another starts, without being joined.
    m.apply({ op: 'moveEnd', id, end: 'end', to: [0, 0] });
    expect(m.issuesFor(id).map((i) => i.message)).toContainEqual(expect.stringMatching(/ends where "track-1" starts but does not lead into it/));
    expect(m.issuesFor(id).every((i) => i.severity === 'warning')).toBe(true);
  });
});

describe('undo and redo', () => {
  it('undo every step back to the start, redo them all again', () => {
    const spec = read('docs/cookbook/spur-station.json');
    const m = new LayoutModel(spec);
    const states: ScenarioSpec[] = [m.scenario];
    m.move('pack', [1, 0]);
    states.push(m.scenario);
    m.rotate('main2', 45);
    states.push(m.scenario);
    m.setField('pack', 'capacity', 3);
    states.push(m.scenario);
    m.place('sink', [40, 40]);
    states.push(m.scenario);
    m.remove('spur');
    states.push(m.scenario);
    expect(m.history.map((h) => h.label)).toEqual(['Move pack', 'Turn main2', 'Set pack.capacity', 'Add sink-1', 'Delete spur']);
    for (let i = states.length - 2; i >= 0; i--) {
      expect(m.undo()).toBe(true);
      expect(m.scenario).toEqual(states[i]);
    }
    expect(m.undo()).toBe(false);
    expect(m.canUndo).toBe(false);
    expect(m.exportScenario()).toEqual(spec);
    for (let i = 1; i < states.length; i++) {
      expect(m.redo()).toBe(true);
      expect(m.scenario).toEqual(states[i]);
    }
    expect(m.redo()).toBe(false);
  });
  it('a new change after undo drops the redo steps', () => {
    const m = new LayoutModel(emptyLayout());
    m.move('out', [1, 0]);
    m.undo();
    expect(m.canRedo).toBe(true);
    m.move('out', [0, 1]);
    expect(m.canRedo).toBe(false);
  });
  it('the history replays: its edits on the loaded scenario give the current one', () => {
    const spec = read('docs/cookbook/merge.json');
    const m = new LayoutModel(spec);
    m.move(spec.nodes[1]!.id, [0.5, 0.5]);
    m.drawTrack([30, 5], [{ to: [35, 5] }, { to: [35, 10] }]);
    m.setField(spec.nodes[1]!.id, 'id', 'renamed');
    let s = spec;
    for (const h of m.history) for (const e of h.edits) s = applyEdit(s, e);
    expect(s).toEqual(m.scenario);
  });
  it('a gesture is one step; cancel goes back; undo during a gesture cancels it', () => {
    const m = new LayoutModel(emptyLayout());
    const start = m.scenario;
    m.begin('Drag out');
    for (let i = 0; i < 10; i++) m.move('out', [0.1, 0]);
    m.commit();
    expect(m.history).toHaveLength(1);
    expect(m.history[0]!.edits).toHaveLength(10);
    m.undo();
    expect(m.scenario).toBe(start);
    m.begin('Drag out');
    m.move('out', [5, 0]);
    m.cancel();
    expect(m.scenario).toBe(start);
    expect(m.history).toHaveLength(0);
    m.begin('Drag out');
    m.move('out', [5, 0]);
    expect(m.undo()).toBe(true);
    expect(m.scenario).toBe(start);
    // A gesture that changes nothing records nothing.
    m.begin('Nothing');
    m.commit();
    expect(m.history).toHaveLength(0);
  });
  it('an edit that throws changes nothing, even inside a list', () => {
    const m = new LayoutModel(emptyLayout());
    const before = m.scenario;
    expect(() => m.apply([{ op: 'move', id: 'out', by: [1, 0] }, { op: 'move', id: 'ghost', by: [1, 0] }])).toThrow(/no node "ghost"/);
    expect(m.scenario).toBe(before);
    expect(m.history).toHaveLength(0);
  });
  it('tells listeners of every change, and keeps at most historyLimit steps', () => {
    const m = new LayoutModel(emptyLayout(), { historyLimit: 3 });
    let n = 0;
    const off = m.on('change', () => n++);
    for (let i = 0; i < 5; i++) m.move('out', [1, 0]);
    m.select('out');
    expect(n).toBe(6);
    off();
    m.move('out', [1, 0]);
    expect(n).toBe(6);
    expect(m.history).toHaveLength(3);
  });
});

describe('validation messages', () => {
  it('point at the item and the field', () => {
    const m = new LayoutModel(read('docs/cookbook/spur-station.json'));
    m.setField('pack', 'processTime', parseField({ key: 'processTime', kind: 'json', required: true }, 'soon'));
    m.setField('main1', 'exits', ['spur', 'nowhere']);
    m.setField('main2', 'speed', -1);
    const by = (id: string) => m.issuesFor(id).filter((i) => i.severity === 'error');
    expect(by('pack')).toEqual([expect.objectContaining({ id: 'pack', field: 'processTime', path: 'nodes[4].processTime' })]);
    expect(by('main1')).toEqual([expect.objectContaining({ id: 'main1', field: 'exits', message: expect.stringMatching(/unknown node "nowhere"/) })]);
    expect(by('main2')).toEqual([expect.objectContaining({ id: 'main2', field: 'speed' })]);
    m.undo();
    m.undo();
    m.undo();
    expect(errors(m, true)).toEqual([]);
  });
  it('too many sorter carriers for the loop: found without building (since 1.0.1), tied to the sorter', () => {
    const m = new LayoutModel(emptyLayout());
    const id = m.place('sorter', [0, 20]);
    m.setField(id, 'carriers', 500);
    for (const built of [errors(m), errors(m, true)]) {
      expect(built).toHaveLength(1);
      expect(built[0]).toEqual(expect.objectContaining({ id, field: 'carriers', message: expect.stringMatching(/500 carriers on a 25\.4 m loop/) }));
    }
  });
  it('scenario-level problems have no item', () => {
    const m = new LayoutModel(emptyLayout());
    m.apply({ op: 'scenario', key: 'seed', value: -1 });
    expect(m.issues()).toContainEqual(expect.objectContaining({ path: '$.seed', id: null }));
  });
});

describe('export', () => {
  it('a line built in the editor validates and runs', () => {
    const m = new LayoutModel({ version: 1, name: 'Built by hand', seed: 3, nodes: [] });
    const a = m.drawTrack([0, 0], [{ to: [8, 0] }]);
    m.select(a);
    m.place('source', [0, 0]);
    const b = m.drawTrack([8, 0], [{ to: [10, 0] }, { to: [12, 2], arc: true }, { to: [12, 6] }]);
    const st = m.place('station', [12, 6.2]);
    expect(track(m, b).exits).toEqual([st]);
    // Drawn from the station's out side: the station feeds it.
    const out = m.drawTrack([12, 7.4], [{ to: [12, 12] }]);
    expect(m.node(st)).toMatchObject({ output: out, yaw: 90, position: [12, 0.8, 6.6] });
    m.place('sink', [12, 12.2]);
    const spec = m.exportScenario();
    expect(validateScenario(spec)).toEqual([]);
    expect(m.issues({ build: true })).toEqual([]);
    const { sim } = runScenario(spec, { duration: 600 });
    expect(sim.metrics.snapshot()[`${spec.nodes.find((n) => n.type === 'sink')!.id}.consumed`]).toBeGreaterThan(10);
  });
});

describe('fields from the schema', () => {
  it('give kinds, choices, limits and references', () => {
    const m = new LayoutModel(read('docs/cookbook/spur-station.json'));
    const f = Object.fromEntries(m.fields('pack').map((x) => [x.key, x]));
    expect(f.type).toBeUndefined();
    expect(f.id).toMatchObject({ kind: 'text', required: true });
    expect(f.position).toMatchObject({ kind: 'point', required: true });
    expect(f.processTime).toMatchObject({ kind: 'json', required: true });
    expect(f.capacity).toMatchObject({ kind: 'integer', min: 1, required: false });
    expect(f.operator).toMatchObject({ kind: 'choice', options: ['human', 'none'] });
    expect(f.output!.kind).toBe('ref');
    expect(f.output!.options).toEqual(expect.arrayContaining(['main1', 'spur', 'ship', 'packed']));
    expect(f.output!.options).not.toContain('pack');
    const t = Object.fromEntries(m.fields('main1').map((x) => [x.key, x]));
    expect(t.exits).toMatchObject({ kind: 'refs' });
    expect(t.speed).toMatchObject({ kind: 'number', min: 0, minExclusive: true });
    expect(t.curveSpacing).toMatchObject({ kind: 'boolean' });
    expect(t.style!.description ?? '').toBe('');
    expect(t.supports!.description).toMatch(/held up/);
  });
  it('turn text into values and back', () => {
    const num = { key: 'speed', kind: 'number', required: false } as const;
    expect(parseField(num, '1.5')).toBe(1.5);
    expect(parseField(num, '')).toBeUndefined();
    expect(parseField(num, 'fast')).toBe('fast');
    const json = { key: 'processTime', kind: 'json', required: true } as const;
    expect(parseField(json, '{"exp": 30}')).toEqual({ exp: 30 });
    expect(fieldText(json, { exp: 30 })).toBe('{"exp":30}');
    expect(fieldText({ key: 'x', kind: 'boolean', required: false }, false)).toBe('false');
    expect(parseField({ key: 'x', kind: 'boolean', required: false }, 'true')).toBe(true);
  });
});

describe('geometry', () => {
  it('finds the arc through a point', () => {
    const [r, deg] = arcThrough([0, 0], 0, [1, 1])!;
    expect(r).toBeCloseTo(1, 9);
    expect(deg).toBeCloseTo(90, 9);
    const [r2, deg2] = arcThrough([0, 0], 0, [1, -1])!;
    expect(r2).toBeCloseTo(1, 9);
    expect(deg2).toBeCloseTo(-90, 9);
    expect(arcThrough([0, 0], 0, [5, 0])).toBeNull();
  });
  it('a draft starts free with a heading and a straight, and can take back a run', () => {
    const m = new LayoutModel(emptyLayout());
    const d = new TrackDraft(m, [0.1, 10.1]);
    expect(d.start).toEqual([0, 10]);
    d.add([0, 14]);
    expect(d.path()).toEqual({ start: [0, 0.8, 10], heading: 90, segments: [{ straight: 4 }] });
    d.add([0, 18]);
    expect(d.segments).toEqual([{ straight: 4 }, { straight: 4 }]);
    d.add([2, 20], 'arc');
    expect(d.segments[2]).toEqual({ arc: [2, -90] });
    d.undo();
    expect(d.end).toEqual([0, 18]);
    expect(new TrackDraft(m, [50, 50]).finish()).toBeNull();
  });
  it('picks track ends before bodies, and the topmost node', () => {
    const m = new LayoutModel(read('docs/cookbook/spur-station.json'));
    expect(m.hitTest([10, 0])).toEqual({ id: 'spur', part: 'start' });
    expect(m.hitTest([5, 0.1])).toEqual({ id: 'main1', part: 'body' });
    expect(m.hitTest([11, 3.6])).toEqual({ id: 'pack', part: 'body' });
    expect(m.hitTest([50, 50])).toBeNull();
    expect(m.bounds()).toEqual([-0.8, 0, 20.6, 4.1]);
  });
  it('a viewport maps floor and screen both ways, and zooms about the pointer', () => {
    const v = new Viewport();
    v.resize(800, 600);
    v.centre = [10, 5];
    v.scale = 20;
    expect(v.toScreen([10, 5])).toEqual([400, 300]);
    expect(v.toScreen([11, 6])).toEqual([420, 320]);
    expect(v.toWorld(420, 320)).toEqual([11, 6]);
    const under = v.toWorld(100, 100);
    v.zoomAt(100, 100, 2);
    expect(v.scale).toBe(40);
    const after = v.toWorld(100, 100);
    expect(after[0]).toBeCloseTo(under[0], 9);
    expect(after[1]).toBeCloseTo(under[1], 9);
    const c = v.centre[0];
    v.pan(40, 0);
    expect(v.centre[0]).toBeCloseTo(c - 1, 9);
    v.fit([0, 0, 20, 10], 0);
    expect(v.centre).toEqual([10, 5]);
    expect(v.scale).toBe(40);
    expect(() => v.zoomAt(0, 0, 0)).toThrow(/factor must be a number > 0/);
  });
});
