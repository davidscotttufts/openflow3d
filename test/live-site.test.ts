// LiveSite: a site kept current from a feed of warehouse events. The state
// after the example feed is what the simulation that made it did; forecasts and
// tries of changes start from that state; bad events are counted, never
// thrown; mappings; CSV; recordings replay to the same state.
import { describe, expect, it } from 'vitest';
import { StorageAisle } from '../src/core/index.js';
import {
  LiveSite,
  WMS_EVENT_KINDS,
  WMS_LIMITS,
  type WmsMap,
  WmsReplay,
  checkWmsEvent,
  doorStates,
  parseWmsRecording,
  runOperations,
  stockState,
  truckStates,
  validateWmsMap,
  wmsEventsJsonSchema,
  wmsMapJsonSchema,
} from '../src/operations/index.js';
import { breathe } from './helpers/yielding.js';

// Node modules through variables: the project has no Node type declarations.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (f: string): string => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const SCENARIO = JSON.parse(read('examples/operations/forklift-dock.json'));
const OPS = JSON.parse(read('examples/operations/forklift-dock-operations.json'));
const MAP: WmsMap = JSON.parse(read('examples/live-site/forklift-dock-map.json'));
const FEED = parseWmsRecording(read('examples/live-site/forklift-dock-feed.jsonl'));

/** Events from one source with rising seq. */
function sender(source = 'wms') {
  let seq = 0;
  return (body: Record<string, unknown>) => ({ source, seq: seq++, ...body });
}
const site = (opts = {}) => new LiveSite(SCENARIO, OPS, opts);
/** The example feed, replayed to `t`. */
function replayed(t: number, opts = {}) {
  const live = site({ map: MAP, ...opts });
  new WmsReplay(live, FEED).to(t);
  return live;
}

describe('warehouse events', () => {
  it('accepts each kind and refuses what is malformed, naming the problem', () => {
    const env = { source: 'wms', seq: 1, t: 10 };
    const good: Record<string, Record<string, unknown>> = {
      'truck.arrived': { truck: 'R01' },
      'truck.at-door': { truck: 'R01', door: 'door-1' },
      'truck.progress': { truck: 'R01', unloaded: 3 },
      'truck.departed': { truck: 'R01' },
      'truck.cancelled': { truck: 'R01', at: 'yard' },
      'order.released': { order: 'O1' },
      'order.picked': { order: 'O1' },
      'order.packed': { order: 'O1' },
      'order.loaded': { order: 'O1', truck: 'R01' },
      'order.shipped': { order: 'O1' },
      'task.started': { task: 'T1', person: 'P1', what: 'pick' },
      'task.finished': { task: 'T1', vehicle: 'FL-1' },
      'stock.moved': { item: 'A', qty: 2, from: 'x', to: 'y' },
      'shift.started': { person: 'P1' },
      'shift.ended': { crew: 'floor' },
    };
    expect(Object.keys(good).sort()).toEqual([...WMS_EVENT_KINDS].sort());
    for (const [kind, body] of Object.entries(good)) expect(checkWmsEvent({ ...env, kind, ...body }), kind).toBeNull();
    expect(checkWmsEvent({ ...env, t: '2026-03-02T06:00:00Z', kind: 'truck.arrived', truck: 'R01' })).toBeNull();
    const bad = (m: unknown) => checkWmsEvent(m);
    expect(bad(null)).toMatch(/must be an object/);
    expect(bad({ ...env, kind: 'truck.arrived', truck: 'R01', trailer: 'x' })).toMatch(/unknown field "trailer"/);
    expect(bad({ ...env, source: '', kind: 'truck.arrived', truck: 'R01' })).toMatch(/source must be text/);
    expect(bad({ ...env, seq: -1, kind: 'truck.arrived', truck: 'R01' })).toMatch(/seq must be a whole number/);
    expect(bad({ ...env, t: Infinity, kind: 'truck.arrived', truck: 'R01' })).toMatch(/t must be/);
    expect(bad({ ...env, kind: 'truck.arived', truck: 'R01' })).toMatch(/kind must be one of/);
    expect(bad({ ...env, kind: 'truck.at-door', truck: 'R01' })).toMatch(/needs door/);
    expect(bad({ ...env, kind: 'truck.arrived', truck: 'R01', door: 'd' })).toMatch(/takes no door/);
    expect(bad({ ...env, kind: 'truck.progress', truck: 'R01' })).toMatch(/needs unloaded or loaded/);
    expect(bad({ ...env, kind: 'truck.progress', truck: 'R01', unloaded: 1.5 })).toMatch(/unloaded must be a whole number/);
    expect(bad({ ...env, kind: 'task.started', task: 'T' })).toMatch(/needs person or vehicle/);
    expect(bad({ ...env, kind: 'shift.started', person: 'P', crew: 'c' })).toMatch(/one of person or crew/);
    expect(bad({ ...env, kind: 'stock.moved', item: 'A' })).toMatch(/needs from, to or both/);
    expect(bad({ ...env, kind: 'stock.moved', item: 'A', to: 'x', qty: 0 })).toMatch(/qty must be 1 or more/);
    expect(bad({ ...env, kind: 'stock.moved', item: 'A', to: 'x', from: 'x' })).toMatch(/same place/);
    expect(bad({ ...env, kind: 'order.picked', order: 'x'.repeat(WMS_LIMITS.idLength + 1) })).toMatch(/order must be text of 1 to 200/);
  });

  it('the committed JSON Schemas are the generated ones (npm run scenarios)', () => {
    expect(JSON.parse(read('schema/wms-events-v1.json'))).toEqual(JSON.parse(JSON.stringify(wmsEventsJsonSchema)));
    expect(JSON.parse(read('schema/wms-map-v1.json'))).toEqual(JSON.parse(JSON.stringify(wmsMapJsonSchema)));
  });
});

describe('mapping file', () => {
  it('the example mapping is valid and fits the example site', () => {
    expect(validateWmsMap(MAP)).toEqual([]);
    expect(() => site({ map: MAP })).not.toThrow();
  });

  it('names each problem by field and code', () => {
    const issues = (m: Record<string, unknown>) => validateWmsMap({ version: 1, ...m }).join('\n');
    expect(validateWmsMap([]).join()).toMatch(/must be an object/);
    expect(issues({ version: 2 })).toMatch(/version must be 1, got 2/);
    expect(issues({ tags: {} })).toMatch(/unknown key "tags"/);
    expect(issues({ start: 'monday' })).toMatch(/start must be a date and time/);
    expect(issues({ fields: { trailer: 'TrailerNo' } })).toMatch(/fields: "trailer" is not a field of an event/);
    expect(issues({ fields: { truck: 'X', door: 'X' } })).toMatch(/"X" is given for both truck and door/);
    expect(issues({ kinds: { ARR: 'truck.arival' } })).toMatch(/kinds\["ARR"\] must be one of/);
    expect(issues({ codes: { doors: {} } })).toMatch(/codes: "doors" is not a list of codes/);
    expect(issues({ codes: { door: { D1: '' } } })).toMatch(/codes\.door\["D1"\] must be a name/);
    // Names are looked up in the site when a LiveSite takes the mapping.
    expect(() => site({ map: { version: 1, codes: { door: { D9: 'door-9' } } } })).toThrow(/codes\.door\["D9"\]: no door "door-9" \(doors: door-1, door-2\)/);
    expect(() => site({ map: { version: 1, codes: { truck: { T: 'R99' } } } })).toThrow(/codes\.truck\["T"\]: no truck "R99" is booked/);
    expect(() => site({ map: { version: 1, codes: { crew: { C: 'pickers' } } } })).toThrow(/codes\.crew\["C"\]: no crew "pickers"/);
  });

  it("turns a site's own fields and codes into events, numbers written as text too", () => {
    const live = site({ map: MAP });
    expect(live.feed({ System: 'YARD', SeqNo: '7', EventCode: 'ARR', TrailerNo: 'R01', Timestamp: '2026-03-02T06:25:00Z', Ignored: 'x' })).toEqual(['applied']);
    expect(live.feed({ System: 'YARD', SeqNo: 8, EventCode: 'DCK', TrailerNo: 'R01', DoorCode: 'D01', Timestamp: '2026-03-02T06:30:00+00:00' })).toEqual(['applied']);
    expect(live.now).toBe(1800);
    const r01 = truckStates(live.site).find((t) => t.id === 'R01')!;
    expect(r01).toMatchObject({ status: 'at the door', door: 'door-1', arrived: 1500 });
    // A code that isn't in the mapping stays as it is, and is then unknown.
    expect(live.feed({ System: 'YARD', SeqNo: 9, EventCode: 'DCK', TrailerNo: 'R02', DoorCode: 'D07', Timestamp: 1772431200 + 1900 })).toEqual(['unknown']);
    expect(live.problems.at(-1)!.reason).toMatch(/no door "D07"/);
    // Without a start, a date can't be placed in the day.
    const plain = site();
    expect(plain.feed({ source: 's', seq: 0, t: '2026-03-02T06:25:00Z', kind: 'truck.arrived', truck: 'R01' })).toEqual(['invalid']);
    expect(plain.problems[0]!.reason).toMatch(/is a date, so a start is needed/);
    expect(plain.feed({ source: 's', seq: 1, t: '06:25', kind: 'truck.arrived', truck: 'R01' })).toEqual(['applied']);
    expect(plain.now).toBe(23100);
    // Before the start of the day.
    expect(site({ start: '2026-03-02T06:00:00Z' }).feed({ source: 's', seq: 0, t: '2026-03-02T05:00:00Z', kind: 'truck.arrived', truck: 'R01' })).toEqual(['invalid']);
  });
});

describe('the state the feed tells', () => {
  it('after the example feed, trucks and doors are where the simulation that made it had them', () => {
    for (const T of [2500, 5000, 7500, 11000, 14400]) {
      const live = replayed(T);
      const { built } = runOperations(SCENARIO, OPS, { duration: T, seed: 7 });
      const sim = truckStates(built);
      const feed = truckStates(live.site);
      expect(feed.map((x) => x.id)).toEqual(sim.map((x) => x.id));
      for (const [i, s] of sim.entries()) {
        const f = feed[i]!;
        const v = built.yards[0]!.visits.find((x) => x.id === s.id);
        // The yard system tells "at the door" once the truck stands at it, not while it backs up.
        const backing = v?.called !== undefined && v.called <= T && (v.docked ?? Infinity) > T;
        expect(f.status, `${s.id} at ${T}`).toBe(backing ? 'waiting' : s.status === 'overdue' ? 'overdue' : s.status);
        if (s.status === 'left' || (s.status === 'at the door' && !backing)) expect(f.door).toBe(s.door);
        // Pallets off are counted every sixth and at the last.
        if (f.status === 'at the door') expect(s.unloaded - f.unloaded).toBeGreaterThanOrEqual(0), expect(s.unloaded - f.unloaded).toBeLessThan(6);
        if (s.status === 'left') expect(f.unloaded).toBe(s.unloaded);
        if (f.arrived !== undefined) expect(Math.abs(f.arrived - s.arrived!)).toBeLessThanOrEqual(0.5);
      }
      // A door the simulation had unloading, the feed has unloading, with the same truck.
      const doors = doorStates(live.site);
      for (const d of doorStates(built)) if (d.status === 'unloading') expect(doors.find((x) => x.id === d.id), `${d.id} at ${T}`).toMatchObject({ status: 'unloading', truck: d.truck });
    }
  }, 60_000);

  it('counts what the example feed brings, with its faults of delivery', () => {
    const live = replayed(14400);
    expect(live.stats).toEqual({ messages: 1056, applied: 1052, duplicate: 1, late: 1, invalid: 1, unknown: 1, conflict: 0, tooLarge: 0, dropped: 0 });
    expect(live.problems.map((p) => p.result)).toEqual(['duplicate', 'unknown', 'late', 'invalid']);
    expect(live.problems[1]!.reason).toBe('no truck "X99" is booked');
    expect(live.sources.map((s) => s.id).sort()).toEqual(['LABOUR-1', 'WMS-1', 'YARD-SYS']);
    const s = live.snapshot();
    expect(s.onShift.people).toEqual([]);
    expect(s.stock.reserve!['PALLET-IN']! + s.stock.overflow!['PALLET-IN']!).toBeGreaterThan(100);
  });

  it('doors and trucks by events: at a door, loads, departure, cancellation', () => {
    const live = site();
    const e = sender();
    expect(live.feed([e({ t: 1300, kind: 'truck.arrived', truck: 'R01' }), e({ t: 1400, kind: 'truck.at-door', truck: 'R01', door: 'door-1' }), e({ t: 1900, kind: 'truck.progress', truck: 'R01', unloaded: 15 })])).toEqual(['applied', 'applied', 'applied']);
    // A truck can come straight to the door, without an arrival.
    expect(live.feed(e({ t: 1950, kind: 'truck.at-door', truck: 'R02', door: 'door-2' }))).toEqual(['applied']);
    expect(live.feed(e({ t: 2000, kind: 'truck.cancelled', truck: 'R03' }))).toEqual(['applied']);
    const doors = live.snapshot().doors;
    expect(doors[0]).toMatchObject({ id: 'door-1', status: 'unloading', truck: 'R01', done: 15, total: 22, ready: 2000 + 7 * 60, late: false }); // seven pallets left at the dock's default 60 s
    expect(doors[1]).toMatchObject({ id: 'door-2', status: 'unloading', truck: 'R02', done: 0, total: 18 });
    const trucks = live.snapshot().trucks;
    expect(trucks.find((t) => t.id === 'R02')).toMatchObject({ status: 'at the door', arrived: 1950 });
    expect(trucks.find((t) => t.id === 'R03')!.status).toBe('missing');
    expect(live.feed(e({ t: 2300, kind: 'truck.departed', truck: 'R01' }))).toEqual(['applied']);
    expect(live.snapshot().doors[0]!.status).toBe('free');
    expect(live.snapshot().trucks.find((t) => t.id === 'R01')).toMatchObject({ status: 'left', door: 'door-1', left: 2300, unloaded: 15, late: false });
    // Past its leaveBy with no truck at the door: overdue, and late.
    live.tick(4000);
    expect(live.snapshot().trucks.find((t) => t.id === 'R04')!.status).toBe('overdue');
    live.tick(3000);
    expect(live.now).toBe(4000);
  });

  it('refuses what cannot be so, and says why, without changing anything', () => {
    const live = site();
    const e = sender();
    const one = (m: Record<string, unknown>) => {
      const r = live.feed(e(m))[0];
      return r === 'applied' ? r : `${r}: ${live.problems.at(-1)!.reason}`;
    };
    expect(one({ t: 10, kind: 'truck.arrived', truck: 'R99' })).toBe('unknown: no truck "R99" is booked');
    expect(one({ t: 10, kind: 'truck.arrived', truck: 'R01', at: 'door-1' })).toBe('unknown: no truck "R01" is booked at "door-1"');
    expect(one({ t: 10, kind: 'truck.at-door', truck: 'R01', door: 'door-3' })).toBe('unknown: no door "door-3" (doors: door-1, door-2)');
    // R01 may only go to door-1.
    expect(one({ t: 10, kind: 'truck.at-door', truck: 'R01', door: 'door-2' })).toBe('conflict: truck "R01" is booked at yard, for doors door-1, not at door "door-2"');
    expect(one({ t: 10, kind: 'truck.at-door', truck: 'R02', door: 'door-1' })).toBe('applied');
    expect(one({ t: 20, kind: 'truck.at-door', truck: 'R01', door: 'door-1' })).toBe('conflict: door "door-1" has truck "R02" at it');
    expect(one({ t: 20, kind: 'truck.arrived', truck: 'R02' })).toBe('conflict: truck "R02" has already come (at door-1)');
    expect(one({ t: 20, kind: 'truck.progress', truck: 'R04', unloaded: 1 })).toBe('conflict: truck "R04" is not at a door');
    expect(one({ t: 20, kind: 'truck.departed', truck: 'R02' })).toBe('applied');
    expect(one({ t: 30, kind: 'truck.departed', truck: 'R02' })).toBe('conflict: truck "R02" has left');
    expect(one({ t: 30, kind: 'truck.cancelled', truck: 'R02' })).toBe('conflict: truck "R02" has already come');
    expect(one({ t: 30, kind: 'shift.started', crew: 'pickers' })).toBe('unknown: no crew "pickers" in the scenario');
    expect(one({ t: 30, kind: 'order.loaded', order: 'O1', truck: 'R77' })).toBe('unknown: no truck "R77" is booked');
    expect(one({ t: 30, kind: 'task.started', task: 'T1', person: 'P1' })).toBe('applied');
    expect(one({ t: 30, kind: 'task.started', task: 'T1', person: 'P1' })).toBe('conflict: task "T1" is already under way');
    expect(one({ t: 30, kind: 'stock.moved', item: 'A', from: 'shelf' })).toBe('conflict: only 0 of "A" at "shelf", not 1');
    expect(live.stats.conflict).toBe(8);
    expect(live.stats.unknown).toBe(5);
    expect(live.snapshot().doors.map((d) => d.status)).toEqual(['free', 'free']);
  });

  it('orders by stage, loads on a truck from its orders, tasks and shifts', () => {
    // Loads go on a truck only at a door that loads trucks: door-1 is an outbound door here.
    const sc = structuredClone(SCENARIO);
    const door = sc.nodes.find((n: { id: string }) => n.id === 'door-1');
    door.mode = 'outbound';
    delete door.output;
    delete door.load;
    const ops = structuredClone(OPS);
    for (const a of ops.yards[0].appointments) a.direction = a.doors?.includes('door-1') ? 'outbound' : 'inbound';
    const live = new LiveSite(sc, ops);
    const e = sender();
    live.feed([e({ t: 1300, kind: 'truck.at-door', truck: 'R01', door: 'door-1' })]);
    for (let i = 1; i <= 10; i++) live.feed(e({ t: 1300 + i, kind: 'order.released', order: `O${i}` }));
    for (let i = 1; i <= 7; i++) live.feed(e({ t: 1400 + i, kind: 'order.picked', order: `O${i}` }));
    for (let i = 1; i <= 5; i++) live.feed(e({ t: 1500 + i, kind: 'order.packed', order: `O${i}` }));
    for (let i = 1; i <= 4; i++) live.feed(e({ t: 1600 + i, kind: 'order.loaded', order: `O${i}`, truck: 'R01' }));
    for (let i = 1; i <= 3; i++) live.feed(e({ t: 1700 + i, kind: 'order.shipped', order: `O${i}`, truck: 'R01' }));
    // Told out of order: packed, then picked. It is as far as the furthest.
    live.feed([e({ t: 1750, kind: 'order.packed', order: 'O8' }), e({ t: 1751, kind: 'order.picked', order: 'O8' })]);
    expect(live.order('O8')).toMatchObject({ stage: 'packed', picked: 1751, packed: 1750 });
    // An order heard of first when it ships.
    live.feed(e({ t: 1800, kind: 'order.shipped', order: 'O99' }));
    expect(live.feed(e({ t: 1801, kind: 'order.picked', order: 'O1' }))).toEqual(['conflict']);
    expect(live.snapshot().orders).toEqual({ released: 2, picked: 2, packed: 2, loaded: 1, shipped: 4 });
    expect(live.order('O1')).toMatchObject({ stage: 'shipped', truck: 'R01', released: 1301, picked: 1401, packed: 1501, loaded: 1601, shipped: 1701 });
    expect(live.orders.length).toBe(11);
    // R01 tells no progress of its own: one load per order loaded.
    expect(truckStates(live.site).find((t) => t.id === 'R01')!.loaded).toBe(4);
    live.feed([e({ t: 1900, kind: 'task.started', task: 'M1', vehicle: 'FL-1', person: 'P-101', what: 'put away', to: 'reserve' }), e({ t: 1910, kind: 'task.started', task: 'M2', vehicle: 'FL-2' })]);
    live.feed(e({ t: 1950, kind: 'task.finished', task: 'M1', vehicle: 'FL-1' }));
    live.feed([e({ t: 0, kind: 'shift.started', person: 'P-101' }), e({ t: 0, kind: 'shift.started', crew: 'floor' }), e({ t: 1960, kind: 'shift.started', person: 'P-102' }), e({ t: 1970, kind: 'shift.ended', person: 'P-101' })]);
    const s = live.snapshot();
    expect(s.tasks).toEqual([{ id: 'M2', vehicle: 'FL-2', started: 1910 }]);
    expect(s.finished).toBe(1);
    expect(s.onShift).toEqual({ people: ['P-102'], crews: ['floor'] });
  });
});

describe('order of events and what is refused', () => {
  it('orders by sequence per source: duplicates and late ones are counted, a restart is taken', () => {
    const live = site();
    const ev = (source: string, seq: number, t = 100) => ({ source, seq, t, kind: 'task.started', task: `${source}-${seq}`, person: 'P' });
    expect(live.feed([ev('a', 5), ev('a', 5), ev('a', 4), ev('b', 0), ev('a', 9)])).toEqual(['applied', 'duplicate', 'late', 'applied', 'applied']);
    expect(live.problems.map((p) => p.reason)).toEqual(['seq 5 again', 'seq 4 came after 5']);
    expect(live.sources.find((s) => s.id === 'a')).toMatchObject({ seq: 9, missed: 3 });
    // Fallen by more than 1000: the sender started again.
    live.feed(ev('a', 2000));
    expect(live.feed(ev('a', 3))).toEqual(['applied']);
    // An unknown event does not use up its number: it can come again once it is known.
    expect(live.feed({ source: 'c', seq: 1, t: 1, kind: 'truck.arrived', truck: 'R99' })).toEqual(['unknown']);
    expect(live.feed({ source: 'c', seq: 1, t: 1, kind: 'truck.arrived', truck: 'R01' })).toEqual(['applied']);
  });

  it('never throws on bad input, and keeps to its size caps', () => {
    const live = site();
    const junk: unknown[] = [undefined, null, 0, 'x', '{', [], [null], { source: 1 }, new Uint8Array([0xff, 0xfe]), { source: 's', seq: 0, t: 0, kind: 'truck.arrived', truck: 'R01', __proto__: { x: 1 } }, Object.create({ source: 's', seq: 1, t: 0, kind: 'truck.arrived', truck: 'R01' })];
    for (const j of junk) expect(() => live.feed(j)).not.toThrow();
    expect(live.feed('x'.repeat(WMS_LIMITS.textLength + 1))).toEqual(['tooLarge']);
    expect(live.feed(new Uint8Array(WMS_LIMITS.textLength + 1))).toEqual(['tooLarge']);
    expect(live.feed(Array.from({ length: WMS_LIMITS.batch + 1 }, () => ({})))).toEqual(['tooLarge']);
    expect(live.feed('{"source":"s","seq":5,"t":10,"kind":"truck.arrived","truck":"R02"}')).toEqual(['applied']);
    // Too many sources: the new one is dropped.
    const many = site();
    for (let i = 0; i < WMS_LIMITS.sources; i++) many.feed({ source: `s${i}`, seq: 0, t: 1, kind: 'shift.started', person: 'P' });
    expect(many.feed({ source: 'one more', seq: 0, t: 1, kind: 'shift.started', person: 'P' })).toEqual(['dropped']);
    // The problems kept are the newest 100.
    for (let i = 0; i < 150; i++) live.feed(null);
    expect(live.problems.length).toBe(100);
    expect(live.stats.messages).toBe(live.stats.applied + live.stats.duplicate + live.stats.late + live.stats.invalid + live.stats.unknown + live.stats.conflict + live.stats.tooLarge + live.stats.dropped);
  });

  it('checks its own options, naming the problem', () => {
    expect(() => new LiveSite(SCENARIO, OPS, { mapp: MAP } as never)).toThrow(/unknown option "mapp" \(did you mean "map"\?\)/);
    expect(() => site({ start: 'soon' })).toThrow(/start must be a date and time/);
    expect(() => site({ record: 'yes' })).toThrow(/record must be true or false/);
    expect(() => site({ stock: { reserve: { A: -1 } } })).toThrow(/stock\["reserve"\]\["A"\] must be a whole number/);
    expect(() => new LiveSite(SCENARIO, { operations: 1, docks: { nowhere: {} } })).toThrow(/nowhere/);
    expect(() => site().tick(-1)).toThrow(/t must be seconds/);
    expect(() => site().recorded).toThrow(/record: true/);
  });
});

describe('CSV files', () => {
  it("reads a file in the site's own words, and names the line of a bad row", () => {
    const live = site({ map: MAP });
    const csv = ['System;SeqNo;EventCode;TrailerNo;DoorCode;PalletsOff;Timestamp', 'YARD;1;ARR;R01;;;2026-03-02T06:20:00Z', 'YARD;2;DCK;R01;D01;;2026-03-02T06:25:00Z', 'YARD;3;PRG;R01;;nine;2026-03-02T06:30:00Z', 'YARD;4;PRG;R01;;9;2026-03-02T06:31:00Z', ''].join('\n');
    expect(live.feedCsv(csv, 'gate-0630.csv')).toEqual(['applied', 'applied', 'invalid', 'applied']);
    expect(live.problems[0]!.reason).toBe('gate-0630.csv line 4: unloaded must be a whole number from 0 to 100000');
    expect(live.snapshot().doors[0]).toMatchObject({ truck: 'R01', done: 9 });
    // Without a mapping the header is the event's own field names.
    const plain = site();
    expect(plain.feedCsv('source,seq,t,kind,truck\nyard,0,100,truck.arrived,R01\n')).toEqual(['applied']);
    expect(plain.feedCsv('source,seq,t,kind,truck\n"yard,1,100,truck.arrived,R02\n', 'x.csv')).toEqual(['invalid']);
    expect(plain.problems.at(-1)!.reason).toMatch(/^x\.csv: /);
    expect(plain.feedCsv('x'.repeat(WMS_LIMITS.csvLength + 1))).toEqual(['tooLarge']);
    expect(plain.feedCsv('')).toEqual([]);
  });
});

describe('stock, and startFromState', () => {
  const G2P = JSON.parse(read('examples/scenarios/goods-to-person.json'));
  it('keeps the stock of storage aisles and hands it to startFromState and the stock view', () => {
    const live = new LiveSite(G2P, { operations: 1 }, { stock: { aisle: { 'SKU-A': 5, 'SKU-B': 2 } } });
    const e = sender();
    expect(live.feed(e({ t: 10, kind: 'stock.moved', item: 'SKU-A', qty: 2, from: 'aisle', to: 'pick1' }))).toEqual(['applied']);
    expect(live.feed(e({ t: 11, kind: 'stock.moved', item: 'SKU-C', to: 'aisle' }))).toEqual(['applied']);
    expect(live.feed(e({ t: 12, kind: 'stock.moved', item: 'SKU-B', qty: 3, from: 'aisle' }))).toEqual(['conflict']);
    expect(live.problems[0]!.reason).toBe('only 2 of "SKU-B" at "aisle", not 3');
    expect(live.snapshot().stock).toEqual({ aisle: { 'SKU-A': 3, 'SKU-B': 2, 'SKU-C': 1 }, pick1: { 'SKU-A': 2 } });
    const state = live.observedState();
    expect(state.storage!.aisle!.map((l) => l.data!.sku)).toEqual(['SKU-A', 'SKU-A', 'SKU-A', 'SKU-B', 'SKU-B', 'SKU-C']);
    const { built } = live.startFromState({ seed: 3 });
    const aisle = built.nodes.get('aisle') as StorageAisle;
    expect(aisle.stored).toBe(6);
    const view = stockState(live.site, { item: 'SKU-A' });
    expect(view.aisles[0]).toMatchObject({ id: 'aisle', stored: 6, item: 3 });
    expect(view.items.map((i) => [i.sku, i.stored])).toEqual([
      ['SKU-A', 3],
      ['SKU-B', 2],
      ['SKU-C', 1],
    ]);
    // An aisle holds no more than its places.
    const room = aisle.slotCount - 6;
    expect(live.feed(e({ t: 13, kind: 'stock.moved', item: 'SKU-D', qty: room + 1, to: 'aisle' }))).toEqual(['conflict']);
    expect(live.problems.at(-1)!.reason).toBe(`aisle "aisle" has ${room} free places, not ${room + 1}`);
  });
});

describe('forecasts from the site as it is', () => {
  it('a truck at a door goes on with the loads it has left, and is not queued again', () => {
    const live = replayed(5400);
    // R05 is at door-2 with 12 of its 22 pallets off; R01, R02 and R04 have left; R03 never came.
    const r05 = live.snapshot().trucks.find((t) => t.id === 'R05')!;
    expect(r05).toMatchObject({ status: 'at the door', door: 'door-2', unloaded: 12 });
    const input = live.forecastInput();
    const booked = input.operations.yards![0]!.appointments!;
    expect(booked.map((a) => a.id)).toEqual(['R05', 'R06', 'R07', 'R08', 'R09', 'R10', 'R11', 'R12', 'R13', 'R14']);
    expect(booked[0]).toMatchObject({ id: 'R05', loads: 10, doors: ['door-2'] });
    expect(booked[0]!.at + (booked[0]!.delay ?? 0)).toBe(live.now);
    expect(input.arrivals).toEqual([{ truck: 'R05', came: live.now }]);
    expect(input.finished.map((f) => f.id)).toEqual(['R01', 'R02', 'R03', 'R04']);

    const f = live.forecastTrucks({ seeds: [1, 2, 3] });
    const t = (id: string) => f.trucks.find((x) => x.id === id)!;
    expect(f.now).toBe(live.now);
    expect(t('R05')).toMatchObject({ now: 'at the door', door: 'door-2', booked: OPS.yards[0].appointments[4].at });
    // Ten pallets at the dock's 60 s, after backing up again (60 s): not 22 pallets, nor a wait for a door.
    expect(t('R05').leaves.early!).toBeGreaterThanOrEqual(live.now + 10 * 60);
    expect(t('R05').leaves.latest!).toBeLessThanOrEqual(live.now + 60 + 10 * 60 + 60);
    expect(t('R05').late!.share).toBe(0);
    // What has happened is known, with no range.
    const r01 = truckStates(live.site).find((x) => x.id === 'R01')!;
    expect(t('R01')).toMatchObject({ now: 'left', door: 'door-1', leaves: { early: r01.left, middle: r01.left, latest: r01.left }, late: { share: 0, low: 0, high: 0 } });
    expect(t('R03')).toMatchObject({ now: 'missing', missing: { share: 1, low: 1, high: 1 }, leaves: {} });
    expect(t('R06').now).toBe('due');
    // Soonest leaveBy first, every booked truck once.
    expect(f.trucks.map((x) => x.id)).toEqual(OPS.yards[0].appointments.map((a: { id: string }) => a.id));
    expect(() => live.forecastTrucks({ now: 10 } as never)).toThrow(/unknown option "now"/);
  }, 60_000);

  it('a truck waiting in the yard comes at now, and one at a both door that is being loaded keeps only what it has left to take', () => {
    const scenario = { version: 1, seed: 1, duration: 7200, nodes: [{ type: 'dock', id: 'turn', position: [0, 0, 0], mode: 'inbound', interval: 7200, capacity: 20, handlingTime: 20 }, { type: 'sink', id: 'sink' }, { type: 'source', id: 'feed', interval: 15, output: 'turn' }] };
    scenario.nodes[0] = { ...scenario.nodes[0], output: 'sink' } as never;
    const ops = { operations: 1, docks: { turn: { mode: 'both', appointments: [{ id: 'B1', at: 600, loads: 10, takes: 8, leaveBy: 4000 }, { id: 'B2', at: 900, loads: 6, takes: 4, leaveBy: 5000 }] } } };
    const live = new LiveSite(scenario, ops);
    const e = sender();
    live.feed([e({ t: 600, kind: 'truck.at-door', truck: 'B1', door: 'turn' }), e({ t: 900, kind: 'truck.progress', truck: 'B1', unloaded: 10, loaded: 3 }), e({ t: 950, kind: 'truck.arrived', truck: 'B2' })]);
    expect(live.snapshot().doors[0]).toMatchObject({ status: 'loading', truck: 'B1', done: 3, total: 8, next: { truck: 'B2', waiting: true } });
    const list = live.forecastInput().operations.docks!.turn!.appointments!;
    expect(list[0]).toMatchObject({ id: 'B1', direction: 'outbound', loads: 5 });
    expect(list[0]!.takes).toBeUndefined();
    expect(list[1]).toMatchObject({ id: 'B2', loads: 6, takes: 4 });
    const f = live.forecastTrucks({ seeds: [1, 2] });
    expect(f.trucks.map((x) => [x.id, x.now])).toEqual([
      ['B1', 'at the door'],
      ['B2', 'waiting'],
    ]);
    expect(f.trucks[1]!.leaves.middle!).toBeGreaterThan(f.trucks[0]!.leaves.middle!);
  });

  it('a truck at a door with all its loads done, not yet gone, leaves the door now: no throw from forecastTrucks or tryChanges', async () => {
    const dock = (id: string, z: number) => ({ type: 'dock', id, position: [0, 0, z], mode: 'inbound', interval: 3600, capacity: 20, handlingTime: 30, output: 'out' });
    const scenario = { version: 1, seed: 1, duration: 14400, nodes: [dock('door-1', 0), dock('door-2', 6), { type: 'sink', id: 'out' }] };
    const ops = { operations: 1, yards: [{ id: 'yard', doors: ['door-1', 'door-2'], appointments: [{ id: 'T1', at: 1800, loads: 20, leaveBy: 4800 }, { id: 'T2', at: 2400, loads: 12, leaveBy: 6000 }] }] };
    const live = new LiveSite(scenario, ops);
    const e = sender();
    expect(live.feed([e({ t: 1800, kind: 'truck.at-door', truck: 'T1', door: 'door-1' }), e({ t: 2000, kind: 'truck.progress', truck: 'T1', unloaded: 20 })])).toEqual(['applied', 'applied']);
    const input = live.forecastInput();
    expect(input.doneAtDoor).toEqual([{ id: 'T1', at: 'yard' }]);
    expect(input.operations.yards![0]!.appointments!.map((a) => a.id)).toEqual(['T2']);
    expect(input.arrivals).toEqual([]);
    const f = live.forecastTrucks({ seeds: [1, 2] });
    expect(f.trucks.find((x) => x.id === 'T1')).toMatchObject({ now: 'at the door', door: 'door-1', leaves: { early: 2000, middle: 2000, latest: 2000 }, late: { share: 0 } });
    expect(f.trucks.map((x) => x.id)).toEqual(['T1', 'T2']);
    await breathe();
    expect(live.tryChanges([{ name: 'as it is', changes: [] }], { seeds: [1, 2], duration: 9000 }).results).toHaveLength(1);
    // With every truck done or gone, the forecast still answers.
    live.feed([e({ t: 2400, kind: 'truck.at-door', truck: 'T2', door: 'door-2' }), e({ t: 2500, kind: 'truck.progress', truck: 'T2', unloaded: 12 })]);
    expect(live.forecastTrucks({ seeds: [1] }).trucks.map((x) => [x.id, x.now])).toEqual([
      ['T1', 'at the door'],
      ['T2', 'at the door'],
    ]);
  }, 60_000);

  it('truck.progress is a running total: one that falls, or goes over the loads booked, is a conflict', () => {
    const live = site();
    const e = sender();
    const one = (m: Record<string, unknown>) => {
      const r = live.feed(e(m))[0];
      return r === 'applied' ? r : `${r}: ${live.problems.at(-1)!.reason}`;
    };
    expect(one({ t: 1400, kind: 'truck.at-door', truck: 'R01', door: 'door-1' })).toBe('applied');
    expect(one({ t: 1500, kind: 'truck.progress', truck: 'R01', unloaded: 10 })).toBe('applied');
    expect(one({ t: 1600, kind: 'truck.progress', truck: 'R01', unloaded: 5 })).toBe('conflict: truck "R01" unloaded 5, below the 10 told before (progress is a running total)');
    expect(one({ t: 1700, kind: 'truck.progress', truck: 'R01', unloaded: 25 })).toBe('conflict: truck "R01" unloaded 25, over the 22 loads it is booked for');
    expect(one({ t: 1800, kind: 'truck.progress', truck: 'R01', unloaded: 22 })).toBe('applied');
    expect(live.snapshot().doors[0]).toMatchObject({ done: 22, total: 22 });
  });

  it('tryChanges and planAgainstActual start from the site as it is', async () => {
    const live = replayed(5000);
    const due = live.forecastInput({ due: true }).operations.yards![0]!.appointments!;
    // R06 is booked at 5250, after now: as it was. A due truck whose booking had passed would be booked on to now.
    expect(due.find((a) => a.id === 'R06')!.delay).toBeUndefined();
    const r = live.tryChanges([{ name: 'a fourth forklift', changes: [{ add: 'forklifts' }] }], { seeds: [1, 2], duration: 9000 });
    expect(r.results[0]!.name).toBe('a fourth forklift');
    expect(r.results[0]!.differences.length).toBeGreaterThan(0);
    await breathe(); // tryChanges and planAgainstActual each run seconds on a CI runner: let the worker answer between them
    const plan = live.planAgainstActual({ seeds: [1, 2], every: 1800 });
    expect(plan.now).toBe(live.now);
    expect(() => live.planAgainstActual({ arrivals: [] } as never)).toThrow(/unknown option "arrivals"/);
    expect(live.arrivals().find((a) => a.truck === 'R03')).toEqual({ truck: 'R03', missing: true });
  }, 60_000);
});

describe('recording and replay', () => {
  it('a recording replays to the same state, at once or step by step, through the handler and CSV too', () => {
    const live = site({ map: MAP, record: true });
    const onMessage = live.handler();
    const half = FEED.filter((r) => r.at <= 7000);
    for (const r of half) {
      live.tick(r.at);
      onMessage(r.topic ?? '', r.payload);
    }
    live.feedCsv('System,SeqNo,EventCode,TrailerNo,Timestamp\nYARD-SYS,900,ARR,R14,2026-03-02T07:57:00Z\n', 'late-gate.csv');
    live.tick(7200);
    const text = live.recording();
    const records = parseWmsRecording(text);
    expect(records.length).toBe(half.length + 1);
    expect(records.at(-1)).toMatchObject({ topic: 'csv:late-gate.csv' });

    const again = site({ map: MAP });
    new WmsReplay(again, records).to(7200);
    expect(again.snapshot()).toEqual(live.snapshot());
    expect(again.stats).toEqual(live.stats);
    expect(again.problems).toEqual(live.problems);

    const steps = site({ map: MAP });
    const replay = new WmsReplay(steps, records);
    for (let t = 0; t <= 7200; t += 97) replay.to(t);
    replay.to(7200);
    expect(replay.done).toBe(true);
    expect(steps.snapshot()).toEqual(live.snapshot());
  });

  it('the same feed twice gives the same forecast', async () => {
    const a = replayed(6000).forecastTrucks({ seeds: [4, 5] });
    await breathe();
    const b = replayed(6000).forecastTrucks({ seeds: [4, 5] });
    expect(a).toEqual(b);
  }, 60_000);

  it('a lost event, left out of the replay, shows', () => {
    const lost = FEED.findIndex((r) => (r.payload as { EventCode?: string }).EventCode === 'DEP');
    const live = site({ map: MAP });
    new WmsReplay(live, FEED, { skip: (_, i) => i === lost }).to(FEED[lost]!.at + 1);
    expect(live.snapshot().doors.some((d) => d.status === 'unloading' && d.done === d.total)).toBe(true);
  });

  it('reads recordings strictly, naming the line', () => {
    expect(() => parseWmsRecording('{"at": 1, "payload": {}}\n{"at": 0, "payload": {}}')).toThrow(/line 2: at 0 is before the line above/);
    expect(() => parseWmsRecording('{"at": 1}')).toThrow(/line 1: no payload/);
    expect(() => parseWmsRecording('{"at": 1, "payload": 1, "when": 2}')).toThrow(/line 1: unknown key "when"/);
    expect(() => parseWmsRecording('nope')).toThrow(/line 1: not JSON/);
    expect(parseWmsRecording('# a comment\n\n{"at": 0, "topic": "x", "payload": null}\n')).toEqual([{ at: 0, topic: 'x', payload: null }]);
    expect(() => new WmsReplay(site(), [{ at: 2, payload: 1 }, { at: 1, payload: 1 }])).toThrow(/records\[1\]\.at is before/);
    expect(() => new WmsReplay(site(), [], { start: -1 })).toThrow(/start must be/);
    expect(() => new WmsReplay({} as never, [])).toThrow(/needs a LiveSite/);
  });
});
