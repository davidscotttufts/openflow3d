import { describe, expect, it } from 'vitest';
import { Simulation, Track, buildScenario, connectMqtt, failures, mqttConnect } from '../src/core/index.js';
import { ShadowTwin, forecast } from '../src/data/index.js';
import {
  CONTROLLER_LIMITS,
  ControllerReplay,
  LiveConveyor,
  type ControllerMap,
  checkControllerMessage,
  controllerMapJsonSchema,
  controllerStatesJsonSchema,
  parseControllerRecording,
  validateControllerMap,
} from '../src/live/index.js';

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (f: string): string => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const SPEC = JSON.parse(read('examples/live/parcel-hub.json'));
const MAP: ControllerMap = JSON.parse(read('examples/live/parcel-hub-map.json'));
const STREAM = read('examples/live/parcel-hub-stream.jsonl');
const NO_SOURCES = { ...SPEC, nodes: SPEC.nodes.filter((n: { type: string }) => n.type !== 'source') };

/** The example parcel hub: induct → main → (spur → pack station) or (main2 → ship). */
function hub(opts: { sources?: boolean; seed?: number } = {}) {
  const sim = new Simulation({ seed: opts.seed ?? 1 });
  buildScenario(sim, opts.sources ? SPEC : NO_SOURCES);
  return sim;
}
const track = (sim: Simulation, id: string) => sim.node(id) as Track;

/** Messages from one source with rising seq. */
function gateway(source = 'plc-a') {
  let seq = 0;
  return (body: Record<string, unknown>) => ({ source, seq: seq++, t: 1000 + seq, ...body });
}

describe('controller messages', () => {
  it('accepts each kind and refuses what is malformed, naming the problem', () => {
    const env = { source: 'plc', seq: 1, t: 10 };
    for (const m of [
      { ...env, kind: 'state', tag: 'X', state: 'running' },
      { ...env, kind: 'state', node: 'main', state: 3, reason: 'E07' },
      { ...env, kind: 'occupancy', tag: 'X', occupied: true, load: 'P1' },
      { ...env, kind: 'occupancy', node: 'main', at: 2, occupied: false },
      { ...env, kind: 'scan', tag: 'X', load: 42, dest: 'SH' },
      { ...env, kind: 'decision', tag: 'X', load: 'P1', exit: 2 },
      { ...env, kind: 'station', node: 'pack', state: 'working', load: 'P1' },
      { ...env, kind: 'counter', counter: 'ship.consumed', value: 12 },
      { ...env, kind: 'counter', tag: 'X', value: 12, info: { plc: 'b' } },
    ])
      expect(checkControllerMessage(m), JSON.stringify(m)).toBeNull();
    const bad: [unknown, RegExp][] = [
      [null, /must be an object/],
      [[], /must be an object/],
      [{ ...env, kind: 'state', tag: 'X', state: 'running', sate: 1 }, /unknown field "sate"/],
      [{ seq: 1, t: 1, kind: 'state', tag: 'X', state: 1 }, /source must be text/],
      [{ ...env, seq: -1, kind: 'state', tag: 'X', state: 1 }, /seq must be a whole number/],
      [{ ...env, seq: 1.5, kind: 'state', tag: 'X', state: 1 }, /seq must be a whole number/],
      [{ ...env, seq: '2', kind: 'state', tag: 'X', state: 1 }, /seq must be a whole number/],
      [{ ...env, t: Number.NaN, kind: 'state', tag: 'X', state: 1 }, /t must be a finite number/],
      [{ ...env, kind: 'jam', tag: 'X' }, /kind must be one of/],
      [{ ...env, kind: 'state', tag: 'X', node: 'main', state: 1 }, /exactly one of tag, node or counter/],
      [{ ...env, kind: 'state', state: 1 }, /exactly one of tag, node or counter/],
      [{ ...env, kind: 'state', counter: 'c', state: 1 }, /counter is only for kind "counter"/],
      [{ ...env, kind: 'counter', node: 'main', value: 1 }, /names a tag or a counter, not a node/],
      [{ ...env, kind: 'decision', tag: 'X', load: 'P1' }, /needs exit/],
      [{ ...env, kind: 'state', tag: 'X', state: 1, occupied: true }, /takes no occupied/],
      [{ ...env, kind: 'occupancy', tag: 'X', occupied: 'yes' }, /occupied must be true or false/],
      [{ ...env, kind: 'occupancy', tag: 'X', occupied: true, at: -1 }, /at must be a number of metres/],
      [{ ...env, kind: 'counter', tag: 'X', value: Infinity }, /value must be a finite number/],
      [{ ...env, kind: 'state', tag: 'x'.repeat(201), state: 1 }, /tag must be text of 1 to 200/],
      [{ ...env, kind: 'state', tag: 'X', state: 1, reason: 'r'.repeat(501) }, /reason must be text of 1 to 500/],
      [{ ...env, kind: 'state', tag: 'X', state: 1, reason: '' }, /reason must be text of 1 to 500/],
      [{ ...env, kind: 'state', tag: 'X', state: 1, info: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, i])) }, /info may have at most 32 keys/],
    ];
    for (const [m, re] of bad) expect(checkControllerMessage(m), JSON.stringify(m)?.slice(0, 80)).toMatch(re);
  });

  it('the committed JSON Schemas are the generated ones (npm run scenarios)', () => {
    expect(JSON.parse(read('schema/controller-states-v1.json'))).toEqual(JSON.parse(JSON.stringify(controllerStatesJsonSchema)));
    expect(JSON.parse(read('schema/controller-map-v1.json'))).toEqual(JSON.parse(JSON.stringify(controllerMapJsonSchema)));
    // The schema refuses what the checker refuses: an empty reason, on a state and on a station.
    const reasons = JSON.stringify(controllerStatesJsonSchema).match(/"reason":\{[^}]*?"oneOf":\[\{[^}]*\}/g) ?? [];
    expect(reasons.length).toBeGreaterThanOrEqual(2);
    for (const r of reasons) expect(r).toContain('"minLength":1');
  });
});

describe('mapping file', () => {
  it('the example mapping fits the example scenario', () => {
    expect(validateControllerMap(MAP, hub())).toEqual([]);
    expect(validateControllerMap(MAP)).toEqual([]);
  });

  it('names each problem by tag and field', () => {
    const sim = hub();
    const issues = (tags: Record<string, unknown>, more: Record<string, unknown> = {}) => validateControllerMap({ version: 1, tags, ...more }, sim).join('\n');
    expect(issues({ A: { node: 'main', att: 1 } })).toMatch(/tags\["A"\]: unknown key "att"/);
    expect(issues({ A: { node: 'main', at: 12 } })).toMatch(/tags\["A"\]\.at: 12 m is past the end of track "main" \(10 m\)/);
    expect(issues({ A: { node: 'pack', at: 1 } })).toMatch(/"pack" is not a track/);
    expect(issues({ A: { node: 'nowhere' } })).toMatch(/tags\["A"\]\.node: no "nowhere" in the scenario/);
    expect(issues({ A: { node: 'main', exits: { 1: 'ship' } } })).toMatch(/exits\["1"\]: "ship" is not an exit of "main" \(its exits: spur, main2\)/);
    expect(issues({ A: { node: 'main', states: { 1: 'runing' } } })).toMatch(/states\["1"\] must be one of/);
    expect(issues({ A: { node: 'main', counter: 'x' } })).toMatch(/give one of node or counter/);
    expect(issues({ A: { counter: 'x', at: 1 } })).toMatch(/a counter tag takes no at/);
    expect(issues({ A: { node: 'main', zone: 1 } })).toMatch(/zone needs at/);
    expect(issues({}, { destinations: { SH: 'shipping' } })).toMatch(/destinations\["SH"\]: no "shipping"/);
    expect(validateControllerMap({ version: 2, tags: {} }).join()).toMatch(/version must be 1/);
    expect(validateControllerMap({ version: 1, tag: {} }).join()).toMatch(/unknown key "tag"/);
    const many = Object.fromEntries(Array.from({ length: CONTROLLER_LIMITS.tags + 1 }, (_, i) => [`T${i}`, { node: 'main' }]));
    expect(validateControllerMap({ version: 1, tags: many }).join()).toMatch(/10001 tags is more than the 10000/);
    // The constructor refuses a bad mapping, naming the tag.
    expect(() => new LiveConveyor(sim, { id: 'live', map: { version: 1, tags: { 'PLC.PE9': { node: 'main', at: 99 } } } })).toThrow(/LiveConveyor "live": map: tags\["PLC.PE9"\]\.at: 99 m is past the end/);
  });

  it('a tag named like an Object property is just a tag', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const g = gateway();
    for (const tag of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) expect(live.apply(g({ kind: 'state', tag, state: 1 }))).toBe('unknown');
    // A state code like "constructor" is not looked up on the prototype either.
    expect(live.apply(g({ kind: 'state', tag: 'HUB1.CV02.STATE', state: 'constructor' }))).toBe('unknown');
    expect(live.stats.unknown).toBe(5);
  });
});

describe('LiveConveyor options', () => {
  it('checks options when created', () => {
    const sim = hub();
    expect(() => new LiveConveyor(sim, { id: '' })).toThrow(/id must be a non-empty string/);
    expect(() => new LiveConveyor(sim, { id: 'a', mode: 'follow' as never })).toThrow(/mode must be "mirror" or "shadow"/);
    expect(() => new LiveConveyor(sim, { id: 'a', zoneAftr: 5 } as never)).toThrow(/unknown option "zoneAftr" \(did you mean "zoneAfter"\?\)/);
    expect(() => new LiveConveyor(sim, { id: 'a', snap: -1 })).toThrow(/snap must be a number 0 or more/);
    expect(() => new LiveConveyor(sim, { id: 'a', maxSources: 1.5 })).toThrow(/maxSources must be a whole number/);
    expect(() => new LiveConveyor(sim, { id: 'a', load: { lenght: 1 } as never })).toThrow(/unknown key "lenght"/);
    expect(() => new LiveConveyor(sim, { id: 'a', forecast: { every: 60, counters: [], windows: [] } })).toThrow(/for shadow mode/);
    expect(() => new LiveConveyor(sim, { id: 'a', mode: 'shadow', forecast: {} as never })).toThrow(/needs a Forecast/);
    expect(() => new LiveConveyor(sim, { id: 'a', onAlarm: 'x' as never })).toThrow(/onAlarm must be a function/);
    new LiveConveyor(sim, { id: 'b' });
    expect(() => new LiveConveyor(sim, { id: 'b' })).toThrow(/Duplicate node id "b"/);
  });
});

describe('LiveConveyor: each kind of message (mirror)', () => {
  it('equipment states: faulted is down with its reason, stopped stands still, running is up again', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const g = gateway();
    const f = failures(sim);
    expect(live.apply(g({ kind: 'state', tag: 'HUB1.CV04.STATE', state: 3, reason: 'E07' }))).toBe('applied');
    expect(f.isDown('main2')).toBe(true);
    expect(live.equipment).toEqual([expect.objectContaining({ target: 'main2', state: 'faulted', reason: 'Jam at photo-eye PE-41', tag: 'HUB1.CV04.STATE', source: 'plc-a' })]);
    live.apply(g({ kind: 'state', tag: 'HUB1.CV04.STATE', state: 1 }));
    expect(f.isDown('main2')).toBe(false);
    expect(live.equipment[0]).toMatchObject({ state: 'running', reason: null });
    // Stopped: the belt stands still, but routing does not avoid it.
    live.apply(g({ kind: 'state', tag: 'HUB1.CV02.STATE', state: 0 }));
    expect(track(sim, 'main').running).toBe(false);
    expect(f.isDown('main')).toBe(false);
    // Blocked is reported, not acted on; running starts it again.
    live.apply(g({ kind: 'state', node: 'main', state: 'blocked' }));
    expect(track(sim, 'main').running).toBe(true);
    // An unknown state code is refused.
    expect(live.apply(g({ kind: 'state', tag: 'HUB1.CV02.STATE', state: 7 }))).toBe('unknown');
    expect(live.problems.at(-1)!.reason).toMatch(/state "7" is not one of running, stopped, faulted, blocked/);
  });

  it('station states: faulted and off are down, anything else up; a reason code is translated', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const g = gateway('plc-b');
    live.apply(g({ kind: 'station', tag: 'HUB1.PK1.STATE', state: 19, reason: 'L2' }));
    expect(failures(sim).isDown('pack')).toBe(true);
    expect(live.equipment[0]).toMatchObject({ target: 'pack', kind: 'station', state: 'faulted', reason: 'Label printer out of labels' });
    live.apply(g({ kind: 'station', tag: 'HUB1.PK1.STATE', state: 11 }));
    expect(failures(sim).isDown('pack')).toBe(false);
    live.apply(g({ kind: 'station', node: 'pack', state: 'off' }));
    expect(failures(sim).isDown('pack')).toBe(true);
    // A station state is not an equipment state, and the reverse.
    expect(live.apply(g({ kind: 'station', node: 'pack', state: 'running' }))).toBe('unknown');
    expect(live.apply(g({ kind: 'state', node: 'pack', state: 'working' }))).toBe('unknown');
  });

  it('photo-eyes: a load is put where the plant sees one, moved on when it sees none, taken out if it cannot move', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP, load: { kind: 'carton', length: 0.6 } });
    const g = gateway();
    const main = track(sim, 'main');
    expect(live.apply(g({ kind: 'occupancy', tag: 'HUB1.CV02.PE1', occupied: true, load: 'P7' }))).toBe('applied');
    expect(main.loads).toHaveLength(1);
    expect(main.loads[0]!.s).toBe(5);
    expect(main.loads[0]!.kind).toBe('carton');
    expect(live.loadOf('P7')?.id).toBe(main.loads[0]!.id);
    // Seen again: the same load, not a second one.
    live.apply(g({ kind: 'occupancy', tag: 'HUB1.CV02.PE1', occupied: true, load: 'P7' }));
    expect(main.loads).toHaveLength(1);
    // A model load near the eye (within snap) is moved to it rather than a new one made.
    const other = sim.createLoad({ length: 0.6 });
    main.place(other, 8.4);
    live.apply(g({ kind: 'occupancy', tag: 'HUB1.CV02.PE2', occupied: true }));
    expect(main.loads).toHaveLength(2);
    expect(other.s).toBe(9.5);
    // The eye clears: the load is moved on just past it.
    live.apply(g({ kind: 'occupancy', tag: 'HUB1.CV02.PE1', occupied: false }));
    expect(main.loads.find((l) => l.data.id === 'P7')!.s).toBeCloseTo(5 + 0.3, 5);
    // An eye with no position (no tag, no at) is refused, naming why.
    expect(live.apply(g({ kind: 'occupancy', node: 'main', occupied: true }))).toBe('unknown');
    expect(live.problems.at(-1)!.reason).toMatch(/no position/);
    expect(live.apply(g({ kind: 'occupancy', node: 'pack', at: 1, occupied: true }))).toBe('unknown');
  });

  it('photo-eyes on a packed queue out of step with the plant: neighbours are moved, nothing is lost', () => {
    // The model's queue on the spur stands about half a metre further on than the plant's (as when the
    // model's station has taken its loads at other times). The plant's eye at 3 m sees the gap between
    // two loads, then the next load, all 0.65 m apart: a legal pitch.
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const g = gateway();
    const spur = track(sim, 'spur');
    const at = [4.41, 3.76, 3.11, 2.46, 1.81];
    at.forEach((s, i) => live.apply(g({ kind: 'scan', node: 'spur', at: s, load: `Q${i}` })));
    expect(spur.loads.map((l) => l.s)).toEqual(at);
    live.apply(g({ kind: 'occupancy', tag: 'HUB1.CV03.PE1', occupied: false }));
    live.apply(g({ kind: 'occupancy', tag: 'HUB1.CV03.PE1', occupied: true, load: 'Q2' }));
    expect(live.stats).toMatchObject({ conflict: 0, removed: 0 });
    // Every load is still there, in the same order, none overlapping, and Q2 is at the eye.
    expect(spur.loads.map((l) => l.data.id)).toEqual(['Q0', 'Q1', 'Q2', 'Q3', 'Q4']);
    for (let i = 1; i < spur.loads.length; i++) expect(spur.loads[i - 1]!.s - spur.loads[i]!.s).toBeGreaterThanOrEqual(0.6 - 1e-6);
    expect(Math.abs(live.loadOf('Q2')!.s - 3)).toBeLessThanOrEqual(0.3 + 0.1);
    // Two loads nose to tail with the eye in the 5 cm gap between them: the plant sees the gap, and
    // within the tolerance so does the model, so a clear eye moves neither.
    const s3 = hub();
    const l3 = new LiveConveyor(s3, { id: 'live', map: MAP });
    const g3 = gateway();
    l3.apply(g3({ kind: 'scan', node: 'spur', at: 3.325, load: 'G0' }));
    l3.apply(g3({ kind: 'scan', node: 'spur', at: 2.675, load: 'G1' }));
    l3.apply(g3({ kind: 'occupancy', tag: 'HUB1.CV03.PE1', occupied: false }));
    expect(track(s3, 'spur').loads.map((l) => l.s)).toEqual([3.325, 2.675]);
    // The model lags instead: R1 is still on the eye when the plant sees R2 there. There is no gap
    // where the eye would see R2, so R1 is moved on, and R2 placed, the least distance that lets the eye really see R2 (at its edge).
    const s2 = hub();
    const l2 = new LiveConveyor(s2, { id: 'live', map: MAP });
    const g2 = gateway();
    [4.41, 3, 1.6, 1].forEach((s, i) => l2.apply(g2({ kind: 'scan', node: 'spur', at: s, load: `R${i}` })));
    l2.apply(g2({ kind: 'occupancy', tag: 'HUB1.CV03.PE1', occupied: true, load: 'R2' }));
    expect(l2.stats).toMatchObject({ conflict: 0, removed: 0 });
    expect(track(s2, 'spur').loads.map((l) => [l.data.id, Math.round(l.s * 100) / 100])).toEqual([
      ['R0', 4.41],
      ['R1', 3.3],
      ['R2', 2.7],
      ['R3', 1],
    ]);
  });

  it('photo-eyes: a load within the tolerance of the eye stays put; neighbours are moved no more than snap', () => {
    // 0.35 m from the eye: its edge is 0.05 m past it, inside the 0.1 m tolerance, so the eye sees it where it is.
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP, load: { length: 0.6 } });
    const g = gateway();
    live.apply(g({ kind: 'scan', node: 'main', at: 5.35, load: 'T1' }));
    live.apply(g({ kind: 'occupancy', tag: 'HUB1.CV02.PE1', occupied: true, load: 'T1' }));
    expect(live.loadOf('T1')!.s).toBe(5.35);
    // R1 sits on the eye when the plant sees R2 there; making room needs R1 moved 0.3 m, more than snap allows.
    const s2 = hub();
    const l2 = new LiveConveyor(s2, { id: 'live', map: MAP, snap: 0.1 });
    const g2 = gateway();
    [4.41, 3, 1.6, 1].forEach((x, i) => l2.apply(g2({ kind: 'scan', node: 'spur', at: x, load: `R${i}` })));
    expect(l2.apply(g2({ kind: 'occupancy', tag: 'HUB1.CV03.PE1', occupied: true, load: 'R2' }))).toBe('conflict');
    expect(l2.problems.at(-1)!.reason).toMatch(/no room for load "R2" where "spur" sees it \(3 m\), even moving the loads around it up to 0.1 m/);
    expect(track(s2, 'spur').loads.map((l) => l.s)).toEqual([4.41, 3, 1.6, 1]);
  });

  it('a clear eye on a full belt takes out a load the plant never named, and keeps one it did', () => {
    // The spur is 4.41 m: eight 0.6 m loads nose to tail fill it, so none can move.
    const full = () => {
      const sim = hub();
      const live = new LiveConveyor(sim, { id: 'live', map: MAP });
      const spur = track(sim, 'spur');
      const loads = [0, 0.6, 1.2, 1.8, 2.4, 3, 3.6, 4.2].map((s) => {
        const l = sim.createLoad({ length: 0.6 });
        spur.place(l, s);
        return l;
      });
      return { sim, live, spur, loads, g: gateway() };
    };
    const a = full();
    a.live.apply(a.g({ kind: 'occupancy', tag: 'HUB1.CV03.PE1', occupied: false }));
    expect(a.spur.loads.includes(a.loads[5]!)).toBe(false);
    expect(a.live.stats.removed).toBe(1);
    // A load the plant named stays: it exists, only its place is off, and the next report puts it right.
    const b = full();
    b.live.apply(b.g({ kind: 'scan', node: 'spur', at: 3, load: 'N1' }));
    expect(b.live.loadOf('N1')?.id).toBe(b.loads[5]!.id);
    b.live.apply(b.g({ kind: 'occupancy', tag: 'HUB1.CV03.PE1', occupied: false }));
    expect(b.live.loadOf('N1')!.holder?.id).toBe('spur');
    expect(b.spur.loads).toHaveLength(8);
    expect(b.live.stats).toMatchObject({ removed: 0, conflict: 0 });
  });

  it('a station working on a load takes it off the conveyor; into the station if it has room', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const a = gateway('plc-a');
    const b = gateway('plc-b');
    live.apply(a({ kind: 'scan', node: 'spur', at: 1, load: 'S1' }));
    live.apply(b({ kind: 'station', tag: 'HUB1.PK1.STATE', state: 11, load: 'S1' }));
    expect(live.loadOf('S1')!.holder?.id).toBe('pack');
    // The model's station is still busy with S1 (its own process time), but the plant has moved on to S2.
    live.apply(a({ kind: 'scan', node: 'spur', at: 1, load: 'S2' }));
    const s2 = live.loadOf('S2')!;
    live.apply(b({ kind: 'station', tag: 'HUB1.PK1.STATE', state: 11, load: 'S2' }));
    expect(live.loadOf('S2')).toBeUndefined();
    expect(sim.getLoad(s2.id)).toBeUndefined();
    expect(track(sim, 'spur').loads).toHaveLength(0);
    expect(live.stats.removed).toBe(1);
    // In shadow mode the model is left alone.
    const other = hub();
    const sh = new LiveConveyor(other, { id: 'live', mode: 'shadow', map: MAP });
    const c = gateway('plc-b');
    sh.apply(c({ kind: 'station', tag: 'HUB1.PK1.STATE', state: 11, load: 'S1' }));
    expect((other.node('pack') as unknown as { occupancy: number }).occupancy).toBe(0);
  });

  it('scans: the load is placed at the scanner with its destination; a known load is moved there', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const g = gateway();
    expect(live.apply(g({ kind: 'scan', tag: 'HUB1.CV01.SCAN', load: 'P9', dest: 'PK' }))).toBe('applied');
    const l = live.loadOf('P9')!;
    expect(l.holder?.id).toBe('induct');
    expect(l.s).toBe(3);
    expect(l.dest).toBe('pack');
    expect(l.data.id).toBe('P9');
    // A number id is the same load as its string.
    live.apply(g({ kind: 'scan', node: 'main', at: 1, load: 'P9' }));
    expect(l.holder?.id).toBe('main');
    expect(live.loadOf(9)).toBeUndefined();
    live.apply(g({ kind: 'scan', node: 'main', at: 4, load: 9, dest: 'ship' }));
    expect(live.loadOf('9')!.dest).toBe('ship');
    // A destination nowhere in the model or mapping is refused.
    expect(live.apply(g({ kind: 'scan', tag: 'HUB1.CV01.SCAN', load: 'P10', dest: 'XX' }))).toBe('unknown');
    expect(live.loadOf('P10')).toBeUndefined();
  });

  it('decisions: the load takes the exit the plant reports, whatever its destination', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const g = gateway();
    live.apply(g({ kind: 'scan', node: 'main', at: 9.6, load: 'P1', dest: 'ship' }));
    expect(live.apply(g({ kind: 'decision', tag: 'HUB1.CV02.DIV', load: 'P1', exit: 1 }))).toBe('applied');
    sim.run(3);
    expect(live.loadOf('P1')!.holder?.id).toBe('spur');
    // Without a decision, its destination decides as usual (the router falls back).
    live.apply(g({ kind: 'scan', node: 'main', at: 9.6, load: 'P2', dest: 'ship' }));
    sim.run(3);
    expect(live.loadOf('P2')!.holder?.id).toBe('main2');
    // Already gone the other way: moved onto the exit the plant took.
    live.apply(g({ kind: 'scan', node: 'main', at: 9.6, load: 'P3', dest: 'pack' }));
    sim.run(2);
    expect(live.loadOf('P3')!.holder?.id).toBe('spur');
    live.apply(g({ kind: 'decision', tag: 'HUB1.CV02.DIV', load: 'P3', exit: 2 }));
    expect(live.loadOf('P3')!.holder?.id).toBe('main2');
    expect(live.apply(g({ kind: 'decision', tag: 'HUB1.CV02.DIV', load: 'P3', exit: 5 }))).toBe('unknown');
    expect(live.apply(g({ kind: 'decision', node: 'main', load: 'P3', exit: 'ship' }))).toBe('unknown');
  });

  it('decisions: a load still on its way to the diverter takes that exit when it gets there; on a sorter it becomes the destination', () => {
    // The model runs behind the plant: the load is still on the induct, a belt before the diverter.
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const g = gateway();
    live.apply(g({ kind: 'scan', tag: 'HUB1.CV01.SCAN', load: 'X1', dest: 'SH' }));
    expect(live.apply(g({ kind: 'decision', tag: 'HUB1.CV02.DIV', load: 'X1', exit: 1 }))).toBe('applied');
    sim.advanceTo(40);
    expect([sim.metrics.count('packed.consumed'), sim.metrics.count('ship.consumed')]).toEqual([1, 0]);
    // A sorter: the exit taken becomes the load's destination.
    const s2 = new Simulation({ seed: 1 });
    const loop = { start: [0, 0.8, -60], segments: [{ to: [10, 0.8, -60] }, { to: [10, 0.8, -50] }, { to: [0, 0.8, -50] }, { to: [0, 0.8, -60] }] };
    buildScenario(s2, { ...NO_SOURCES, nodes: [...NO_SOURCES.nodes, { type: 'sorter', id: 'srt', path: loop, inducts: [{ id: 'srt-in', at: 1 }], chutes: [{ at: 5, to: 'ship' }, { at: 25, to: 'packed' }] }] });
    const l2 = new LiveConveyor(s2, { id: 'live', map: MAP });
    const g2 = gateway();
    l2.apply(g2({ kind: 'scan', node: 'induct', at: 1, load: 'Y1', dest: 'ship' }));
    expect(l2.apply(g2({ kind: 'decision', node: 'srt', load: 'Y1', exit: 'packed' }))).toBe('applied');
    expect(l2.loadOf('Y1')!.dest).toBe('packed');
  });

  it('counters: kept as the plant reports them', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const g = gateway('plc-b');
    live.apply(g({ kind: 'counter', tag: 'HUB1.CNT.SHIP', value: 4 }));
    live.apply(g({ kind: 'counter', counter: 'line.cartons', value: 9 }));
    expect(live.counters).toEqual({ 'ship.consumed': 4, 'line.cartons': 9 });
    // A counter tag is not a node, and a node tag is not a counter.
    expect(live.apply(g({ kind: 'state', tag: 'HUB1.CNT.SHIP', state: 1 }))).toBe('unknown');
    expect(live.apply(g({ kind: 'counter', tag: 'HUB1.CV02.STATE', value: 1 }))).toBe('unknown');
  });
});

describe('LiveConveyor: order, duplicates and bad input', () => {
  it('orders by seq per source, as LiveFleet does: duplicates and late messages are dropped, a restart is not', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const m = (source: string, seq: number, state: number) => ({ source, seq, t: seq, kind: 'state', tag: 'HUB1.CV04.STATE', state });
    expect(live.apply(m('a', 5, 3))).toBe('applied');
    expect(live.apply(m('a', 5, 1))).toBe('duplicate');
    expect(live.apply(m('a', 4, 1))).toBe('outOfOrder');
    expect(failures(sim).isDown('main2')).toBe(true);
    // Another source has its own numbers.
    expect(live.apply(m('b', 0, 1))).toBe('applied');
    expect(live.apply(m('a', 6, 3))).toBe('applied');
    // A fall of more than 1000 is the gateway restarting its counter.
    live.apply(m('a', 5000, 3));
    expect(live.apply(m('a', 3, 1))).toBe('applied');
    expect(live.apply(m('a', 2, 3))).toBe('outOfOrder');
    expect(live.stats).toMatchObject({ messages: 8, applied: 5, duplicate: 1, outOfOrder: 2 });
    expect(sim.metrics.count('live.duplicate')).toBe(1);
    expect(live.sources.map((s) => [s.id, s.seq])).toEqual([
      ['a', 3],
      ['b', 0],
    ]);
    // A message about something unknown does not use up the source's number.
    expect(live.apply({ source: 'c', seq: 9, t: 0, kind: 'state', tag: 'NOPE', state: 1 })).toBe('unknown');
    expect(live.sources.map((s) => s.id)).toEqual(['a', 'b']);
  });

  it('seq 0 after a higher number is the sender starting again (a bridge restarted), not out of order', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const m = (seq: number, t: number) => ({ source: 'a', seq, t, kind: 'state', tag: 'HUB1.CV04.STATE', state: 1 });
    live.apply(m(11, 11));
    expect(live.apply(m(0, 20))).toBe('applied');
    expect(live.apply(m(1, 21))).toBe('applied');
    // Other falls of 1000 or less stay out of order; a 0 at the same time as the last is still a restart.
    expect(live.apply(m(5, 25))).toBe('applied');
    expect(live.apply(m(3, 23))).toBe('outOfOrder');
    expect(live.apply(m(0, 25))).toBe('applied');
  });

  it('a late or replayed seq 0 (older than the last message) is out of order: it neither rewinds state nor re-opens later numbers', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const m = (seq: number, t: number, state: number) => ({ source: 'a', seq, t, kind: 'state', tag: 'HUB1.CV04.STATE', state });
    expect(live.apply(m(0, 0, 1))).toBe('applied');
    expect(live.apply(m(5, 5, 3))).toBe('applied');
    expect(failures(sim).isDown('main2')).toBe(true);
    // The first message again, late: it would set the conveyor running.
    expect(live.apply(m(0, 0, 1))).toBe('outOfOrder');
    expect(failures(sim).isDown('main2')).toBe(true);
    expect(live.sources.map((s) => [s.id, s.seq, s.t])).toEqual([['a', 5, 5]]);
    // Delayed numbers below 5 are still out of order.
    expect(live.apply(m(3, 3, 1))).toBe('outOfOrder');
    expect(failures(sim).isDown('main2')).toBe(true);
    expect(live.apply(m(6, 6, 3))).toBe('applied');
    expect(live.stats).toMatchObject({ applied: 3, outOfOrder: 2 });
  });

  it('a restart whose seq 0 was lost, or named an unmapped tag, is still a restart: any lower seq with a newer t', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const m = (seq: number, t: number, state: number, tag = 'HUB1.CV04.STATE') => ({ source: 'a', seq, t, kind: 'state', tag, state });
    for (let i = 0; i < 100; i++) live.apply(m(i, 1.7e9 + i, 1));
    expect(failures(sim).isDown('main2')).toBe(false);
    // The gateway restarts: its 0 names a tag the mapping does not know (or never arrives).
    expect(live.apply(m(0, 1.7e9 + 200, 1, 'NOT.MAPPED'))).toBe('unknown');
    // Its next messages carry a newer time: a restart, applied at once (not hidden for up to 1000 messages).
    expect(live.apply(m(1, 1.7e9 + 201, 3))).toBe('applied');
    expect(failures(sim).isDown('main2')).toBe(true);
    for (let i = 2; i <= 10; i++) expect(live.apply(m(i, 1.7e9 + 200 + i, 3))).toBe('applied');
    // A message from before the restart, late (a lower seq and an older t): out of order; the belt stays down.
    expect(live.apply(m(5, 1.7e9 + 5, 1))).toBe('outOfOrder');
    expect(failures(sim).isDown('main2')).toBe(true);
  });

  it('a fall of exactly 1000 is out of order; of 1001, a restart', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const m = (seq: number) => ({ source: 'a', seq, t: seq, kind: 'state', tag: 'HUB1.CV04.STATE', state: 1 });
    live.apply(m(1005));
    expect(live.apply(m(5))).toBe('outOfOrder');
    expect(live.apply(m(4))).toBe('applied');
  });

  it('never throws on bad input: it counts it and keeps the newest 100 problems', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const junk: unknown[] = [undefined, null, 0, 'x', '{"source":', '[1,2', true, [], [null], { kind: 'state' }, { source: 'a', seq: 1, t: 1, kind: 'state', tag: 'HUB1.CV04.STATE', state: { a: 1 } }, new Uint8Array([0xff, 0xfe]), new ArrayBuffer(4), { __proto__: { source: 'a' } }, JSON.parse('{"__proto__": {"x": 1}, "source": "a", "seq": 1, "t": 1, "kind": "counter", "counter": "c", "value": 1}')];
    for (const j of junk) expect(() => live.feed(j)).not.toThrow();
    expect(live.stats.applied).toBe(0);
    expect(live.stats.invalid).toBe(junk.length - 1); // [] is an empty batch: nothing to count
    for (let i = 0; i < 150; i++) live.feed({ nonsense: i });
    expect(live.problems).toHaveLength(100);
    expect(live.problems.at(-1)!.reason).toMatch(/unknown field "nonsense"/);
    sim.run(1);
  });

  it('caps sizes: text, batches, sources and followed loads', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP, maxSources: 2, maxLoads: 3 });
    const one = { source: 'a', seq: 0, t: 0, kind: 'counter', counter: 'c', value: 1 };
    expect(live.feed(JSON.stringify(one))).toEqual(['applied']);
    const big = JSON.stringify({ ...one, seq: 1, info: { pad: 'x'.repeat(CONTROLLER_LIMITS.textLength) } });
    expect(live.feed(big)).toEqual(['tooLarge']);
    expect(live.feed(new TextEncoder().encode(big))).toEqual(['tooLarge']);
    expect(live.feed(Array.from({ length: CONTROLLER_LIMITS.batch + 1 }, (_, i) => ({ ...one, seq: i + 10 })))).toEqual(['tooLarge']);
    expect(live.counters.c).toBe(1);
    // A batch within the cap is applied message by message.
    expect(live.feed([{ ...one, seq: 2 }, { ...one, seq: 2 }])).toEqual(['applied', 'duplicate']);
    // Sources over maxSources are dropped.
    live.feed({ ...one, source: 'b' });
    expect(live.feed({ ...one, source: 'c' })).toEqual(['dropped']);
    // Past maxLoads the oldest plant id is forgotten.
    const g = gateway('b');
    for (let i = 1; i <= 4; i++) live.apply(g({ kind: 'scan', node: 'main', at: i * 2, load: `P${i}` }));
    expect(live.loadOf('P1')).toBeUndefined();
    expect(live.loadOf('P4')).toBeDefined();
    expect(live.stats.tooLarge).toBe(3);
  });

  it('takes messages from connectMqtt through handler()', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    let sock: any;
    class FakeSocket {
      binaryType = '';
      readyState = 1;
      onopen: any = null;
      onmessage: any = null;
      onclose: any = null;
      onerror: any = null;
      constructor() {
        sock = this;
      }
      send() {}
      close() {}
    }
    connectMqtt('ws://broker:9001', { topics: ['hub1/+/state'], clientId: 'c1', onMessage: live.handler(), WebSocket: FakeSocket as never, reconnect: 0, keepAlive: 0 });
    expect(mqttConnect('c1', 0)[0]).toBe(0x10);
    sock.onopen();
    const buf = (b: number[]) => ({ data: new Uint8Array(b).buffer });
    sock.onmessage(buf([0x20, 2, 0, 0]));
    const pub = (topic: string, payload: string) => {
      const t = [...new TextEncoder().encode(topic)];
      const body = [t.length >> 8, t.length & 255, ...t, ...new TextEncoder().encode(payload)];
      const len: number[] = [];
      let n = body.length;
      do {
        len.push((n % 128) | (n >= 128 ? 128 : 0));
        n = Math.floor(n / 128);
      } while (n > 0);
      return [0x30, ...len, ...body];
    };
    sock.onmessage(buf(pub('hub1/plc-a/state', JSON.stringify({ source: 'plc-a', seq: 1, t: 1, kind: 'state', tag: 'HUB1.CV04.STATE', state: 3, reason: 'E07' }))));
    sock.onmessage(buf(pub('hub1/plc-a/state', 'not json')));
    expect(failures(sim).isDown('main2')).toBe(true);
    expect(live.stats).toMatchObject({ applied: 1, invalid: 1 });
  });
});

describe('LiveConveyor: mirror against shadow', () => {
  const faultAndLoad = (live: LiveConveyor) => {
    const g = gateway();
    live.apply(g({ kind: 'state', tag: 'HUB1.CV04.STATE', state: 3, reason: 'E07' }));
    live.apply(g({ kind: 'occupancy', tag: 'HUB1.CV02.PE1', occupied: true, load: 'P1' }));
    return g;
  };

  it('mirror changes the model; shadow leaves it alone and records what the plant says', () => {
    const m = hub();
    const mirror = new LiveConveyor(m, { id: 'live', map: MAP });
    faultAndLoad(mirror);
    expect(failures(m).isDown('main2')).toBe(true);
    expect(track(m, 'main').loads).toHaveLength(1);

    const s = hub();
    const shadow = new LiveConveyor(s, { id: 'live', mode: 'shadow', map: MAP });
    faultAndLoad(shadow);
    expect(failures(s).isDown('main2')).toBe(false);
    expect(track(s, 'main').loads).toHaveLength(0);
    expect(shadow.equipment[0]).toMatchObject({ target: 'main2', state: 'faulted' });
    expect(shadow.zones[0]).toMatchObject({ node: 'main', at: 5, occupied: true, load: 'P1' });
    // Mirror raises no alarms, however long the plant and model differ.
    m.run(120);
    expect(mirror.alarms).toEqual([]);
  });

  it('shadow: a zone occupied in the plant only raises an alarm once zoneAfter has passed, and clears it', () => {
    const sim = hub();
    const raised: number[] = [];
    const live = new LiveConveyor(sim, { id: 'live', mode: 'shadow', map: MAP, zoneAfter: 20, onAlarm: (a) => raised.push(a.t) });
    const g = gateway();
    sim.run(5);
    live.apply(g({ kind: 'occupancy', tag: 'HUB1.CV02.PE1', occupied: true }));
    // Keep the source fresh.
    const keep = (s: number) => {
      for (let i = 0; i < s; i++) {
        sim.run(1);
        live.apply(g({ kind: 'occupancy', tag: 'HUB1.CV01.PE1', occupied: false }));
      }
    };
    keep(19);
    expect(live.alarms).toEqual([]);
    keep(2);
    expect(live.alarms).toHaveLength(1);
    const a = live.alarms[0]!;
    expect(a).toMatchObject({ kind: 'occupancy', side: 'plant-only', target: 'main', at: 5, tag: 'HUB1.CV02.PE1', since: 5 });
    expect(a.t - a.since).toBeGreaterThanOrEqual(20);
    expect(a.t - a.since).toBeLessThanOrEqual(21);
    expect(a.text).toMatch(/HUB1.CV02.PE1 \(main at 5 m\): a load in the plant, none in the model/);
    expect(live.activeAlarms).toHaveLength(1);
    expect(live.markers().map((x) => x.text)).toContain('load in plant only');
    live.apply(g({ kind: 'occupancy', tag: 'HUB1.CV02.PE1', occupied: false }));
    keep(2);
    expect(a.cleared).toBeDefined();
    expect(live.activeAlarms).toHaveLength(0);
    expect(raised).toEqual([a.t]);
    expect(live.stats.alarms).toBe(1);
  });

  it('shadow: a fault in the plant only, or in the model only, raises an alarm after faultAfter', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', mode: 'shadow', map: MAP, faultAfter: 10 });
    const g = gateway();
    live.apply(g({ kind: 'state', tag: 'HUB1.CV04.STATE', state: 3, reason: 'E07' }));
    sim.run(9.5);
    expect(live.alarms).toEqual([]);
    sim.run(1);
    expect(live.alarms[0]).toMatchObject({ kind: 'equipment', side: 'plant-only', target: 'main2', since: 0 });
    expect(live.alarms[0]!.text).toBe('main2 faulted in the plant (Jam at photo-eye PE-41), up in the model, for 10 s');
    expect(live.markers().some((x) => x.text === 'main2: faulted, Jam at photo-eye PE-41')).toBe(true);
    live.apply(g({ kind: 'state', tag: 'HUB1.CV04.STATE', state: 1 }));
    sim.run(1);
    expect(live.alarms[0]!.cleared).toBeCloseTo(11, 1);
    // The model fails on its own while the plant runs.
    failures(sim).set('main', true);
    live.apply(g({ kind: 'state', tag: 'HUB1.CV02.STATE', state: 1 }));
    sim.run(11);
    expect(live.alarms[1]).toMatchObject({ kind: 'equipment', side: 'model-only', target: 'main' });
  });

  it('shadow: a stale source is not compared', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', mode: 'shadow', map: MAP, faultAfter: 5, staleAfter: 3 });
    live.apply({ source: 'a', seq: 1, t: 0, kind: 'state', tag: 'HUB1.CV04.STATE', state: 3 });
    sim.run(30);
    expect(live.sources[0]!.stale).toBe(true);
    expect(live.alarms).toEqual([]);
    // Nor is a zone.
    const s2 = hub();
    const l2 = new LiveConveyor(s2, { id: 'live', mode: 'shadow', map: MAP, zoneAfter: 5, staleAfter: 3 });
    l2.apply({ source: 'a', seq: 1, t: 0, kind: 'occupancy', tag: 'HUB1.CV02.PE1', occupied: true });
    s2.run(30);
    expect(l2.alarms).toEqual([]);
  });

  it('shadow: an alarm stays open while its source is quiet, and clears when the model changes', () => {
    // A gateway that reports by exception: the fault once, then nothing during the jam.
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', mode: 'shadow', map: MAP });
    live.apply({ source: 'a', seq: 1, t: 0, kind: 'state', tag: 'HUB1.CV04.STATE', state: 3 });
    sim.advanceTo(20);
    expect(live.activeAlarms).toHaveLength(1);
    sim.advanceTo(60);
    expect(live.sources[0]!.stale).toBe(true);
    expect(live.activeAlarms).toHaveLength(1);
    expect(live.alarms[0]!.cleared).toBeUndefined();
    // The model goes down too: they agree, and the alarm clears.
    failures(sim).set('main2', true);
    sim.advanceTo(62);
    expect(live.activeAlarms).toHaveLength(0);
    expect(live.alarms[0]!.cleared).toBeGreaterThan(60);
    // The same for a zone the plant sees occupied.
    const s2 = hub();
    const l2 = new LiveConveyor(s2, { id: 'live', mode: 'shadow', map: MAP, zoneAfter: 5 });
    l2.apply({ source: 'a', seq: 1, t: 0, kind: 'occupancy', tag: 'HUB1.CV02.PE1', occupied: true });
    s2.advanceTo(60);
    expect(l2.activeAlarms).toHaveLength(1);
    expect(l2.activeAlarms[0]).toMatchObject({ kind: 'occupancy', side: 'plant-only' });
  });

  it('shadow: stopped equipment is not compared, even with the model down', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', mode: 'shadow', map: MAP, faultAfter: 5 });
    failures(sim).set('main2', true);
    live.apply({ source: 'a', seq: 1, t: 0, kind: 'state', tag: 'HUB1.CV04.STATE', state: 0 });
    sim.advanceTo(20);
    expect(live.alarms).toEqual([]);
  });

  it('shadow: a difference is timed from when the model stopped agreeing, not from the plant\'s older report', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', mode: 'shadow', map: MAP, zoneAfter: 20, staleAfter: 1000 });
    const main = track(sim, 'main');
    main.running = false;
    const l = sim.createLoad({ length: 0.6 });
    main.place(l, 5);
    live.apply({ source: 'a', seq: 1, t: 0, kind: 'occupancy', tag: 'HUB1.CV02.PE1', occupied: true });
    sim.advanceTo(30);
    main.remove(l);
    sim.removeLoad(l);
    sim.advanceTo(45);
    expect(live.alarms).toEqual([]);
    sim.advanceTo(52);
    expect(live.alarms).toHaveLength(1);
    expect(live.alarms[0]!.since).toBeGreaterThan(29);
    expect(live.alarms[0]!.since).toBeLessThanOrEqual(30);
  });

  it('shadow: throughput below the forecast raises a low alarm, in the same window ShadowTwin does', () => {
    const fc = forecast(SPEC, {}, { every: 60, horizon: 600, seeds: [1, 2, 3, 4] });
    const sim = hub({ sources: true });
    const live = new LiveConveyor(sim, { id: 'live', mode: 'shadow', forecast: fc, drift: { h: 2 }, map: MAP });
    const g = gateway('plc-b');
    // The plant ships at the forecast rate for three minutes, then nothing. Its counter starts at 500.
    const rate = fc.windows[0]!.mean['ship.consumed']! / 60;
    const plant = (s: number) => 500 + Math.round(rate * Math.min(s, 180));
    for (let s = 0; s < 600; s += 10) {
      live.apply(g({ kind: 'counter', tag: 'HUB1.CNT.SHIP', value: plant(s) }));
      sim.advanceTo(s + 10);
    }
    // ShadowTwin given the same readings: at each window's end, the last value heard (10 s before), as an increase from the first.
    const twin = new ShadowTwin(fc, { h: 2 });
    const expected: number[] = [];
    for (const w of fc.windows) if (twin.observe({ 'ship.consumed': plant(w.t - 10) - 500 }).length) expected.push(w.t);
    const got = live.alarms.filter((a) => a.kind === 'throughput');
    expect(expected.length).toBeGreaterThan(0);
    expect(got.map((a) => Math.round(a.t))).toEqual(expected);
    expect(got.every((a) => a.side === 'low' && a.target === 'ship.consumed' && a.since === a.t - 60)).toBe(true);
    expect(got[0]!.t).toBeGreaterThan(180);
    expect(got[0]!.text).toMatch(/ship.consumed: 0 in the window, forecast [\d.]+: persistently below the forecast/);
  }, 60_000);

  it('shadow: a plant counter reset to 0 counts on from where it was, raising nothing false', () => {
    const fc = forecast(SPEC, {}, { every: 60, horizon: 600, seeds: [1, 2, 3, 4] });
    const rate = fc.windows[0]!.mean['ship.consumed']! / 60;
    const plant = (s: number) => 500 + Math.round(rate * Math.min(s, 180));
    // The PLC restarts at 120 s: its counter starts again from 0.
    const reset = (s: number) => (s < 120 ? plant(s) : plant(s) - plant(110));
    const run = (value: (s: number) => number) => {
      const sim = hub({ sources: true });
      const live = new LiveConveyor(sim, { id: 'live', mode: 'shadow', forecast: fc, drift: { h: 2 }, map: MAP });
      const g = gateway('plc-b');
      for (let s = 0; s < 600; s += 10) {
        live.apply(g({ kind: 'counter', tag: 'HUB1.CNT.SHIP', value: value(s) }));
        sim.advanceTo(s + 10);
      }
      expect(live.counters['ship.consumed']).toBe(value(590));
      return live.alarms.map((a) => [Math.round(a.t), a.text]);
    };
    const plain = run(plant);
    expect(plain.length).toBeGreaterThan(0);
    expect(run(reset)).toEqual(plain);
  }, 60_000);
});

describe('recordings and replay', () => {
  it('reads JSON lines and names the line of a problem', () => {
    const recs = parseControllerRecording(STREAM);
    expect(recs.length).toBeGreaterThan(300);
    expect(recs[0]).toMatchObject({ at: 0.05, topic: 'hub1/plc-a/state' });
    expect(() => parseControllerRecording('{"at":1,"payload":{}}\n{"at":0.5,"payload":{}}')).toThrow(/line 2: at 0.5 is before the line above/);
    expect(() => parseControllerRecording('\n\nnope')).toThrow(/line 3: not JSON/);
    expect(() => parseControllerRecording('{"at":1,"payload":{},"tpoic":"x"}')).toThrow(/line 1: unknown key "tpoic"/);
    expect(() => parseControllerRecording('{"at":-1,"payload":{}}')).toThrow(/at must be seconds/);
    expect(() => parseControllerRecording('{"at":1}')).toThrow(/no payload/);
    expect(() => parseControllerRecording(`{"at":1,"payload":"${'x'.repeat(CONTROLLER_LIMITS.textLength + 200)}"}`)).toThrow(/longer than a record may be/);
  });

  it('the example stream is well formed except for the faults put in on purpose', () => {
    const recs = parseControllerRecording(STREAM);
    const bad = recs.map((r) => checkControllerMessage(r.payload)).filter((x) => x !== null);
    expect(bad).toEqual(['a message must be an object']); // the heartbeat that is not JSON
    const sources = new Set(recs.map((r) => (r.payload as { source?: string }).source).filter(Boolean));
    expect([...sources]).toEqual(['plc-a', 'plc-b']);
  });

  /** Replay the example stream; return a fingerprint of everything that happened. */
  function replay(mode: 'mirror' | 'shadow', skip?: (i: number) => boolean) {
    const sim = mode === 'mirror' ? hub() : hub({ sources: true });
    const live = new LiveConveyor(sim, { id: 'live', mode, map: MAP });
    const rp = new ControllerReplay(live, parseControllerRecording(STREAM), skip ? { skip: (_r, i) => skip(i) } : {});
    const trace: string[] = [];
    for (let t = 10; t <= 310; t += 10) {
      sim.advanceTo(t);
      trace.push(`${t}:${[...sim.tracks].map((tr) => tr.loads.map((l) => `${l.data.id ?? l.id}@${l.s.toFixed(4)}`).join(',')).join('|')}:${failures(sim).downTargets.join(',')}`);
    }
    return { sim, live, rp, trace };
  }

  it('replays the example stream into the 3D model, the same every time', () => {
    const a = replay('mirror');
    const b = replay('mirror');
    expect(a.rp.done).toBe(true);
    expect(a.trace).toEqual(b.trace);
    expect(a.live.stats).toEqual(b.live.stats);
    // The faults put in on purpose are counted, not thrown.
    expect(a.live.stats).toMatchObject({ duplicate: 1, outOfOrder: 1, invalid: 1, unknown: 1, dropped: 0, tooLarge: 0 });
    // A clean stream gives no conflicts: the only messages not applied are the four put in on purpose.
    expect(a.live.stats.conflict).toBe(0);
    expect(a.live.problems.map((p) => p.result)).toEqual(['unknown', 'duplicate', 'outOfOrder', 'invalid']);
    // The model follows the plant: the jam took main2 down for 70 s, the label printer took pack down for 30.
    const log = failures(a.sim).log.map((e) => [e.target, e.down, Math.round(e.t)]);
    expect(log).toEqual([
      ['main2', true, 100],
      ['main2', false, 170],
      ['pack', true, 220],
      ['pack', false, 250],
    ]);
    // Close to the plant's own counts (the plant shipped 6 and packed 15 in these 300 s).
    expect(a.live.counters).toEqual({ 'ship.consumed': 6, 'packed.consumed': 15 });
    expect(Math.abs(a.sim.metrics.count('ship.consumed') - 6)).toBeLessThanOrEqual(3);
    expect(Math.abs(a.sim.metrics.count('packed.consumed') - 15)).toBeLessThanOrEqual(3);
    // A message lost on the way gives a different replay.
    const jam = parseControllerRecording(STREAM).findIndex((r) => (r.payload as { state?: number; tag?: string }).tag === 'HUB1.CV04.STATE' && (r.payload as { state?: number }).state === 3);
    const lost = replay('mirror', (i) => i === jam);
    expect(failures(lost.sim).log.map((e) => e.target)).toEqual(['pack', 'pack']);
    expect(lost.trace).not.toEqual(a.trace);
  }, 60_000);

  it('replays in shadow mode: the jam and the station fault raise alarms, the same every time', () => {
    const a = replay('shadow');
    const b = replay('shadow');
    expect(a.live.alarms).toEqual(b.live.alarms);
    const faults = a.live.alarms.filter((x) => x.kind === 'equipment').map((x) => [x.target, x.side, Math.round(x.t), Math.round(x.cleared ?? -1)]);
    expect(faults).toEqual([
      ['main2', 'plant-only', 111, 171],
      ['pack', 'plant-only', 231, 251],
    ]);
  }, 60_000);

  it('checks its arguments and starts where it is told', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    expect(() => new ControllerReplay({} as never, [])).toThrow(/needs a LiveConveyor/);
    expect(() => new ControllerReplay(live, [{ at: 2, payload: 1 }, { at: 1, payload: 1 }])).toThrow(/records\[1\]\.at is before records\[0\]\.at/);
    expect(() => new ControllerReplay(live, [], { strat: 1 } as never)).toThrow(/unknown option "strat"/);
    const rec = { at: 0, payload: { source: 'a', seq: 0, t: 0, kind: 'state', tag: 'HUB1.CV04.STATE', state: 3 } };
    const rp = new ControllerReplay(live, [rec], { start: 5 });
    expect(rp.end).toBe(5);
    sim.advanceTo(4.9);
    expect(failures(sim).isDown('main2')).toBe(false);
    sim.advanceTo(5.02);
    expect(failures(sim).isDown('main2')).toBe(true);
    expect(rp.done).toBe(true);
  });
});
