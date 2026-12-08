import { describe, expect, it } from 'vitest';
import { LiveFleet, Simulation, connectMqtt, mqttConnect, vda5050Report, vda5050Topic } from '../src/core/index.js';

const state = (serial: string, x: number, y: number, theta: number, extra: Record<string, unknown> = {}) => ({
  headerId: 1,
  manufacturer: 'acme',
  serialNumber: serial,
  driving: true,
  agvPosition: { x, y, theta, mapId: 'hall1', positionInitialized: true },
  loads: [],
  batteryState: { batteryCharge: 81 },
  errors: [],
  ...extra,
});

describe('VDA 5050', () => {
  it('maps state to world coordinates (map y → −z, CCW theta → yaw), faults and loads', () => {
    const r = vda5050Report(state('7', 3, 4, Math.PI / 2, { loads: [{ loadId: 'T1' }], errors: [{ errorType: 'blocked', errorLevel: 'FATAL', errorDescription: 'Path blocked' }] }));
    expect(r).toMatchObject({ id: 'acme/7', x: 3, z: -4, loaded: true, error: 'Path blocked', battery: 81 });
    expect(r!.yaw).toBeCloseTo(-Math.PI / 2);
    expect(vda5050Report(state('7', 1, 1, 0, { errors: [{ errorLevel: 'WARNING' }] }))!.error).toBeNull();
    expect(vda5050Report(state('7', 1, 1, 0), { mapId: 'hall2' })).toBeNull();
    const moved = vda5050Report(state('7', 1, 0, 0), { origin: { x: 10, y: 0, rotation: 90 } })!;
    expect(moved.x).toBeCloseTo(10);
    expect(moved.z).toBeCloseTo(-1);
    expect(vda5050Topic()).toBe('uagv/v2/+/+/state');
  });

  it('a live fleet eases toward reports, marks silent vehicles stale and drops them', () => {
    const sim = new Simulation({ seed: 1, dt: 0.05 });
    const fleet = new LiveFleet(sim, { id: 'amrs', staleAfter: 2, dropAfter: 5 });
    fleet.report(vda5050Report(state('1', 0, 0, 0))!);
    fleet.report(vda5050Report(state('1', 2, 0, 0, { headerId: 2 }))!);
    sim.run(0.1);
    const x1 = fleet.vehicles[0]!.pos.x;
    expect(x1).toBeGreaterThan(0);
    expect(x1).toBeLessThan(2);
    sim.run(1.5);
    expect(fleet.vehicles[0]!.pos.x).toBeCloseTo(2, 1);
    sim.run(1);
    expect(fleet.vehicles[0]!.stale).toBe(true);
    sim.run(3);
    expect(fleet.vehicles).toHaveLength(0);
    expect(sim.metrics.count('amrs.reports')).toBe(2);
  });
});

describe('MQTT over WebSocket', () => {
  it('connects, subscribes, and delivers split and joined PUBLISH packets', () => {
    const sent: Uint8Array[] = [];
    let sock: any;
    class FakeSocket {
      binaryType = '';
      readyState = 1;
      onopen: any = null;
      onmessage: any = null;
      onclose: any = null;
      onerror: any = null;
      constructor(
        readonly url: string,
        readonly protocols?: string,
      ) {
        sock = this;
      }
      send(d: Uint8Array) {
        sent.push(d);
      }
      close() {}
    }
    const got: [string, unknown][] = [];
    const statuses: string[] = [];
    const conn = connectMqtt('ws://broker:9001', { topics: [vda5050Topic()], clientId: 'c1', keepAlive: 30, onMessage: (t, p) => got.push([t, p]), onStatus: (s) => statuses.push(s), WebSocket: FakeSocket as any, reconnect: 0 });
    expect(sock.protocols).toBe('mqtt');
    sock.onopen();
    expect([...sent[0]!]).toEqual([...mqttConnect('c1', 30)]);
    const buf = (b: number[]) => ({ data: new Uint8Array(b).buffer });
    sock.onmessage(buf([0x20, 2, 0, 0])); // CONNACK ok
    expect(sent[1]![0]).toBe(0x82); // SUBSCRIBE
    expect(statuses).toContain('open');
    const pub = (topic: string, payload: string) => {
      const t = [...new TextEncoder().encode(topic)];
      const p = [...new TextEncoder().encode(payload)];
      const body = [t.length >> 8, t.length & 255, ...t, ...p];
      return [0x30, body.length, ...body];
    };
    const a = pub('uagv/v2/acme/1/state', JSON.stringify({ serialNumber: '1' }));
    const b = pub('uagv/v2/acme/2/state', 'not json');
    sock.onmessage(buf(a.slice(0, 5)));
    sock.onmessage(buf([...a.slice(5), ...b]));
    expect(got).toEqual([
      ['uagv/v2/acme/1/state', { serialNumber: '1' }],
      ['uagv/v2/acme/2/state', 'not json'],
    ]);
    conn.close();
  });
});
