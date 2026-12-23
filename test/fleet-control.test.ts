import { describe, expect, it } from 'vitest';
import { type Fleet, LiveFleet, Simulation, buildScenario, connectMqtt, vda5050Report, vda5050Topic } from '../src/core/index.js';
import {
  type FleetControlOptions,
  FleetController,
  FleetOrderBridge,
  MemoryBroker,
  SimulatedVda5050Vehicle,
  type Vda5050Edge,
  type Vda5050Node,
  type Vda5050Transport,
  connectVda5050Mqtt,
  insidePolygon,
  orderBodyProblems,
  topicMatches,
} from '../src/fleet-control/index.js';
import { checkSchema } from './helpers/json-schema-lite.js';
import { startTestBroker } from './helpers/mqtt-broker.js';

type Loose = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const { readFileSync } = (await import('node:fs' as string)) as Loose;
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8') as string;
const SCHEMA = JSON.parse(read('schema/vda5050-order-subset.json'));

const SQUARE: [number, number][] = [
  [0, 0],
  [20, 0],
  [20, 20],
  [0, 20],
];

/** Nodes and edges along points [id, x, y], the first `released` released. */
function body(points: [string, number, number][], released = points.length, first = 0): { nodes: Vda5050Node[]; edges: Vda5050Edge[] } {
  const nodes = points.map(([id, x, y], i): Vda5050Node => ({ nodeId: id, sequenceId: first + 2 * i, released: i < released, nodePosition: { x, y, mapId: 'hall' }, actions: [] }));
  const edges = points.slice(1).map(([id], i): Vda5050Edge => ({ edgeId: `${points[i]![0]}-${id}`, sequenceId: first + 2 * i + 1, released: i + 1 < released, startNodeId: points[i]![0], endNodeId: id, actions: [] }));
  return { nodes, edges };
}

/** A controller, two allow-listed simulated vehicles and a broker, on a clock the test moves. */
function rig(opts: Partial<FleetControlOptions> = {}, vehicles = true) {
  const broker = new MemoryBroker({ autoFlush: false });
  const clock = { t: 0 };
  const alarms: string[] = [];
  const c = new FleetController({
    transport: broker.client(),
    enabled: true,
    mode: 'live',
    vehicles: [
      { manufacturer: 'testco', serialNumber: 'v1' },
      { manufacturer: 'testco', serialNumber: 'v2' },
    ],
    mapId: 'hall',
    geofence: [{ id: 'hall', polygon: SQUARE }],
    now: () => clock.t,
    timestamp: () => '2026-01-01T00:00:00.000Z',
    onAlarm: (a) => alarms.push(`${a.serialNumber} ${a.kind}`),
    ...opts,
  });
  const sims = vehicles
    ? (['v1', 'v2'] as const).map((s, i) => new SimulatedVda5050Vehicle({ transport: broker.client(), manufacturer: 'testco', serialNumber: s, mapId: 'hall', start: { x: 1, y: 1 + 5 * i, nodeId: `s${i}` }, speed: 1, handlingTime: 2, timestamp: () => '2026-01-01T00:00:00.000Z' }))
    : [];
  const advance = (seconds: number, dt = 0.5) => {
    for (let k = 0; k < Math.round(seconds / dt); k++) {
      clock.t += dt;
      for (const s of sims) s.step(clock.t);
      broker.flush();
      c.tick();
    }
  };
  // Let the vehicles say where they are.
  advance(0.5);
  const sent = (topic = '/order') => broker.log.filter(([t]) => t.endsWith(topic) && !t.includes('/state'));
  return { broker, clock, c, sims, advance, alarms, sent };
}

const A: [string, number, number][] = [
  ['s0', 1, 1],
  ['a', 5, 1],
  ['b', 10, 1],
];

describe('fleet-control: off by default, dry-run first', () => {
  it('sends nothing unless enabled AND live; dry-run logs what it would send', () => {
    for (const opts of [{ enabled: undefined, mode: undefined }, { enabled: true, mode: undefined }, { enabled: false, mode: 'live' as const }, { enabled: true, mode: 'dry-run' as const }]) {
      const r = rig(opts);
      expect(r.c.live).toBe(false);
      const res = r.c.newOrder('v1', body(A));
      expect(res.sent).toBe(false);
      expect(res.outcome).toBe(opts.enabled ? 'dry-run' : 'disabled');
      expect(res.message?.serialNumber).toBe('v1');
      r.c.stop();
      r.advance(2);
      expect(r.sent('/order')).toEqual([]);
      expect(r.sent('/instantActions')).toEqual([]);
      expect(r.sims[0]!.x).toBe(1);
      expect(r.c.audit.map((a) => a.outcome)).toEqual([opts.enabled ? 'dry-run' : 'disabled', opts.enabled ? 'dry-run' : 'disabled']);
      expect(r.c.safetySummary()).toMatch(/nothing is published/);
    }
    const live = rig();
    expect(live.c.live).toBe(true);
    expect(live.c.newOrder('v1', body(A)).sent).toBe(true);
    expect(live.sent('/order')).toHaveLength(1);
    expect(live.c.safetySummary()).toMatch(/LIVE: messages are published/);
  });

  it('checks its options and names the problem', () => {
    const base: FleetControlOptions = { vehicles: [{ manufacturer: 'm', serialNumber: 's' }], mapId: 'hall', geofence: [{ polygon: SQUARE }] };
    expect(() => new FleetController({ ...base, enabled: true, mode: 'live' })).toThrow(/live mode needs a transport/);
    expect(() => new FleetController({ ...base, mode: 'go' as never })).toThrow(/mode must be "dry-run" or "live"/);
    expect(() => new FleetController({ ...base, enabled: 'yes' as never })).toThrow(/enabled must be true or false/);
    expect(() => new FleetController({ ...base, vehicles: [] })).toThrow(/allow-list/);
    expect(() => new FleetController({ ...base, vehicles: [{ manufacturer: 'm', serialNumber: 'a/+' }] })).toThrow(/serialNumber must be a topic level/);
    expect(() => new FleetController({ ...base, vehicles: [base.vehicles[0]!, base.vehicles[0]!] })).toThrow(/listed twice/);
    expect(() => new FleetController({ ...base, geofence: [] })).toThrow(/geofence must be a non-empty list/);
    expect(() => new FleetController({ ...base, geofence: [{ polygon: [[0, 0], [1, 1]] }] })).toThrow(/at least 3 corners/);
    expect(() => new FleetController({ ...base, limits: { maxBaseNodes: 9, maxNodes: 4 } })).toThrow(/maxBaseNodes \(9\) must not be over limits.maxNodes \(4\)/);
    expect(() => new FleetController({ ...base, limits: { perVehicle: { messages: 0, seconds: 1 } } })).toThrow(/perVehicle.messages must be a whole number/);
    expect(() => new FleetController({ ...base, watchdog: { stateTimout: 3 } as never })).toThrow(/unknown key "stateTimout" \(did you mean "stateTimeout"\?\)/);
    expect(() => new FleetController({ ...base, enabeld: true } as never)).toThrow(/unknown option "enabeld" \(did you mean "enabled"\?\)/);
  });
});

describe('fleet-control: guards', () => {
  it('allow-list: other vehicles never get orders, and stop() leaves them alone', () => {
    const r = rig();
    const res = r.c.newOrder('intruder', body(A));
    expect(res).toMatchObject({ outcome: 'suppressed', reason: 'not on the allow-list' });
    expect(r.c.instantAction('intruder', 'startPause').outcome).toBe('suppressed');
    r.c.newOrder('v1', body(A));
    r.c.stop();
    const topics = r.broker.log.map(([t]) => t).filter((t) => /\/(order|instantActions)$/.test(t));
    expect(topics.every((t) => t.includes('/testco/v1/'))).toBe(true);
    // A state from a vehicle off the list (or with a listed serial number under another manufacturer) is not read.
    r.c.handleMessage('uagv/v2/otherco/v1/state', { headerId: 99, safetyState: { eStop: 'MANUAL', fieldViolation: false } });
    r.c.handleMessage('uagv/v2/testco/intruder/state', { headerId: 1, safetyState: { eStop: 'MANUAL', fieldViolation: false } });
    expect(r.alarms).toEqual([]);
  });

  it('needs a fresh state from the vehicle before it orders it', () => {
    const r = rig({}, false);
    expect(r.c.newOrder('v1', body(A)).reason).toMatch(/no fresh state: no state heard from it yet/);
    expect(r.sent()).toEqual([]);
  });

  it('rate limits per vehicle and for the fleet; stopping messages are never limited', () => {
    const r = rig({ limits: { perVehicle: { messages: 2, seconds: 10 }, global: { messages: 3, seconds: 10 } } });
    const p = r.c.newOrder('v1', body(A, 2));
    expect(p.sent).toBe(true);
    expect(r.c.updateOrder('v1', body([['a', 5, 1], ['b', 10, 1]], 2, 2)).sent).toBe(true);
    const third = r.c.updateOrder('v1', body([['b', 10, 1], ['a', 5, 1]], 2, 4));
    expect(third).toMatchObject({ sent: false, reason: 'rate limit: 2 messages in 10 s to this vehicle' });
    expect(r.c.newOrder('v2', body([['s1', 1, 6], ['c', 1, 9]])).sent).toBe(true);
    r.advance(10);
    // After the window the vehicle may have the update (a new id: the suppressed one was never sent).
    const later = r.c.updateOrder('v1', body([['b', 10, 1], ['a', 5, 1]], 2, 4));
    expect(later.sent).toBe(true);
    expect((later.message as Loose).orderUpdateId).toBe(2);
    // The stop switch goes through whatever the rate.
    expect(r.c.stop().map((x) => x.outcome)).toEqual(['sent', 'sent']);
  });

  it('global rate limit', () => {
    const r = rig({ limits: { perVehicle: { messages: 5, seconds: 10 }, global: { messages: 1, seconds: 10 } } });
    expect(r.c.newOrder('v1', body(A)).sent).toBe(true);
    expect(r.c.newOrder('v2', body([['s1', 1, 6], ['c', 1, 9]])).reason).toBe('rate limit: 1 messages in 10 s to the fleet');
  });

  it('limits the order length, the horizon, the speed and the edge length', () => {
    const r = rig({ limits: { maxNodes: 4, maxBaseNodes: 2, maxSpeed: 1, maxEdgeLength: 6 } });
    const long: [string, number, number][] = [['s0', 1, 1], ['a', 3, 1], ['b', 5, 1], ['c', 7, 1], ['d', 9, 1]];
    expect(r.c.newOrder('v1', body(long, 2)).reason).toBe('too long: 5 nodes, over limits.maxNodes 4');
    expect(r.c.newOrder('v1', body(long.slice(0, 4), 3)).reason).toBe('horizon: 3 released nodes, over limits.maxBaseNodes 2');
    const fast = body(long.slice(0, 2), 2);
    fast.edges[0]!.maxSpeed = 2;
    expect(r.c.newOrder('v1', fast).reason).toBe('limit: edge "s0-a" allows 2 m/s, over the limit of 1 m/s');
    expect(r.c.newOrder('v1', body([['s0', 1, 1], ['far', 9, 1]], 2)).reason).toBe('limit: edge "s0-far" is 8.0 m long, over the limit of 6 m');
    const ok = r.c.newOrder('v1', body(long.slice(0, 4), 2));
    expect(ok.sent).toBe(true);
    // Edges without a speed get the limit.
    expect((ok.message as Loose).edges.map((e: Vda5050Edge) => e.maxSpeed)).toEqual([1, 1, 1]);
  });

  it('geofence: every node, and every point of every edge, inside a zone on the right map', () => {
    // An L-shaped hall: (1,1) to (1,15) and (1,1) to (15,1) are inside; the diagonal between their ends is not.
    const L: [number, number][] = [[0, 0], [16, 0], [16, 3], [3, 3], [3, 16], [0, 16]];
    const r = rig({ geofence: [{ id: 'L', polygon: L }] });
    expect(insidePolygon(15, 1, L)).toBe(true);
    expect(insidePolygon(10, 10, L)).toBe(false);
    expect(r.c.newOrder('v1', body([['s0', 1, 1], ['x', 30, 1]])).reason).toBe('geofence: node "x" at (30, 1) is outside the geofence');
    expect(r.c.newOrder('v1', body([['s0', 1, 1], ['a', 15, 1], ['b', 1, 15]])).reason).toMatch(/^geofence: the edge from "a" to "b" leaves the geofence near/);
    const other = body([['s0', 1, 1], ['a', 2, 1]]);
    other.nodes[1]!.nodePosition!.mapId = 'yard';
    expect(r.c.newOrder('v1', other).reason).toBe('geofence: node "a" is on map "yard", not "hall"');
    const noPos = body([['s0', 1, 1], ['a', 2, 1]]);
    delete noPos.nodes[1]!.nodePosition;
    expect(r.c.newOrder('v1', noPos).reason).toMatch(/node "a" has no nodePosition/);
    expect(r.c.newOrder('v1', body([['s0', 1, 1], ['a', 15, 1], ['a2', 1, 1], ['b', 1, 15]])).sent).toBe(true);
  });

  it('approval hook: the host approves each order; no or an error suppresses it', () => {
    const asked: [string, boolean, number][] = [];
    let answer: boolean | 'throw' = false;
    const r = rig({
      confirm: (q) => {
        asked.push([q.serialNumber, q.update, q.order.orderUpdateId]);
        if (answer === 'throw') throw new Error('operator away');
        return answer;
      },
    });
    expect(r.c.newOrder('v1', body(A, 2)).reason).toBe('not approved by the host');
    answer = 'throw';
    expect(r.c.newOrder('v1', body(A, 2)).reason).toBe('not approved: the approval hook threw: operator away');
    answer = true;
    expect(r.c.newOrder('v1', body(A, 2)).sent).toBe(true);
    expect(r.c.updateOrder('v1', body([['a', 5, 1], ['b', 10, 1]], 2, 2)).sent).toBe(true);
    expect(asked).toEqual([['v1', false, 0], ['v1', false, 0], ['v1', false, 0], ['v1', true, 1]]);
    // Stopping needs no approval.
    asked.length = 0;
    expect(r.c.stop()[0]!.sent).toBe(true);
    expect(asked).toEqual([]);
    expect(r.sent()).toHaveLength(2);
  });
});

describe('fleet-control: watchdog', () => {
  it('a vehicle that goes silent is held with an alarm, and released only by the host with a fresh state', () => {
    const r = rig({ watchdog: { stateTimeout: 3 } });
    r.sims[0]!.setSilent(true);
    r.advance(2);
    expect(r.alarms).toEqual([]);
    r.advance(2);
    expect(r.alarms).toEqual(['v1 state-lost']);
    expect(r.c.newOrder('v1', body(A)).reason).toMatch(/^held: state-lost: no state for 3\.\d s \(limit 3 s\)/);
    expect(() => r.c.clearHold('v1')).toThrow(/v1 cannot be released: its last state is .* old/);
    // v2 is unaffected.
    expect(r.c.newOrder('v2', body([['s1', 1, 6], ['c', 1, 9]])).sent).toBe(true);
    r.sims[0]!.setSilent(false);
    r.advance(1);
    expect(r.c.newOrder('v1', body(A)).reason).toMatch(/^held/);
    r.c.clearHold('v1');
    expect(r.c.newOrder('v1', body(A)).sent).toBe(true);
  });

  it('a silent vehicle is caught at the next order even without tick()', () => {
    const r = rig({ watchdog: { stateTimeout: 3 } });
    r.sims[0]!.setSilent(true);
    r.clock.t += 5;
    expect(r.c.newOrder('v1', body(A)).reason).toMatch(/^no fresh state: its last state is 5\.\d s old/);
    expect(r.alarms).toEqual(['v1 state-lost']);
  });

  it('an emergency stop, a FATAL error, manual mode or a lost connection hold the vehicle; the order in hand is not followed up', () => {
    const r = rig();
    expect(r.c.newOrder('v1', body(A, 2)).sent).toBe(true);
    r.advance(1);
    r.sims[0]!.setEmergencyStop(true);
    r.advance(0.5);
    expect(r.alarms).toEqual(['v1 e-stop']);
    expect(r.c.updateOrder('v1', body([['a', 5, 1], ['b', 10, 1]], 2, 2)).reason).toBe('held: e-stop: emergency stop (MANUAL) (the host must call clearHold())');
    expect(() => r.c.clearHold('v1')).toThrow(/reports an emergency stop/);
    r.sims[0]!.setEmergencyStop(false);
    r.advance(0.5);
    r.c.clearHold('v1');
    r.sims[1]!.setError({ errorType: 'driveFault', errorLevel: 'FATAL', errorDescription: 'motor' });
    r.sims[0]!.setManual(true);
    r.advance(0.5);
    expect(r.alarms).toEqual(['v1 e-stop', 'v1 not-automatic', 'v2 fatal-error']);
    r.c.handleMessage('uagv/v2/testco/v2/connection', { connectionState: 'CONNECTIONBROKEN' });
    expect(r.c.alarms.at(-1)).toMatchObject({ serialNumber: 'v2', kind: 'connection', text: 'connection is CONNECTIONBROKEN' });
  });

  it('stopAllOnAlarm: one alarm stops every vehicle', () => {
    const r = rig({ watchdog: { stopAllOnAlarm: true } });
    r.c.newOrder('v1', body(A, 2));
    r.c.newOrder('v2', body([['s1', 1, 6], ['c', 1, 9]]));
    r.sims[1]!.setEmergencyStop(true);
    r.advance(0.5);
    expect(r.c.isStopped).toBe(true);
    expect(r.sent('/instantActions')).toHaveLength(2);
    expect(r.c.newOrder('v1', body([['b', 10, 1], ['a', 5, 1]])).reason).toMatch(/^stopped: alarm on v2: emergency stop/);
  });
});

describe('fleet-control: stop switch', () => {
  it('pauses and cancels every vehicle it ordered, refuses orders until resume(), and the vehicles stop', () => {
    const r = rig();
    r.c.newOrder('v1', body(A));
    r.c.newOrder('v2', body([['s1', 1, 6], ['c', 1, 12]]));
    r.advance(2);
    expect(r.sims[0]!.x).toBeGreaterThan(1.5);
    const sent = r.c.stop('test');
    // The stop reaches the vehicles with the next delivery: from then on they stand.
    r.broker.flush();
    const x = r.sims[0]!.x;
    expect(sent.map((s) => s.outcome)).toEqual(['sent', 'sent']);
    expect((sent[0]!.message as Loose).actions.map((a: Loose) => a.actionType)).toEqual(['startPause', 'cancelOrder']);
    r.advance(3);
    expect(r.sims[0]!.x).toBeCloseTo(x, 5);
    expect(r.sims[1]!.current?.nodesLeft).toBe(0);
    expect(r.c.newOrder('v1', body([['s0', 1, 1]])).reason).toBe('stopped: test (the host must call resume())');
    expect(r.c.instantAction('v1', 'stopPause').reason).toMatch(/^stopped/);
    // Stopping actions are still allowed.
    expect(r.c.instantAction('v1', 'cancelOrder').sent).toBe(true);
    const back = r.c.resume();
    expect(back.map((b) => (b.message as Loose).actions[0].actionType)).toEqual(['stopPause', 'stopPause']);
    r.advance(0.5);
    const at = r.sims[0]!;
    const here: [string, number, number] = [at.state().lastNodeId!, at.x, at.y];
    expect(r.c.newOrder('v1', body([here, ['z', at.x, at.y + 2]])).sent).toBe(true);
    r.advance(3);
    expect(r.sims[0]!.y).toBeCloseTo(here[2] + 2, 5);
  });

  it('a held vehicle stays paused after resume()', () => {
    const r = rig();
    r.c.newOrder('v1', body(A));
    r.c.stop();
    r.sims[0]!.setEmergencyStop(true);
    r.advance(0.5);
    expect(r.c.resume()[0]).toMatchObject({ outcome: 'suppressed' });
  });
});

describe('fleet-control: order ids', () => {
  it('an order lost on the way: busy until cancelOrder is sent and the vehicle reports no order; then a new order may go', () => {
    const clock = { t: 0 };
    let hid = 0;
    const published: string[] = [];
    // QoS 0: the broker takes the order, the vehicle never gets it.
    const c = new FleetController({
      transport: { publish: (topic: string) => void published.push(topic), subscribe: () => () => {} },
      enabled: true,
      mode: 'live',
      vehicles: [{ manufacturer: 'testco', serialNumber: 'v1' }],
      mapId: 'hall',
      geofence: [{ id: 'hall', polygon: SQUARE }],
      now: () => clock.t,
      timestamp: () => '2026-01-01T00:00:00.000Z',
    });
    const idle = () =>
      c.handleMessage('uagv/v2/testco/v1/state', { headerId: ++hid, timestamp: '2026-01-01T00:00:00.000Z', version: '2.0.0', manufacturer: 'testco', serialNumber: 'v1', orderId: '', orderUpdateId: 0, lastNodeId: 's0', lastNodeSequenceId: 0, nodeStates: [], edgeStates: [], actionStates: [], driving: false, operatingMode: 'AUTOMATIC', errors: [], batteryState: { batteryCharge: 80, charging: false }, safetyState: { eStop: 'NONE', fieldViolation: false }, agvPosition: { x: 1, y: 1, theta: 0, mapId: 'hall', positionInitialized: true } });
    idle();
    expect(c.newOrder('v1', body(A)).sent).toBe(true);
    for (let i = 0; i < 3; i++) (clock.t += 1), idle();
    // Not finished with an order it never reports: a new one is refused, and the reason says what helps.
    expect(c.newOrder('v1', body(A)).reason).toMatch(/^busy: .*send cancelOrder and wait until the vehicle reports no order/);
    expect(c.instantAction('v1', 'cancelOrder').sent).toBe(true);
    (clock.t += 1), idle();
    expect(c.idle('v1')).toBe(true);
    expect(c.newOrder('v1', body(A)).sent).toBe(true);
    // The new order is again not reported: busy again until another cancel (the old cancel does not carry over).
    (clock.t += 1), idle();
    expect(c.newOrder('v1', body(A)).outcome).toBe('suppressed');
  });

  it('updates count up from 0, start where the last base ended, and the same message is never sent twice', () => {
    const r = rig();
    const first = r.c.newOrder('v1', body(A, 2));
    const id = (first.message as Loose).orderId;
    expect(id).toBe('of3d-v1-1');
    const u1 = r.c.updateOrder('v1', body([['a', 5, 1], ['b', 10, 1]], 2, 2));
    expect(u1.message).toMatchObject({ orderId: id, orderUpdateId: 1, headerId: 2 });
    expect(r.c.sendOrder('v1', { orderId: id, orderUpdateId: 1, ...body([['b', 10, 1]], 1, 4) }).reason).toMatch(/^duplicate: order "of3d-v1-1" update 1 was already sent/);
    expect(r.c.sendOrder('v1', { orderId: id, orderUpdateId: 0, ...body([['b', 10, 1]], 1, 4) }).reason).toBe('not incremented: update 0 of "of3d-v1-1" is below the last sent (1)');
    expect(r.c.sendOrder('v1', { orderId: id, orderUpdateId: 5, ...body([['a', 5, 1], ['b', 10, 1]], 2, 2) }).reason).toMatch(/update must start at the last released node of the order, "b" \(sequence 4\)/);
    expect(r.c.newOrder('v1', body([['s0', 1, 1], ['a', 5, 1]])).reason).toMatch(/^busy: the vehicle has not finished order "of3d-v1-1"/);
    expect(r.c.sendOrder('v1', { orderId: 'mine', orderUpdateId: 3, ...body(A) }).reason).toBe('a new order starts at orderUpdateId 0, got 3');
    const ids = r.sent().map(([, p]) => JSON.parse(p)).map((m) => [m.orderId, m.orderUpdateId]);
    expect(ids).toEqual([[id, 0], [id, 1]]);
    // The vehicle follows the update and finishes; then a new order may go, with a new id. An old id is refused.
    r.advance(15);
    expect(r.c.idle('v1')).toBe(true);
    expect(r.sims[0]!.x).toBeCloseTo(10, 5);
    expect(r.c.sendOrder('v1', { orderId: id, orderUpdateId: 2, ...body([['b', 10, 1], ['a', 5, 1]], 2, 4) }).sent).toBe(true);
    r.advance(10);
    expect(r.c.sendOrder('v1', { orderId: 'old', orderUpdateId: 0, ...body([['a', 5, 1], ['b', 10, 1]]) }).sent).toBe(true);
    r.advance(10);
    expect(r.c.sendOrder('v1', { orderId: 'old', orderUpdateId: 0, ...body([['b', 10, 1], ['a', 5, 1]]) }).reason).toMatch(/order id "old" was used before|duplicate/);
  });

  it('a failed publish is not retried: the vehicle is held and the ids are spent', () => {
    const broker = new MemoryBroker({ autoFlush: false });
    let calls = 0;
    const flaky: Vda5050Transport = {
      publish: () => {
        calls++;
        throw new Error('link down');
      },
      subscribe: (t, fn) => broker.client().subscribe(t, fn),
    };
    const alarms: string[] = [];
    const c = new FleetController({ transport: flaky, enabled: true, mode: 'live', vehicles: [{ manufacturer: 'testco', serialNumber: 'v1' }], mapId: 'hall', geofence: [{ polygon: SQUARE }], now: () => 0, onAlarm: (a) => alarms.push(a.kind) });
    c.handleMessage('uagv/v2/testco/v1/state', { headerId: 1, nodeStates: [], driving: false, agvPosition: { x: 1, y: 1, theta: 0, mapId: 'hall', positionInitialized: true } });
    const r = c.newOrder('v1', body(A));
    expect(r).toMatchObject({ outcome: 'failed', reason: 'publish failed: link down (not retried)' });
    expect(calls).toBe(1);
    expect(alarms).toEqual(['publish-failed']);
    expect(c.newOrder('v1', body(A)).reason).toMatch(/^held: publish-failed/);
    expect(calls).toBe(1);
    expect(c.audit.map((a) => a.outcome)).toEqual(['failed', 'suppressed']);
  });

  it('a vehicle that rejects an order raises an alarm and is held', () => {
    const r = rig();
    // A first node away from where the vehicle stands: it refuses with noRouteError.
    expect(r.c.newOrder('v1', body([['a', 5, 1], ['b', 10, 1]])).sent).toBe(true);
    r.advance(1);
    expect(r.alarms).toEqual(['v1 order-rejected']);
    expect(r.c.vehicle('v1')?.hold?.text).toMatch(/noRouteError/);
  });

  it('order shape: sequence ids, edges and released nodes', () => {
    const good = body(A, 2);
    expect(orderBodyProblems(good.nodes, good.edges)).toEqual([]);
    const odd = body(A);
    odd.nodes[1]!.sequenceId = 3;
    expect(orderBodyProblems(odd.nodes, odd.edges)[0]).toMatch(/nodes\[1\].sequenceId must be an even whole number/);
    const gap = body(A, 1);
    gap.nodes[2]!.released = true;
    expect(orderBodyProblems(gap.nodes, gap.edges).join()).toMatch(/released after a node that is not/);
    const join = body(A);
    join.edges[1]!.startNodeId = 'zz';
    expect(orderBodyProblems(join.nodes, join.edges)).toEqual(['edges[1].startNodeId must be "a" (the node before it), got "zz"']);
    expect(orderBodyProblems([], [])).toEqual(['nodes must be a non-empty list']);
    const r = rig();
    expect(r.c.newOrder('v1', odd).reason).toMatch(/^invalid: nodes\[1\]/);
  });
});

/** The invented distribution centre: its forklift fleet's decisions go to two simulated vehicles; a twin mirrors their state. */
function closedLoop(seconds: number, opts: Partial<FleetControlOptions> = {}, at?: (t: number, c: FleetController, vehicles: SimulatedVda5050Vehicle[]) => void) {
  const spec = JSON.parse(read('examples/scenarios/distribution-centre.json'));
  const sim = new Simulation({ seed: 1, dt: spec.dt });
  buildScenario(sim, spec);
  const fleet = sim.node<Fleet>('forklifts');
  const broker = new MemoryBroker({ autoFlush: false });
  const serials = ['fk-1', 'fk-2'];
  const c = new FleetController({
    transport: broker.client(),
    enabled: true,
    mode: 'live',
    vehicles: serials.map((s) => ({ manufacturer: 'testco', serialNumber: s })),
    mapId: 'hall',
    geofence: [{ id: 'forklift aisle', polygon: [[30, -20], [56, -20], [56, -11], [30, -11]] }],
    limits: { maxSpeed: 2 },
    now: () => sim.time,
    timestamp: () => new Date(Date.UTC(2026, 0, 1) + sim.time * 1000).toISOString(),
    ...opts,
  });
  const bridge = new FleetOrderBridge(fleet, c, { vehicles: serials });
  const vehicles = serials.map((s, i) => {
    const w = fleet.vehicles[i]!.node;
    const p = bridge.mapPosition(w);
    return new SimulatedVda5050Vehicle({ transport: broker.client(), manufacturer: 'testco', serialNumber: s, mapId: 'hall', start: { x: p.x, y: p.y, nodeId: fleet.waypointIds[w] }, speed: 2, handlingTime: 8, timestamp: () => '2026-01-01T00:00:00.000Z' });
  });
  const twin = new Simulation({ seed: 1 });
  const mirror = new LiveFleet(twin, { id: 'mirror', kind: 'forklift' });
  broker.client().subscribe([vda5050Topic()], (_t, p) => {
    const r = vda5050Report(p as Loose);
    if (r) mirror.report(r);
  });
  const track: number[][] = [];
  for (let t = 0; t < seconds; t += 0.5) {
    at?.(sim.time, c, vehicles);
    sim.run(0.5);
    for (const v of vehicles) v.step(sim.time);
    broker.flush();
    c.tick();
    bridge.update();
    broker.flush();
    twin.run(0.5);
    if (Math.round(sim.time) % 30 === 0) track.push(mirror.vehicles.map((v) => v.pos.x));
  }
  const delivered = ['out-1', 'out-2', 'out-3'].reduce((s, o) => s + sim.metrics.count(`${o}.loads`), 0);
  return { sim, c, bridge, vehicles, mirror, broker, delivered, track };
}

describe('fleet-control: the closed loop', () => {
  it('sim → orders → simulated vehicles → state → twin: the vehicles deliver what the simulation dispatched', () => {
    const r = closedLoop(1800);
    expect(r.delivered).toBeGreaterThan(10);
    const byVehicles = r.vehicles.reduce((s, v) => s + v.delivered, 0);
    // Vehicles lag the plan by at most a trip each.
    expect(byVehicles).toBeGreaterThanOrEqual(r.delivered - r.vehicles.length);
    expect(byVehicles).toBeLessThanOrEqual(r.delivered);
    expect(r.vehicles.every((v) => v.delivered > 0 && v.rejected === 0)).toBe(true);
    expect(r.c.alarms).toEqual([]);
    expect(r.c.audit.every((a) => a.outcome === 'sent')).toBe(true);
    expect(r.bridge.counts.updates).toBeGreaterThan(0);
    // The twin shows both vehicles, and they moved.
    expect(r.mirror.vehicles.map((v) => v.id).sort()).toEqual(['testco/fk-1', 'testco/fk-2']);
    expect(new Set(r.track.map((xs) => xs.map((x) => x.toFixed(0)).join())).size).toBeGreaterThan(5);
  });

  it('is deterministic, and every message it publishes conforms to the schema subset', () => {
    const a = closedLoop(600);
    const b = closedLoop(600);
    expect(a.broker.log).toEqual(b.broker.log);
    a.c.stop();
    a.c.resume();
    const out = a.broker.log.filter(([t]) => /\/(order|instantActions)$/.test(t));
    expect(out.length).toBeGreaterThan(10);
    expect(out.some(([t]) => t.endsWith('/instantActions'))).toBe(true);
    for (const [topic, text] of out) {
      expect(topicMatches('uagv/v2/testco/+/+', topic)).toBe(true);
      expect(checkSchema(SCHEMA, JSON.parse(text)), topic).toEqual([]);
    }
    // Header ids count up by one per topic and vehicle.
    const byTopic = new Map<string, number[]>();
    for (const [t, p] of out) byTopic.set(t, [...(byTopic.get(t) ?? []), JSON.parse(p).headerId]);
    for (const ids of byTopic.values()) expect(ids).toEqual(ids.map((_, i) => i + 1));
    // Update ids of each order count up by one from 0.
    const updates = new Map<string, number[]>();
    for (const [t, p] of out) if (t.endsWith('/order')) updates.set(JSON.parse(p).orderId, [...(updates.get(JSON.parse(p).orderId) ?? []), JSON.parse(p).orderUpdateId]);
    for (const ids of updates.values()) expect(ids).toEqual(ids.map((_, i) => i));
  });

  it('the schema check catches a malformed message', () => {
    const r = closedLoop(600);
    const msg = JSON.parse(r.broker.log.find(([t]) => t.endsWith('/order'))![1]);
    expect(checkSchema(SCHEMA, msg)).toEqual([]);
    expect(checkSchema(SCHEMA, { ...msg, nodes: [{ ...msg.nodes[0], sequenceId: 1 }] }).join()).toMatch(/not a multiple of 2/);
    expect(checkSchema(SCHEMA, { ...msg, version: '1.1' }).length).toBeGreaterThan(0);
    const { edges: _e, ...noEdges } = msg;
    expect(checkSchema(SCHEMA, noEdges).length).toBeGreaterThan(0);
    expect(checkSchema(SCHEMA, { ...msg, surprise: 1 }).length).toBeGreaterThan(0);
  });

  it('in dry-run the loop sends nothing and the vehicles stay where they are', () => {
    const r = closedLoop(600, { mode: 'dry-run' });
    expect(r.broker.log.filter(([t]) => /\/(order|instantActions)$/.test(t))).toEqual([]);
    expect(r.vehicles.every((v) => v.delivered === 0 && !v.current)).toBe(true);
    expect(r.c.audit.length).toBeGreaterThan(0);
    expect(r.c.audit.every((a) => a.outcome === 'dry-run')).toBe(true);
  });

  it('a geofence that leaves out part of the aisle stops those orders, and the vehicles are not sent there', () => {
    const r = closedLoop(600, { geofence: [{ polygon: [[30, -20], [47, -20], [47, -11], [30, -11]] }] });
    expect(r.c.audit.some((a) => a.outcome === 'suppressed' && /^geofence/.test(a.reason!))).toBe(true);
    for (const v of r.vehicles) expect(v.x).toBeLessThanOrEqual(47 + 1e-9);
  });
});

describe('fleet-control: the bridge', () => {
  it('stopped mid-run, it asks for nothing; after resume() the vehicles take new trips', () => {
    let atStop = 0;
    let delivered = 0;
    const r = closedLoop(1800, {}, (t, c, vehicles) => {
      if (t === 700) {
        c.stop('test');
        atStop = c.audit.length;
      }
      if (t === 800) {
        expect(c.audit.length).toBe(atStop);
        c.resume();
        delivered = vehicles.reduce((s, v) => s + v.delivered, 0);
      }
    });
    const after = r.vehicles.reduce((s, v) => s + v.delivered, 0);
    expect(after).toBeGreaterThan(delivered + 3);
    expect(r.c.audit.filter((a) => a.reason === 'resume')).toHaveLength(2);
  });

  it('releases nodes a few at a time as the vehicles get on, the rest as horizon', () => {
    const r = closedLoop(1800, { limits: { maxSpeed: 2, maxBaseNodes: 2 } });
    expect(r.c.audit.every((a) => a.outcome === 'sent')).toBe(true);
    const orders = r.broker.log.filter(([t]) => t.endsWith('/order')).map(([, p]) => JSON.parse(p));
    expect(orders.every((o) => o.nodes.filter((n: Vda5050Node) => n.released).length <= 2)).toBe(true);
    expect(orders.some((o) => o.nodes.some((n: Vda5050Node) => !n.released))).toBe(true);
    expect(r.vehicles.reduce((s, v) => s + v.delivered, 0)).toBeGreaterThanOrEqual(r.delivered - 2);
  });

  it('checks its options', () => {
    const spec = JSON.parse(read('examples/scenarios/distribution-centre.json'));
    const sim = new Simulation({ seed: 1, dt: spec.dt });
    buildScenario(sim, spec);
    const fleet = sim.node<Fleet>('forklifts');
    const { c } = rig({}, false);
    expect(() => new FleetOrderBridge(fleet, c, { vehicles: ['v1', 'nope'] })).toThrow(/vehicles\[1\] "nope" is not on the controller's allow-list/);
    expect(() => new FleetOrderBridge(fleet, c, { vehicles: ['v1', 'v1'] })).toThrow(/listed twice/);
    expect(() => new FleetOrderBridge(fleet, c, { vehicles: [] })).toThrow(/non-empty list of serial numbers/);
    expect(() => new FleetOrderBridge(fleet, c, { vehicles: ['v1'], baseNodes: 9 })).toThrow(/baseNodes must be a whole number from 2/);
    expect(() => new FleetOrderBridge(fleet, c, { vehicles: ['v1'], ofset: {} } as never)).toThrow(/unknown option "ofset"/);
    const b = new FleetOrderBridge(fleet, c, { vehicles: ['v1'], offset: { x: 1, y: 2 } });
    expect(b.mapPosition('a0')).toEqual({ x: 33, y: -11.5 });
  });
});

describe('fleet-control: over a real MQTT connection', () => {
  it('orders and states travel through a local test broker over WebSocket; the twin reads them with connectMqtt', async () => {
    const broker = await startTestBroker();
    const cleanup: (() => void)[] = [];
    try {
      const ctl = connectVda5050Mqtt(broker.url, { clientId: 'controller', keepAlive: 0 });
      const veh = connectVda5050Mqtt(broker.url, { clientId: 'vehicle', keepAlive: 0 });
      cleanup.push(() => ctl.close(), () => veh.close());
      await Promise.all([ctl.ready, veh.ready]);
      const clock = { t: 0 };
      const c = new FleetController({ transport: ctl, enabled: true, mode: 'live', vehicles: [{ manufacturer: 'testco', serialNumber: 'v1' }], mapId: 'hall', geofence: [{ polygon: SQUARE }], now: () => clock.t });
      const v = new SimulatedVda5050Vehicle({ transport: veh, manufacturer: 'testco', serialNumber: 'v1', mapId: 'hall', start: { x: 1, y: 1, nodeId: 's0' }, speed: 2 });
      const twin = new Simulation({ seed: 1 });
      const mirror = new LiveFleet(twin, { id: 'mirror' });
      let twinOpen = false;
      const conn = connectMqtt(broker.url, { topics: [vda5050Topic()], reconnect: 0, keepAlive: 0, onStatus: (s) => (twinOpen ||= s === 'open'), onMessage: (_t, p) => {
        const r = vda5050Report(p as Loose);
        if (r) mirror.report(r);
      } });
      cleanup.push(() => conn.close());
      const wait = async (ok: () => boolean, what: string) => {
        for (let i = 0; i < 200 && !ok(); i++) await new Promise((res) => setTimeout(res, 10));
        if (!ok()) throw new Error(`timed out waiting for ${what}`);
      };
      await wait(() => twinOpen, 'the twin to connect');
      await new Promise((res) => setTimeout(res, 50)); // the subscriptions reach the broker
      const step = async (dt: number) => {
        clock.t += dt;
        v.step(clock.t);
        await new Promise((res) => setTimeout(res, 15));
        c.tick();
      };
      await step(0.5);
      await wait(() => c.vehicle('v1')!.state !== null, 'the first state');
      expect(c.newOrder('v1', body(A)).sent).toBe(true);
      await wait(() => v.current !== null, 'the order to arrive');
      for (let i = 0; i < 40 && !c.idle('v1'); i++) await step(0.5);
      expect(c.idle('v1')).toBe(true);
      twin.run(5);
      expect(v.x).toBeCloseTo(10, 5);
      expect(mirror.vehicles[0]).toMatchObject({ id: 'testco/v1' });
      expect(mirror.vehicles[0]!.pos.x).toBeGreaterThan(9);
      expect(broker.published.filter(([t]) => t.endsWith('/order'))).toHaveLength(1);
      // Not connected: publishing throws, so the controller records a failure and does not retry.
      ctl.close();
      await step(0.5);
      expect(c.newOrder('v1', body([['b', 10, 1], ['a', 5, 1]])).outcome).toBe('failed');
    } finally {
      for (const f of cleanup) f();
      await broker.close();
    }
  });
});

describe('fleet-control: an order carries only what the guards checked', () => {
  /** A live controller with no simulated vehicles; states are fed by hand. */
  function bare(opts: Partial<FleetControlOptions> = {}) {
    const r = rig(opts, false);
    let h = 0;
    const state = (extra: Loose = {}, headerId = ++h) =>
      r.c.handleMessage('uagv/v2/testco/v1/state', { headerId, orderId: '', lastNodeId: 's0', nodeStates: [], actionStates: [], driving: false, operatingMode: 'AUTOMATIC', errors: [], safetyState: { eStop: 'NONE', fieldViolation: false }, ...extra });
    state();
    return { ...r, state };
  }
  const withEdge = (extra: Loose) => {
    const b = body(A);
    Object.assign(b.edges[0]!, extra);
    return b;
  };

  it('refuses a trajectory or a corridor (the geofence checks the straight line), and any field it does not know', () => {
    const r = bare();
    const traj = { trajectory: { degree: 1, knotVector: [0, 0, 1, 1], controlPoints: [{ x: 1, y: 1 }, { x: 500, y: 500 }, { x: 5, y: 1 }] } };
    expect(r.c.newOrder('v1', withEdge(traj)).reason).toMatch(/^refused: edges\[0\]\.trajectory is not sent \(trajectories are not sent/);
    expect(r.c.newOrder('v1', withEdge({ corridor: { leftWidth: 100, rightWidth: 100 } })).reason).toMatch(/^refused: edges\[0\]\.corridor is not sent/);
    expect(r.c.newOrder('v1', withEdge({ maxRotationSpeed: 99 })).reason).toMatch(/^refused: edges\[0\]\.maxRotationSpeed is not sent \(fleet-control sends only edgeId/);
    const node = body(A);
    (node.nodes[1] as Loose).nodeDescription = 'x';
    expect(r.c.newOrder('v1', node).reason).toMatch(/^refused: nodes\[1\]\.nodeDescription is not sent/);
    const pos = body(A);
    (pos.nodes[1]!.nodePosition as Loose).mapDescription = 'x';
    expect(r.c.newOrder('v1', pos).reason).toMatch(/^refused: nodes\[1\]\.nodePosition\.mapDescription is not sent/);
    const theta = body(A);
    theta.nodes[1]!.nodePosition!.theta = 7;
    expect(r.c.newOrder('v1', theta).reason).toMatch(/theta must be between -π and π/);
    expect(r.c.newOrder('v1', { ...body(A), zoneSetId: 'z' } as Loose).reason).toMatch(/^refused: order\.zoneSetId is not sent/);
    expect(r.c.sendOrder('v1', { ...body(A), orderId: 'o1', orderUpdateId: 0, zoneSetId: 'z' } as Loose).reason).toMatch(/^refused: order\.zoneSetId/);
    const act = body(A);
    act.nodes[2]!.actions.push({ actionType: 'pick', actionId: 'p', blockingType: 'HARD', actionDescription: 'x' } as Loose);
    expect(r.c.newOrder('v1', act).reason).toMatch(/^refused: nodes\[2\]\.actions\[0\]\.actionDescription is not sent/);
    const param = body(A);
    param.nodes[2]!.actions.push({ actionType: 'pick', actionId: 'p', blockingType: 'HARD', actionParameters: [{ key: 'k', value: 1, extra: 2 } as Loose] });
    expect(r.c.newOrder('v1', param).reason).toMatch(/actionParameters\[0\]\.extra is not sent/);
    expect(r.sent()).toEqual([]);
  });

  it('a field named __proto__ or constructor is refused with the plain reason, not an Object method', () => {
    const r = bare();
    const ctor = r.c.newOrder('v1', withEdge({ constructor: 1 })).reason;
    expect(ctor).toMatch(/^refused: edges\[0\]\.constructor is not sent \(fleet-control sends only edgeId, /);
    expect(ctor).not.toMatch(/function|native code/);
    const proto = body(A);
    Object.defineProperty(proto.edges[0]!, '__proto__', { value: { a: 1 }, enumerable: true, configurable: true, writable: true });
    const why = r.c.newOrder('v1', proto).reason;
    expect(why).toMatch(/^refused: edges\[0\]\.__proto__ is not sent \(fleet-control sends only edgeId, /);
    expect(why).not.toMatch(/\[object Object\]/);
    expect(r.sent()).toEqual([]);
  });

  it('allows only the action types in limits.actionTypes (default pick and drop), on nodes and edges', () => {
    const r = bare();
    const lift = body(A);
    lift.nodes[1]!.actions.push({ actionType: 'liftUp', actionId: 'x', blockingType: 'HARD', actionParameters: [{ key: 'height', value: 99 }] });
    expect(r.c.newOrder('v1', lift).reason).toBe('refused: nodes[1].actions[0]: action type "liftUp" is not allowed (limits.actionTypes: pick, drop)');
    const onEdge = body(A);
    onEdge.edges[0]!.actions.push({ actionType: 'cancelOrder', actionId: 'c', blockingType: 'NONE' });
    expect(r.c.newOrder('v1', onEdge).reason).toMatch(/^refused: edges\[0\]\.actions\[0\]: action type "cancelOrder" is not allowed/);
    const none = bare({ limits: { actionTypes: [] } });
    const pick = body(A);
    pick.nodes[2]!.actions.push({ actionType: 'pick', actionId: 'p', blockingType: 'HARD' });
    expect(none.c.newOrder('v1', pick).reason).toMatch(/"pick" is not allowed \(limits\.actionTypes: none\)/);
    const more = bare({ limits: { actionTypes: ['pick', 'liftUp'] } });
    expect(more.c.newOrder('v1', lift).sent).toBe(true);
    expect(() => bare({ limits: { actionTypes: 'pick' as never } })).toThrow(/limits\.actionTypes must be a list/);
  });

  it('publishes exactly the checked fields, and the published order conforms to the schema subset', () => {
    const r = bare();
    const b = body(A);
    b.nodes[2]!.actions.push({ actionType: 'drop', actionId: 'd', blockingType: 'HARD', actionParameters: [{ key: 'lane', value: 2 }] });
    expect(r.c.newOrder('v1', b).sent).toBe(true);
    r.broker.flush();
    const msg = JSON.parse(r.sent()[0]![1] as string);
    expect(checkSchema(SCHEMA, msg)).toEqual([]);
    expect(Object.keys(msg.edges[0]).sort()).toEqual(['actions', 'edgeId', 'endNodeId', 'maxSpeed', 'released', 'sequenceId', 'startNodeId']);
    expect(msg.nodes[2].actions).toEqual([{ actionType: 'drop', actionId: 'd', blockingType: 'HARD', actionParameters: [{ key: 'lane', value: 2 }] }]);
  });

  it('a state whose headerId falls (the vehicle restarted) is not dropped: its e-stop and FATAL error raise alarms, and the vehicle is held until resynchronised', () => {
    const r = bare();
    r.state({}, 500);
    r.state({ safetyState: { eStop: 'MANUAL', fieldViolation: true }, errors: [{ errorType: 'x', errorLevel: 'FATAL' }] }, 1);
    expect(r.alarms).toEqual(['v1 restarted', 'v1 e-stop', 'v1 fatal-error']);
    expect(r.c.vehicle('v1')!.hold?.kind).toBe('restarted');
    expect(r.c.newOrder('v1', body(A)).reason).toMatch(/^held: restarted: state headerId fell from 500 to 1/);
    expect(r.c.instantAction('v1', 'stopPause').reason).toMatch(/^held: restarted/);
    // Not released while the restarted vehicle reports its e-stop; released once it is clean, on its new numbering.
    expect(() => r.c.clearHold('v1')).toThrow(/emergency stop/);
    r.state({}, 2);
    r.c.clearHold('v1');
    expect(r.c.newOrder('v1', body(A)).sent).toBe(true);
  });

  it('a restarted vehicle that forgot its order can be given a new one after clearHold()', () => {
    const r = bare();
    expect(r.c.newOrder('v1', body(A)).sent).toBe(true);
    r.state({ orderId: 'of3d-v1-1', nodeStates: [{ nodeId: 'a', sequenceId: 2, released: true }], driving: true }, 50);
    r.state({}, 1);
    r.c.clearHold('v1');
    expect(r.c.newOrder('v1', body(A)).sent).toBe(true);
  });

  it('a repeated state (same headerId) still raises its e-stop', () => {
    const r = bare();
    r.state({}, 7);
    r.state({ safetyState: { eStop: 'REMOTE', fieldViolation: false } }, 7);
    expect(r.alarms).toEqual(['v1 e-stop']);
  });

  it('resume() sends stopPause only to a vehicle with a fresh state, within the rate limits', () => {
    const r = bare();
    r.c.newOrder('v1', body(A));
    r.c.stop('test');
    r.clock.t = 100;
    const back = r.c.resume();
    expect(back.map((b) => b.outcome)).toEqual(['suppressed']);
    expect(back[0]!.reason).toMatch(/^no fresh state: .* \(stays paused: send stopPause once it reports\)/);
    expect(r.c.isStopped).toBe(false);
    r.state();
    expect(r.c.instantAction('v1', 'stopPause').sent).toBe(true);
  });

  it('raises each alarm kind once per hold, even while held for another reason', () => {
    const r = bare();
    r.state({ operatingMode: 'MANUAL' });
    for (let i = 0; i < 10; i++) r.state({ operatingMode: 'MANUAL', safetyState: { eStop: 'MANUAL', fieldViolation: false } });
    expect(r.alarms).toEqual(['v1 not-automatic', 'v1 e-stop']);
    expect(r.c.alarms).toHaveLength(2);
  });
});
