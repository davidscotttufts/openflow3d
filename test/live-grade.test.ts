import { describe, expect, it, vi } from 'vitest';
import { LiveFleet, Simulation, connectMqtt, connectWebSocket, mqttConnect, vda5050Report } from '../src/core/index.js';

const state = (serial: string, headerId: number, x: number, extra: Record<string, unknown> = {}) => ({
  headerId,
  manufacturer: 'acme',
  serialNumber: serial,
  agvPosition: { x, y: 0, theta: 0, mapId: 'hall1', positionInitialized: true },
  ...extra,
});

describe('live fleet: robustness', () => {
  it('drops reports older than the last per vehicle (headerId), but accepts a counter restart', () => {
    const sim = new Simulation({ seed: 1, dt: 0.05 });
    const fleet = new LiveFleet(sim, { id: 'amrs', smoothing: 1e6 });
    fleet.report(vda5050Report(state('1', 5, 1))!);
    fleet.report(vda5050Report(state('2', 1, 7))!); // another vehicle has its own sequence
    fleet.report(vda5050Report(state('1', 4, 9))!); // late: dropped
    fleet.report(vda5050Report(state('1', 5, 9))!); // duplicate: dropped
    sim.run(0.1);
    expect(fleet.vehicles.find((v) => v.id === 'acme/1')!.pos.x).toBeCloseTo(1);
    expect(fleet.vehicles.find((v) => v.id === 'acme/2')!.pos.x).toBeCloseTo(7);
    expect(sim.metrics.count('amrs.outOfOrder')).toBe(2);
    fleet.report(vda5050Report(state('1', 6, 3))!);
    sim.run(0.1);
    expect(fleet.vehicles[0]!.pos.x).toBeCloseTo(3);
    fleet.report(vda5050Report(state('1', 100_000, 4))!);
    fleet.report(vda5050Report(state('1', 0, 2))!); // fell by far more than 1000: the vehicle restarted
    sim.run(0.1);
    expect(fleet.vehicles[0]!.pos.x).toBeCloseTo(2);
  });

  it('rejects non-finite theta and positions', () => {
    expect(vda5050Report(state('1', 1, 1, { agvPosition: { x: 1, y: 0, theta: Number.NaN } }))).toBeNull();
    expect(vda5050Report(state('1', 1, 1, { agvPosition: { x: 1, y: 0, theta: Infinity } }))).toBeNull();
    const sim = new Simulation({ seed: 1, dt: 0.05 });
    const fleet = new LiveFleet(sim, { id: 'f' });
    fleet.report({ id: 'a', x: 1, z: 0, yaw: Number.NaN });
    fleet.report({ id: 'a', x: Infinity, z: 0, yaw: 0 });
    expect(fleet.vehicles).toHaveLength(0);
    expect(sim.metrics.count('f.invalid')).toBe(2);
  });

  it('a mapId filter rejects messages without a mapId', () => {
    expect(vda5050Report(state('1', 1, 1, { agvPosition: { x: 1, y: 0, theta: 0 } }), { mapId: 'hall1' })).toBeNull();
    expect(vda5050Report(state('1', 1, 1), { mapId: 'hall1' })).not.toBeNull();
    expect(vda5050Report(state('1', 1, 1, { agvPosition: { x: 1, y: 0, theta: 0 } }))).not.toBeNull();
  });

  it('counts vehicles dropped over max', () => {
    const sim = new Simulation({ seed: 1, dt: 0.05 });
    const fleet = new LiveFleet(sim, { id: 'f', max: 2 });
    for (const id of ['a', 'b', 'c', 'd']) fleet.report({ id, x: 0, z: 0, yaw: 0 });
    fleet.report({ id: 'a', x: 1, z: 0, yaw: 0 });
    expect(fleet.vehicles.map((v) => v.id)).toEqual(['a', 'b']);
    expect(sim.metrics.count('f.dropped')).toBe(2);
  });
});

function fakeSocket() {
  const sockets: any[] = [];
  class FakeSocket {
    binaryType = '';
    readyState = 1;
    onopen: any = null;
    onmessage: any = null;
    onclose: any = null;
    onerror: any = null;
    sent: Uint8Array[] = [];
    constructor(readonly url: string) {
      sockets.push(this);
    }
    send(d: Uint8Array) {
      this.sent.push(d);
    }
    close() {
      this.readyState = 3;
      this.onclose?.({});
    }
  }
  return { sockets, FakeSocket: FakeSocket as any };
}
const buf = (b: number[]) => ({ data: new Uint8Array(b).buffer });

describe('MQTT connection: robustness', () => {
  it('does not reconnect after the broker refuses the connection', () => {
    vi.useFakeTimers();
    try {
      const { sockets, FakeSocket } = fakeSocket();
      const statuses: string[] = [];
      const conn = connectMqtt('ws://b', { topics: ['#'], onMessage: () => {}, onStatus: (s, d) => statuses.push(`${s}${d ? `: ${d}` : ''}`), WebSocket: FakeSocket, reconnect: 1 });
      sockets[0].onopen();
      sockets[0].onmessage(buf([0x20, 2, 0, 5])); // CONNACK: not authorised
      vi.advanceTimersByTime(10_000);
      expect(sockets).toHaveLength(1);
      expect(statuses).toContain('error: broker refused the connection (code 5)');
      conn.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes and reconnects when the broker stops answering; any traffic counts as an answer', () => {
    vi.useFakeTimers();
    try {
      const { sockets, FakeSocket } = fakeSocket();
      const statuses: string[] = [];
      const conn = connectMqtt('ws://b', { topics: ['#'], keepAlive: 20, onMessage: () => {}, onStatus: (s, d) => statuses.push(`${s}${d ? `: ${d}` : ''}`), WebSocket: FakeSocket, reconnect: 1 });
      const pings = (i: number) => sockets[i].sent.filter((p: Uint8Array) => p[0] === 0xc0).length;
      sockets[0].onopen();
      sockets[0].onmessage(buf([0x20, 2, 0, 0]));
      vi.advanceTimersByTime(10_000);
      sockets[0].onmessage(buf([0xd0, 0])); // PINGRESP
      vi.advanceTimersByTime(10_000);
      sockets[0].onmessage(buf([0x30, 4, 0, 1, 116, 49])); // a message instead of a PINGRESP
      vi.advanceTimersByTime(10_000);
      expect(pings(0)).toBe(3);
      expect(conn.open).toBe(true);
      // Silence from here: the next ping is due at 40 s.
      vi.advanceTimersByTime(9_999);
      expect(conn.open).toBe(true);
      vi.advanceTimersByTime(1);
      expect(conn.open).toBe(false);
      expect(statuses.slice(-2)).toEqual(['error: no answer from the broker for 10 s', 'closed']);
      expect(pings(0)).toBe(3);
      vi.advanceTimersByTime(1000);
      expect(sockets).toHaveLength(2);
      // The new connection starts afresh.
      sockets[1].onopen();
      sockets[1].onmessage(buf([0x20, 2, 0, 0]));
      vi.advanceTimersByTime(10_000);
      expect(pings(1)).toBe(1);
      expect(conn.open).toBe(true);
      conn.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('still reconnects after an ordinary drop', () => {
    vi.useFakeTimers();
    try {
      const { sockets, FakeSocket } = fakeSocket();
      const conn = connectMqtt('ws://b', { topics: ['#'], onMessage: () => {}, WebSocket: FakeSocket, reconnect: 1 });
      sockets[0].close();
      vi.advanceTimersByTime(1500);
      expect(sockets).toHaveLength(2);
      conn.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a corrupt packet, resets the buffer and keeps going', () => {
    const { sockets, FakeSocket } = fakeSocket();
    const got: unknown[] = [];
    const statuses: string[] = [];
    const conn = connectMqtt('ws://b', { topics: ['#'], onMessage: (_t, p) => got.push(p), onStatus: (s, d) => statuses.push(`${s}${d ? `: ${d}` : ''}`), WebSocket: FakeSocket, reconnect: 0 });
    sockets[0].onopen();
    sockets[0].onmessage(buf([0x20, 2, 0, 0]));
    expect(() => sockets[0].onmessage(buf([0x30, 0xff, 0xff, 0xff, 0xff, 0xff]))).not.toThrow();
    expect(statuses).toContain('error: bad MQTT packet length');
    const body = [0, 1, 116, ...new TextEncoder().encode('{"a":1}')];
    sockets[0].onmessage(buf([0x30, body.length, ...body]));
    expect(got).toEqual([{ a: 1 }]);
    conn.close();
  });

  it('a password without a username is an error', () => {
    expect(() => mqttConnect('c', 30, undefined, 'secret')).toThrow(/password needs a username/);
    const { FakeSocket } = fakeSocket();
    expect(() => connectMqtt('ws://b', { topics: ['#'], password: 'x', onMessage: () => {}, WebSocket: FakeSocket })).toThrow(/password needs a username/);
  });

  it('an error thrown by onMessage is reported, and later messages still arrive', () => {
    const { sockets, FakeSocket } = fakeSocket();
    const got: unknown[] = [];
    const statuses: string[] = [];
    const onMessage = (_t: string, p: unknown) => {
      if ((p as { bad?: boolean }).bad) throw new Error('handler broke');
      got.push(p);
    };
    const onStatus = (s: string, d?: string) => statuses.push(`${s}${d ? `: ${d}` : ''}`);
    const conn = connectMqtt('ws://b', { topics: ['#'], onMessage, onStatus, WebSocket: FakeSocket, reconnect: 0 });
    sockets[0].onopen();
    sockets[0].onmessage(buf([0x20, 2, 0, 0]));
    const pub = (json: string) => {
      const body = [0, 1, 116, ...new TextEncoder().encode(json)];
      return buf([0x30, body.length, ...body]);
    };
    // Both packets in one frame: the second must still be delivered.
    const a = new Uint8Array(pub('{"bad":true}').data);
    const b = new Uint8Array(pub('{"a":2}').data);
    expect(() => sockets[0].onmessage({ data: new Uint8Array([...a, ...b]).buffer })).not.toThrow();
    expect(statuses).toContain('error: onMessage threw on t: handler broke');
    expect(got).toEqual([{ a: 2 }]);
    conn.close();

    const ws = fakeSocket();
    const st2: string[] = [];
    const c2 = connectWebSocket('ws://x', { onMessage, onStatus: (s, d) => st2.push(`${s}${d ? `: ${d}` : ''}`), WebSocket: ws.FakeSocket, reconnect: 0 });
    expect(() => ws.sockets[0].onmessage({ data: '{"bad":true}' })).not.toThrow();
    ws.sockets[0].onmessage({ data: '{"a":3}' });
    expect(st2).toContain('error: onMessage threw: handler broke');
    expect(got).toEqual([{ a: 2 }, { a: 3 }]);
    c2.close();
  });
});
