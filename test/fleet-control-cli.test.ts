// `openflow3d fleet-control`: dry-run by default, --live refused without the
// second flag, the in-process closed loop, a ws:// test broker with simulated
// vehicles, the audit log and the errors. Runs the built CLI (dist/).
import { afterEach, describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { startTestBroker } from './helpers/mqtt-broker.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const { mkdtempSync, writeFileSync, readFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const scenario = new URL('../examples/scenarios/distribution-centre.json', import.meta.url).pathname;
const allow = new URL('../examples/fleet-control/allow.json', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-fleetctl-'));
const at = (f: string) => join(dir, f);
const cli = async (...args: string[]) => {
  const r = await runNode([bin, 'fleet-control', ...args], { timeout: 55_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};
const MEM = [scenario, '--broker', 'memory', '--vehicles', allow];

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0)) await c();
});

describe.skipIf(!built)('openflow3d fleet-control', () => {
  it('is a dry run by default: prints the safety summary, publishes nothing, logs what it would send', async () => {
    const r = await cli(...MEM, '--duration', '900', '-o', at('dry.jsonl'));
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^mode: dry-run: nothing is published/m);
    expect(r.out).toMatch(/allow-list: examplefleet\/sim-fk-1, examplefleet\/sim-fk-2/);
    expect(r.out).toMatch(/Safety: openflow3d fleet-control is built and tested only against simulated vehicles/);
    expect(r.out).toMatch(/does not replace the vehicles' own safety\s+systems/);
    expect(r.out).toMatch(/simulated sim-fk-1: 0 picked, 0 delivered/);
    const audit = readFileSync(at('dry.jsonl'), 'utf8').trim().split('\n').map((l: string) => JSON.parse(l));
    expect(audit.length).toBeGreaterThan(2);
    expect(audit.every((a: { outcome: string }) => a.outcome === 'dry-run')).toBe(true);
    expect(audit[0].message.nodes[0].nodePosition.mapId).toBe('example-hall');
  });

  it('refuses --live without --i-understand-this-moves-real-vehicles, after printing the guards', async () => {
    const r = await cli(...MEM, '--duration', '60', '--live');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--live was asked for; these are the guards it would run with/);
    expect(r.err).toMatch(/geofence: 1 zone\(s\) forklift aisle/);
    expect(r.err).toMatch(/--live publishes real orders: add --i-understand-this-moves-real-vehicles/);
    expect(r.out).not.toMatch(/fleet-control \(live\)/);
    const alone = await cli(...MEM, '--i-understand-this-moves-real-vehicles');
    expect(alone.code).toBe(1);
    expect(alone.err).toMatch(/--i-understand-this-moves-real-vehicles goes with --live/);
  });

  it('closes the loop in this process with simulated vehicles (--broker memory --live …), deterministically', async () => {
    const args = [...MEM, '--duration', '1800', '--live', '--i-understand-this-moves-real-vehicles', '--json'];
    const a = await cli(...args);
    expect(a.code).toBe(0);
    const res = JSON.parse(a.out);
    expect(res.mode).toBe('live');
    expect(res.alarms).toEqual([]);
    const delivered = res.simulatedVehicles.reduce((s: number, v: { delivered: number }) => s + v.delivered, 0);
    expect(delivered).toBeGreaterThan(10);
    expect(res.twin.map((v: { id: string }) => v.id).sort()).toEqual(['examplefleet/sim-fk-1', 'examplefleet/sim-fk-2']);
    expect(res.messages.sent).toBeGreaterThan(20);
    const b = await cli(...args);
    expect(b.out).toBe(a.out);
  }, 30_000);

  it('drives simulated vehicles through a ws:// test broker (--simulate)', async () => {
    const broker = await startTestBroker();
    cleanup.push(() => broker.close());
    const r = await cli(scenario, '--broker', broker.url, '--vehicles', allow, '--simulate', '--duration', '400', '--speed', '50', '--live', '--i-understand-this-moves-real-vehicles', '--json');
    expect(r.code, r.err).toBe(0);
    const res = JSON.parse(r.out);
    expect(res.messages.sent).toBeGreaterThan(0);
    const orders = broker.published.filter(([t]) => t.endsWith('/order'));
    expect(orders.length).toBeGreaterThan(0);
    expect(orders.every(([t]) => /^uagv\/v2\/examplefleet\/sim-fk-[12]\/order$/.test(t))).toBe(true);
    // The run ends with the stop switch: every ordered vehicle is paused and its order cancelled.
    const last = broker.published.filter(([t]) => t.endsWith('/instantActions')).map(([, p]) => JSON.parse(p).actions.map((x: { actionType: string }) => x.actionType));
    expect(last.at(-1)).toEqual(['startPause', 'cancelOrder']);
  }, 30_000);

  it('names the problem with its inputs', async () => {
    const bad = (o: object) => {
      const f = at(`bad-${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(allow, 'utf8')), ...o }));
      return f;
    };
    const cases: [string[], RegExp][] = [
      [[scenario, '--vehicles', allow], /give the broker with --broker/],
      [[scenario, '--broker', 'memory'], /give the vehicle file/],
      [[scenario, '--broker', 'tcp://x:1883', '--vehicles', allow], /--broker must be a ws:\/\/ or wss:\/\/ broker URL, or "memory"/],
      [[scenario, '--broker', 'memory', '--vehicles', bad({ fleetControl: 2 })], /must say "fleetControl": 1/],
      [[scenario, '--broker', 'memory', '--vehicles', bad({ geofenc: [] })], /unknown key "geofenc"/],
      [[scenario, '--broker', 'memory', '--vehicles', bad({ geofence: [] })], /geofence must be a non-empty list/],
      [[scenario, '--broker', 'memory', '--vehicles', bad({ fleet: 'nope' })], /fleet "nope" is not a fleet/],
      [[scenario, '--broker', 'memory', '--vehicles', bad({ vehicles: [{ manufacturer: 'm', serialNumber: 'a' }, { manufacturer: 'm', serialNumber: 'b' }, { manufacturer: 'm', serialNumber: 'c' }] })], /3 serial numbers for a fleet of 2 vehicles/],
      [[scenario, '--broker', 'memory', '--vehicles', allow, '--speed', '2'], /--speed does not apply/],
      [['--broker', 'memory', '--vehicles', allow], /give the scenario file/],
    ];
    for (const [args, re] of cases) {
      const r = await cli(...args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err, args.join(' ')).toMatch(re);
    }
  }, 30_000);
});
