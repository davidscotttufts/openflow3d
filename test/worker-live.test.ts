import { afterEach, describe, expect, it, vi } from 'vitest';
import { Path, Simulation, Sink, Source, vec3 } from '../src/core/index.js';
import type { Timeline } from '../src/core/timeline.js';
import { failures } from '../src/core/failures.js';
import { monitor } from '../src/core/monitor.js';
import { scenarioTimeline } from '../src/scenario/build.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { WorkerTimeline, type LiveInfo, type WorkerLike, type WorkerEventLike } from '../src/worker/index.js';
import { LiveRunner } from '../src/worker/live-serve.js';
import { ALIVE, FLAGS, HOLD, HOLDER, ID, PITCH, PosePacker, STRIDE, STYLE, X, YAW, Z, interpolate, snapBytes, snapViews, type LiveCommand, type LiveMessage } from '../src/worker/live-protocol.js';
import { EquipmentLayout } from '../src/worker/live-equipment.js';
import { crewSpec, equipmentState, fulfilmentSpec } from './fixtures/moving-equipment.js';
import { Fleet } from '../src/core/equipment/fleet.js';
import { LoopSorter } from '../src/core/equipment/sorter.js';
import { liveStressScenario } from '../bench/live-scenario.js';
import { seekYielding } from './helpers/yielding.js';

const mod = (m: string) => import(m) as Promise<any>;
const { existsSync, readFileSync } = await mod('node:fs');
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
// tsx runs the TypeScript worker script in the thread (a devDependency; OF3D_TSX points at another copy).
const tsx = ((): string | null => {
  if (env.OF3D_TSX) return env.OF3D_TSX;
  const local = new URL('../node_modules/tsx/dist/esm/api/index.mjs', import.meta.url);
  return existsSync(local) ? local.href : null;
})();
const requireTsx = !!env.OF3D_REQUIRE_BUILD;
const failuresSpec = JSON.parse(readFileSync(new URL('../examples/scenarios/goods-to-person-failures.json', import.meta.url), 'utf8'));

const open: WorkerTimeline[] = [];
afterEach(() => {
  for (const w of open.splice(0)) w.dispose();
  vi.restoreAllMocks();
});

/** A WorkerTimeline on a real worker_threads thread running serveLive() from source. */
async function threaded(spec: unknown, opts: Record<string, unknown> = {}): Promise<WorkerTimeline> {
  const { Worker } = await mod('node:worker_threads');
  const w = new Worker(new URL('./fixtures/live-worker.mjs', import.meta.url), { workerData: { tsx } });
  const wt = new WorkerTimeline(spec, { worker: w, ...opts });
  open.push(wt);
  return wt;
}

/**
 * The worker side in this thread, answering asynchronously as a real worker
 * would. Buffers are not detached (no structured clone); the runner only
 * writes into buffers handed back to it, as in a real worker.
 */
function inProcess(): { worker: WorkerLike; runner: LiveRunner; terminated: () => boolean; sent: LiveCommand[]; posted: LiveMessage[]; inject: (m: LiveMessage) => void } {
  const fns: ((e: WorkerEventLike) => void)[] = [];
  let terminated = false;
  const sent: LiveCommand[] = [];
  const posted: LiveMessage[] = [];
  const runner = new LiveRunner((m) => {
    posted.push(m);
    setTimeout(() => {
      if (!terminated) for (const fn of fns) fn({ data: m });
    }, 0);
  });
  const worker: WorkerLike = {
    postMessage: (m) => {
      sent.push(m as LiveCommand);
      setTimeout(() => !terminated && runner.handle(m as LiveCommand), 0);
    },
    addEventListener: (type, fn) => {
      if (type === 'message') fns.push(fn);
    },
    terminate: () => {
      terminated = true;
      runner.close();
    },
  };
  const inject = (m: LiveMessage) => fns.forEach((fn) => fn({ data: m }));
  return { worker, runner, terminated: () => terminated, sent, posted, inject };
}

/** Every placed load's pose, by id, as the worker sends them (Float32). */
function posesOf(sim: Simulation): Map<number, number[]> {
  const out = new Map<number, number[]>();
  sim.forEachLoad((l, p) => out.set(l.id, [p.x, p.y, p.z, p.yaw, p.pitch].map(Math.fround)));
  return out;
}

async function expectSameAsMain(wt: WorkerTimeline, spec: unknown, t: number, withInfo = true) {
  const tl = scenarioTimeline(spec);
  tl.onBuild((s) => void monitor(s));
  await seekYielding(tl, t); // tl.seek(t), letting the test worker answer on the way
  const main = tl.sim;
  expect(wt.sim.time).toBe(main.time);
  expect(wt.sim.stepCount).toBe(main.stepCount);
  expect(wt.sim.loadCount).toBe([...main.loads].filter((l) => l.holder).length);
  const want = posesOf(main);
  const got = posesOf(wt.sim);
  expect([...got.keys()].sort((a, b) => a - b)).toEqual([...want.keys()].sort((a, b) => a - b));
  for (const [id, p] of want) expect(got.get(id), `load ${id} at ${t}`).toEqual(p);
  // Vehicles, people, shuttles, lifts, sorter trays, trucks and the counts and states the view reads, exactly.
  const mainEq = equipmentState(main);
  const liveEq = equipmentState(wt.sim);
  for (const id of Object.keys(mainEq)) expect(liveEq[id], `${id} at ${t}`).toEqual(mainEq[id]);
  if (!withInfo) return;
  // Everything else: KPIs, counters, failures and heat, from the info channel.
  const info = wt.info!;
  expect(info.time).toBe(main.time);
  expect(info.kpis).toEqual(tl.context.kpis.map((k) => ({ name: k.name, value: k.value(main) })));
  expect(info.counters).toEqual(main.metrics.snapshot());
  expect(info.loadsCreated).toBe(main.loadsCreated);
  expect(info.loadsRemoved).toBe(main.loadsRemoved);
  expect([...info.down].sort()).toEqual([...failures(main).downTargets].sort());
  expect(Object.fromEntries(info.heat.utilisation)).toEqual(Object.fromEntries(monitor(main).heat('utilisation')));
  // ... and applied to the simulation the view draws.
  expect([...failures(wt.sim).downTargets].sort()).toEqual([...failures(main).downTargets].sort());
  expect(Object.fromEntries(monitor(wt.sim).heat('congestion'))).toEqual(Object.fromEntries(monitor(main).heat('congestion')));
  // A load's details: kind, size, holder and age.
  for (const l of main.loads) {
    if (!l.holder) continue;
    const c = wt.sim.getLoad(l.id)!;
    expect([c.kind, c.length, c.width, c.height, c.color, c.dest, c.holder?.id, c.createdAt]).toEqual([l.kind, l.length, l.width, l.height, l.color, l.dest, l.holder.id, Math.fround(l.createdAt)]);
  }
}

/** The kinds of moving part (vehicles, people, sorter trays, aisles, trucks, robot arms, pallet stacks) that were somewhere else, or doing something else, at one of the times. */
function movedKinds(seen: Record<string, unknown>[]): Set<string> {
  const kinds = new Set<string>();
  for (const id of Object.keys(seen[0]!)) {
    const first = seen[0]![id] as Record<string, unknown>;
    for (const key of ['vehicles', 'members', 'carriers', 'aisle', 'truck', 'picking', 'stack']) {
      if (!(key in first)) continue;
      if (seen.some((s) => JSON.stringify((s[id] as Record<string, unknown>)[key]) !== JSON.stringify(first[key]))) kinds.add(key);
    }
  }
  return kinds;
}

// ------------------------------------------------------------------ packing

/** Two loads on a short conveyor: one placed at once, one 2 s later. */
function tinySim() {
  const sim = new Simulation({ seed: 1 });
  const sink = new Sink(sim, { id: 'sink' });
  const t = sim.track({ id: 'belt', path: Path.line(vec3(0, 1, 0), vec3(4, 1, 0)), speed: 1 }).connect(sink);
  new Source(sim, { id: 'in', output: t, interval: 2, make: (s) => ({ kind: s.rng.next() < 0.5 ? 'tote' : 'case', color: 0x123456, dest: 'sink' }) });
  return sim;
}

describe('PosePacker: packing and unpacking poses', () => {
  it('writes id, pose, style, holder and flags for every placed load, with tables sent once', () => {
    const sim = tinySim();
    sim.advanceTo(3);
    const p = new PosePacker();
    const n = p.assign(sim);
    const buf = new ArrayBuffer(n * STRIDE * 4);
    const f32 = new Float32Array(buf);
    const i32 = new Int32Array(buf);
    p.write(sim, f32, i32);
    const tables = p.takeTables();
    const placed = [...sim.loads].filter((l) => l.holder);
    expect(p.count).toBe(placed.length);
    expect(placed.length).toBe(2);
    for (const l of placed) {
      const s = [...Array(n).keys()].find((k) => i32[k * STRIDE + ID] === l.id)!;
      const o = s * STRIDE;
      const pose = sim.poseOf(l)!;
      expect(i32[o + FLAGS]! & ALIVE).toBe(ALIVE);
      expect([f32[o + X], f32[o + Z], f32[o + YAW], f32[o + PITCH]]).toEqual([pose.x, pose.z, pose.yaw, pose.pitch].map(Math.fround));
      expect(tables.styles[i32[o + STYLE]!]).toEqual({ kind: l.kind, length: l.length, width: l.width, height: l.height, color: 0x123456, dest: 'sink' });
      expect(tables.names[i32[o + HOLDER]!]).toBe('belt');
    }
    // Nothing new: nothing sent again.
    p.assign(sim);
    p.write(sim, f32, i32);
    expect(p.takeTables()).toEqual({ styles: [], names: [] });
  });

  it('keeps a load in its slot while it is in the system, and reuses the slots of loads that left', () => {
    const sim = tinySim();
    const p = new PosePacker();
    const slotOf = new Map<number, number>();
    const seen: number[] = [];
    let max = 0;
    for (let t = 1; t <= 40; t += 0.5) {
      sim.advanceTo(t);
      const n = p.assign(sim);
      max = Math.max(max, n);
      const buf = new ArrayBuffer(Math.max(1, n) * STRIDE * 4);
      const i32 = new Int32Array(buf);
      p.write(sim, new Float32Array(buf), i32);
      const alive = new Set<number>();
      for (let s = 0; s < n; s++) {
        if (!(i32[s * STRIDE + FLAGS]! & ALIVE)) continue;
        const id = i32[s * STRIDE + ID]!;
        alive.add(id);
        if (slotOf.has(id)) expect(slotOf.get(id), `load ${id} moved slot`).toBe(s);
        slotOf.set(id, s);
        seen.push(id);
      }
      // Every placed load is there, and only those.
      expect([...alive].sort()).toEqual([...sim.loads].filter((l) => l.holder).map((l) => l.id).sort());
    }
    // About twenty loads went through, two or three at a time: their slots were reused.
    expect(new Set(seen).size).toBeGreaterThan(15);
    expect(max).toBeLessThanOrEqual(4);
  });
});

describe('interpolate: poses between two snapshots', () => {
  const snap = (records: [id: number, x: number, z: number, yaw: number][]) => {
    const buf = new ArrayBuffer(records.length * STRIDE * 4);
    const f32 = new Float32Array(buf);
    const i32 = new Int32Array(buf);
    records.forEach(([id, x, z, yaw], s) => {
      const o = s * STRIDE;
      i32[o + ID] = id;
      f32[o + X] = x;
      f32[o + Z] = z;
      f32[o + YAW] = yaw;
      i32[o + FLAGS] = id ? ALIVE : 0;
    });
    return { f32, i32, eq: new Float64Array(0) };
  };
  const out = () => ({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });

  it('moves in a straight line, the short way round, and exactly onto each snapshot at 0 and 1', () => {
    const a = snap([[7, 0, 0, 3.1]]);
    const b = snap([[7, 2, 4, -3.1]]);
    expect(interpolate(a, 1, b, 0, 0, out())).toMatchObject({ x: 0, z: 0, yaw: Math.fround(3.1) });
    expect(interpolate(a, 1, b, 0, 1, out())).toMatchObject({ x: 2, z: 4, yaw: Math.fround(-3.1) });
    const mid = interpolate(a, 1, b, 0, 0.5, out());
    expect(mid.x).toBeCloseTo(1);
    expect(mid.z).toBeCloseTo(2);
    // 3.1 to −3.1 is 0.08 rad the short way (through π), not 6.2 the long way (through 0).
    expect(Math.abs(Math.abs(mid.yaw) - Math.PI)).toBeLessThan(0.01);
  });

  it('uses the newer pose for a load that was not in the older snapshot (new, or another load in the slot)', () => {
    const a = snap([[7, 0, 0, 0], [0, 0, 0, 0]]);
    const b = snap([[8, 5, 5, 1], [9, 3, 3, 1]]);
    expect(interpolate(a, 2, b, 0, 0.5, out())).toMatchObject({ x: 5, z: 5, yaw: 1 });
    expect(interpolate(a, 2, b, 1, 0.5, out())).toMatchObject({ x: 3, z: 3, yaw: 1 });
    // A slot beyond the older snapshot's records.
    expect(interpolate(a, 1, b, 1, 0.5, out())).toMatchObject({ x: 3, z: 3 });
    expect(interpolate(null, 0, b, 0, 0.5, out())).toMatchObject({ x: 5, z: 5 });
  });
});

// ------------------------------------------------------------------ options and commands

describe('EquipmentLayout: moving parts of equipment', () => {
  /** A run of the fulfilment centre at `t`, and its equipment section. */
  const at = (t: number) => {
    const tl = scenarioTimeline(fulfilmentSpec());
    tl.seek(t);
    const layout = new EquipmentLayout(tl.sim);
    const f = new Float64Array(layout.words);
    layout.write(tl.sim, f);
    return { sim: tl.sim, layout, f };
  };
  /** A run never stepped (as a WorkerTimeline builds for drawing), showing sections. */
  const shown = () => {
    const tl = scenarioTimeline(fulfilmentSpec());
    const ctx = { load: () => undefined, held: () => [], stamp: 0 };
    return { sim: tl.sim, apply: new EquipmentLayout(tl.sim).bind(tl.sim, ctx) };
  };

  it('puts a snapshot\'s state on a run built for drawing, exactly', () => {
    const a = at(300);
    expect(a.layout.words).toBeGreaterThan(100);
    const s = shown();
    s.apply(null, a.f, 1);
    const want = equipmentState(a.sim);
    const got = equipmentState(s.sim);
    // Held loads are the shown run's (none here); the counts are the worker's.
    for (const id of Object.keys(want)) expect(got[id], id).toEqual(want[id]);
  }, 60_000);

  it('moves between two snapshots: straight lines, headings the short way, trays forward round the loop, states as in the older one', () => {
    // Two forklifts are driving then.
    const a = at(700);
    const b = at(701);
    const s = shown();
    s.apply(a.f, b.f, 0.5);
    const fleet = (sim: Simulation) => [...sim.nodes].find((n) => n instanceof Fleet) as Fleet;
    const [va, vb, vs] = [fleet(a.sim), fleet(b.sim), fleet(s.sim)].map((f) => f.vehicles);
    let moving = 0;
    vs!.forEach((v, i) => {
      const x = va![i]!;
      const y = vb![i]!;
      expect(v.pos.x).toBeCloseTo((x.pos.x + y.pos.x) / 2, 9);
      expect(v.pos.z).toBeCloseTo((x.pos.z + y.pos.z) / 2, 9);
      const d = Math.atan2(Math.sin(y.yaw - x.yaw), Math.cos(y.yaw - x.yaw));
      // (A half turn either way is as short: skip it.)
      if (Math.abs(d) < Math.PI - 1e-6) expect(Math.abs(Math.atan2(Math.sin(v.yaw - x.yaw), Math.cos(v.yaw - x.yaw)) - d / 2)).toBeLessThan(1e-9);
      expect(v.state).toBe(x.state);
      if (x.pos.x !== y.pos.x || x.pos.z !== y.pos.z) moving++;
    });
    expect(moving).toBeGreaterThan(0);
    // A heading across ±π goes the short way.
    const fa = Float64Array.from(a.f);
    const fb = Float64Array.from(a.f);
    const yawAt = findVehicleYaw(a.sim);
    fa[yawAt] = Math.PI - 0.1;
    fb[yawAt] = -Math.PI + 0.1;
    s.apply(fa, fb, 0.5);
    expect(Math.abs(Math.abs(vs![0]!.yaw) - Math.PI)).toBeLessThan(1e-9);
    // Sorter trays: from near the end of the loop forward past its start, not back round it.
    const sorter = [...s.sim.nodes].find((n) => n instanceof LoopSorter) as LoopSorter;
    const off = findSorterOffset(a.sim);
    fa[off] = sorter.length - 0.2;
    fb[off] = 0.2;
    s.apply(fa, fb, 0.5);
    expect(sorter.carrierAt(0)).toBeCloseTo(0, 9);
  }, 60_000);
});

/** Where the first vehicle's heading and the sorter's tray offset are in the fulfilment centre's section (found by writing marked runs). */
function findVehicleYaw(sim: Simulation): number {
  const layout = new EquipmentLayout(sim);
  const f = new Float64Array(layout.words);
  layout.write(sim, f);
  const v = ([...sim.nodes].find((n) => n instanceof Fleet) as Fleet).vehicles[0] as { yaw: number };
  const was = v.yaw;
  v.yaw = 1234.5;
  const g = new Float64Array(layout.words);
  layout.write(sim, g);
  v.yaw = was;
  return g.findIndex((x, i) => !Object.is(x, f[i]));
}
function findSorterOffset(sim: Simulation): number {
  const layout = new EquipmentLayout(sim);
  const f = new Float64Array(layout.words);
  layout.write(sim, f);
  const s = [...sim.nodes].find((n) => n instanceof LoopSorter) as unknown as { offset: number };
  const was = s.offset;
  s.offset = 0.123456;
  const g = new Float64Array(layout.words);
  layout.write(sim, g);
  s.offset = was;
  return g.findIndex((x, i) => !Object.is(x, f[i]));
}

describe('WorkerTimeline: options and commands', () => {
  it('refuses bad options with errors that name the problem, before starting a worker', () => {
    const made = vi.fn(() => inProcess().worker);
    const spec = goodsToPersonSpec();
    expect(() => new WorkerTimeline(spec, { worker: made, transprt: 'shared' } as never)).toThrow(/unknown option "transprt" \(did you mean "transport"\?\)/);
    expect(() => new WorkerTimeline(spec, { worker: made, transport: 'copy' } as never)).toThrow(/transport must be "auto", "shared" or "transfer", got "copy"/);
    expect(() => new WorkerTimeline(spec, { worker: made, lead: -1 })).toThrow(/lead must be a number from 0 to 10, got -1/);
    expect(() => new WorkerTimeline(spec, { worker: made, lead: NaN })).toThrow(/lead must be a number from 0 to 10, got NaN/);
    expect(() => new WorkerTimeline(spec, { worker: made, infoEvery: '5' as never })).toThrow(/infoEvery must be a number from 0 to 3600000, got "5"/);
    expect(() => new WorkerTimeline(spec, { worker: made, seed: 1.5 })).toThrow(/seed 1.5 must be a whole number/);
    expect(() => new WorkerTimeline(spec, { worker: made, checkpoints: { every: 0 } })).toThrow(/checkpoints.every must be a positive number/);
    expect(() => new WorkerTimeline({ version: 1, nodes: [{ type: 'track' }] }, { worker: made })).toThrow(/scenario/i);
    expect(() => new WorkerTimeline(spec, undefined as never)).toThrow(/options must be an object with a worker/);
    expect(made).not.toHaveBeenCalled();
    expect(() => new WorkerTimeline(spec, { worker: {} as never })).toThrow(/worker must be a Worker \(or a Node worker_threads Worker\), or a function that makes one/);
  });

  it('checks commands and listeners', async () => {
    const wt = new WorkerTimeline(goodsToPersonSpec(), { worker: inProcess().worker });
    open.push(wt);
    expect(() => wt.seek(NaN)).toThrow(/seek: time must be a finite number of seconds, got NaN/);
    expect(() => (wt.speed = 0)).toThrow(/speed must be a number of simulated seconds per second, above 0/);
    expect(() => (wt.speed = NaN)).toThrow(/at most 1000000, got NaN/);
    expect(() => wt.on('infos' as never, () => {})).toThrow(/unknown event "infos"; events are "snapshot", "info", "error"/);
    expect(() => wt.on('info', 'x' as never)).toThrow(/listener must be a function/);
    expect(() => wt.sim.step()).toThrow(/runs in the worker and is not stepped here/);
    await wt.ready();
  });

  it('play, speed and pause run the worker on its own clock; seek and reset move it', async () => {
    const w = inProcess();
    const wt = new WorkerTimeline(goodsToPersonSpec(), { worker: w.worker, infoEvery: 20 });
    open.push(wt);
    await wt.ready();
    expect(wt.sim.time).toBe(0);
    wt.play(400);
    expect(wt.playing).toBe(true);
    await vi.waitFor(() => expect(wt.info!.time).toBeGreaterThan(20), { timeout: 20_000, interval: 20 });
    wt.speed = 2000;
    expect(w.sent.at(-1)).toMatchObject({ type: 'speed', speed: 2000 });
    wt.pause();
    expect(wt.playing).toBe(false);
    await wt.ready();
    const stopped = w.runner.sim!.time;
    await new Promise((r) => setTimeout(r, 100));
    expect(w.runner.sim!.time).toBe(stopped);
    // The paused worker is shown exactly where it stopped.
    expect(wt.sim.time).toBe(stopped);
    await expectSameAsMain(wt, goodsToPersonSpec(), stopped);
    wt.seek(42);
    await wt.ready();
    await expectSameAsMain(wt, goodsToPersonSpec(), 42);
    wt.reset();
    await wt.ready();
    expect(wt.sim.time).toBe(0);
    expect(wt.info!.time).toBe(0);
    await expectSameAsMain(wt, goodsToPersonSpec(), 0);
  }, 60_000);

  it('after a seek mid-play, draws only the new run, not snapshots of the old one still on their way', async () => {
    const spec = liveStressScenario({ loops: 3, per: 20 });
    const wt = new WorkerTimeline(spec, { worker: inProcess().worker, publishEvery: 0 });
    open.push(wt);
    await wt.ready();
    let t = 0;
    for (let i = 0; i < 40; i++) {
      t += 0.5;
      wt.sim.advanceTo(t);
      await new Promise((r) => setTimeout(r, 1));
    }
    // Snapshots of the old run are still coming when this seek is made.
    wt.seek(60);
    await wt.ready();
    for (let i = 0; i < 5; i++) {
      wt.sim.advanceTo(60); // a paused view's frames
      await new Promise((r) => setTimeout(r, 5));
    }
    await expectSameAsMain(wt, spec, 60);
  }, 60_000);

  it('hands back, and never draws, a snapshot of a run a seek has replaced', async () => {
    const w = inProcess();
    const wt = new WorkerTimeline(goodsToPersonSpec(), { worker: w.worker });
    open.push(wt);
    await wt.ready();
    wt.seek(30);
    await wt.ready();
    // A snapshot of the run before the seek (epoch 0), arriving late, a little ahead, with load 1 far away.
    const equip = new EquipmentLayout(scenarioTimeline(goodsToPersonSpec()).sim).words;
    const buffer = new ArrayBuffer(snapBytes(1, equip));
    const v = snapViews(buffer, 1, equip);
    v.f32[X] = 999;
    v.i32[ID] = 1;
    v.i32[FLAGS] = ALIVE;
    w.inject({ of3dLive: 1, type: 'snap', meta: { time: 30.5, step: 1525, epoch: 0, slots: 1, count: 1, styles: 0, names: 0, settled: 0 }, buffer, equip, styles: [], names: [] });
    expect(w.sent.some((m) => m.type === 'give' && m.buffer === buffer)).toBe(true);
    wt.sim.advanceTo(30.2); // a frame between the two
    wt.sim.forEachLoad((_l, p) => expect(p.x).toBeLessThan(100));
    wt.seek(30);
    await wt.ready();
    await expectSameAsMain(wt, goodsToPersonSpec(), 30);
  });

  it('a seek that shows a snapshot already here keeps it on show while later snapshots arrive', async () => {
    const w = inProcess();
    const wt = new WorkerTimeline(goodsToPersonSpec(), { worker: w.worker });
    open.push(wt);
    await wt.ready();
    wt.seek(30);
    await wt.ready();
    const inner = wt as unknown as { snaps: { meta: { time: number; step: number } }[]; pinned: boolean; epoch: number };
    const at = inner.snaps[inner.snaps.length - 1]!.meta;
    // Seek to the time on show again: that snapshot and its info are here, so it is pinned, and nothing is asked of the worker.
    const sentBefore = w.sent.length;
    wt.seek(at.time);
    expect(inner.pinned).toBe(true);
    expect(w.sent.length).toBe(sentBefore);
    // The worker was still running toward an earlier target: more snapshots of this run than the page keeps arrive.
    const equip = new EquipmentLayout(scenarioTimeline(goodsToPersonSpec()).sim).words;
    for (let k = 1; k <= HOLD + 2; k++) {
      const buffer = new ArrayBuffer(snapBytes(0, equip));
      w.inject({ of3dLive: 1, type: 'snap', meta: { time: at.time + k * 0.34, step: at.step + k * 17, epoch: inner.epoch, slots: 0, count: 0, styles: 0, names: 0, settled: 0 }, buffer, equip, styles: [], names: [] });
    }
    expect(wt.sim.time).toBe(at.time);
    expect(wt.sim.stepCount).toBe(at.step);
    await wt.ready();
    expect(wt.sim.time).toBe(at.time);
  });

  it('stops with an error that says why when the worker lays equipment out differently (another version)', async () => {
    const w = inProcess();
    const wt = new WorkerTimeline(goodsToPersonSpec(), { worker: w.worker });
    open.push(wt);
    await wt.ready();
    const buffer = new ArrayBuffer(snapBytes(1, 3));
    w.inject({ of3dLive: 1, type: 'snap', meta: { time: 1, step: 50, epoch: 0, slots: 0, count: 0, styles: 0, names: 0, settled: 1 }, buffer, equip: 3, styles: [], names: [] });
    expect(wt.error?.message).toMatch(/3 words of equipment state per snapshot where this page expects \d+; are the worker script and the page from the same openflow3d version\?/);
    expect(() => wt.sim.advanceTo(2)).toThrow(/same openflow3d version/);
  });

  it('ready() waits for the time asked for, not a snapshot on the way there', async () => {
    const w = inProcess();
    const wt = new WorkerTimeline(goodsToPersonSpec(), { worker: w.worker, publishEvery: 0, infoEvery: 0 });
    open.push(wt);
    await wt.ready();
    let snaps = 0;
    wt.on('snapshot', () => snaps++);
    wt.sim.advanceTo(0.02); // a frame: the clock moves...
    wt.sim.advanceTo(300); // ...far, in one go
    await wt.ready();
    expect(snaps).toBeGreaterThan(1); // it published on the way
    expect(wt.workerTime).toBeGreaterThanOrEqual(300);
  }, 60_000);

  it("a frame on a snapshot's own time shows that snapshot exactly, even with a later one here", async () => {
    const spec = liveStressScenario({ loops: 3, per: 20 });
    const wt = new WorkerTimeline(spec, { worker: inProcess().worker, publishEvery: 0 });
    open.push(wt);
    await wt.ready();
    let t = 0;
    const held = () => (wt as unknown as { snaps: { meta: { time: number } }[] }).snaps.map((s) => s.meta.time);
    for (let i = 0; i < 200 && !(held().length >= 2 && held()[0]! > 0); i++) {
      t += 0.1;
      wt.sim.advanceTo(t);
      await new Promise((r) => setTimeout(r, 1));
    }
    const [first, second] = held();
    expect(second).toBeGreaterThan(first!);
    wt.sim.advanceTo(first!);
    await expectSameAsMain(wt, spec, first!, false);
  }, 60_000);

  it('fills in slices: a long seek never holds the worker for long, and sends nothing until it gets there', async () => {
    // The worker side runs in this thread here, so a timer here fires only between its slices. Each time
    // one fires it notes how far the worker has got. This counts steps, not milliseconds: a slice ends
    // after 8 ms, so a slower or busier machine takes fewer steps in each, never more.
    const w = inProcess();
    const spec = liveStressScenario({ loops: 20, per: 100 });
    const wt = new WorkerTimeline(spec, { worker: w.worker });
    open.push(wt);
    await wt.ready();
    const sim = w.runner.sim!;
    const from = sim.stepCount;
    const seen: number[] = [];
    const probe = setInterval(() => seen.push(sim.stepCount), 1);
    const before = w.posted.length;
    wt.seek(70);
    await wt.ready();
    clearInterval(probe);
    expect(w.runner.sim).toBe(sim); // the same run, stepped forward (no rebuild)
    const steps = sim.stepCount - from;
    // Long enough for a fill in one go to show (2,000 loads, 3,500 steps).
    expect(steps).toBeGreaterThanOrEqual(3400);
    // The page's timer saw the worker part way many times, and no slice took a third of the steps (the
    // early ones, with few loads about, take the most steps in their 8 ms).
    const marks = [from, ...seen, sim.stepCount];
    const partWay = new Set(seen.filter((s) => s > from && s < sim.stepCount)).size;
    const biggest = Math.max(...marks.slice(1).map((s, i) => s - marks[i]!));
    expect(partWay).toBeGreaterThanOrEqual(8);
    expect(biggest).toBeLessThan(steps / 3);
    // Only what the page needs at the end: a snapshot, its info (and a larger ring or buffer if it grew).
    expect(w.posted.length - before).toBeLessThanOrEqual(3);
    await expectSameAsMain(wt, spec, 70);
  }, 60_000);

  it('prepares checkpoints while idle, and seeks back from them', async () => {
    const w = inProcess();
    const spec = goodsToPersonSpec();
    const wt = new WorkerTimeline(spec, { worker: w.worker, checkpoints: { every: 20 } });
    open.push(wt);
    wt.seek(100);
    await wt.ready();
    const tl = (w.runner as unknown as { tl: Timeline<unknown> }).tl;
    // Wait for the idle worker to get there (however long a busy machine takes), then check exactly which.
    await vi.waitFor(() => expect(tl.checkpoints.length).toBeGreaterThanOrEqual(5), { timeout: 30_000, interval: 10 });
    expect(tl.checkpoints).toEqual([20, 40, 60, 80, 100]);
    const rebuilds = tl.rebuilds;
    wt.seek(50);
    await wt.ready();
    expect(tl.rebuilds).toBe(rebuilds);
    expect(tl.restores).toBeGreaterThan(0);
    await expectSameAsMain(wt, spec, 50);
  }, 60_000);

  it('ignores targets sent for a run a seek has since replaced', () => {
    const posted: LiveMessage[] = [];
    const r = new LiveRunner((m) => posted.push(m));
    r.handle({ of3dLive: 1, type: 'init', scenario: goodsToPersonSpec(), transport: 'transfer', publishEvery: 15, infoEvery: 250 });
    r.handle({ of3dLive: 1, type: 'seek', epoch: 2, t: 5 });
    expect(r.sim!.time).toBeCloseTo(5);
    r.handle({ of3dLive: 1, type: 'to', epoch: 1, t: 50 }); // stale: from before the seek
    r.handle({ of3dLive: 1, type: 'play', epoch: 1, speed: 100 });
    expect((r as unknown as { target: number }).target).toBeCloseTo(5);
    expect((r as unknown as { clock: unknown }).clock).toBeNull();
    r.handle({ of3dLive: 1, type: 'to', epoch: 2, t: 6 });
    expect((r as unknown as { target: number }).target).toBe(6);
    r.close();
  });

  it('ready() resolves while the worker plays on its own clock: once it has reached the time sought', async () => {
    const wt = new WorkerTimeline(goodsToPersonSpec(), { worker: inProcess().worker });
    open.push(wt);
    await wt.ready();
    wt.play(2);
    wt.seek(50);
    expect(await within(wt.ready(), 10_000)).toBe('ready');
    const half = wt.sim.dt / 2;
    expect(wt.sim.time + half).toBeGreaterThanOrEqual(50);
    expect(wt.info!.time + half).toBeGreaterThanOrEqual(50);
    expect(wt.info!.step).toBeLessThanOrEqual(wt.sim.stepCount);
    // Without a seek too: a snapshot at or past the time on show, with its info.
    await new Promise((r) => setTimeout(r, 300));
    const shown = wt.sim.time;
    expect(await within(wt.ready(), 10_000)).toBe('ready');
    expect(wt.sim.time).toBeGreaterThanOrEqual(shown);
    wt.pause();
    expect(await within(wt.ready(), 10_000)).toBe('ready');
  }, 60_000);

  it('on its own clock, the worker sends every info with a snapshot of the same step', async () => {
    const posted: LiveMessage[] = [];
    const r = new LiveRunner((m) => posted.push(m));
    r.handle({ of3dLive: 1, type: 'init', scenario: goodsToPersonSpec(), transport: 'transfer', publishEvery: 30, infoEvery: 7 });
    r.handle({ of3dLive: 1, type: 'play', epoch: 0, speed: 20 });
    const give = (m: LiveMessage) => m.type === 'snap' && setTimeout(() => r.handle({ of3dLive: 1, type: 'give', buffer: m.buffer }), 0);
    let seen = 0;
    for (let i = 0; i < 60; i++) {
      await new Promise((res) => setTimeout(res, 10));
      for (const m of posted.slice(seen)) give(m);
      seen = posted.length;
    }
    r.close();
    const snaps = new Set(posted.flatMap((m) => (m.type === 'snap' ? [m.meta.step] : [])));
    const infos = posted.flatMap((m) => (m.type === 'info' ? [m.info.step] : []));
    expect(infos.length).toBeGreaterThan(20);
    expect(infos.filter((s) => !snaps.has(s))).toEqual([]);
  }, 60_000);

  it('a pause on the step last published while running publishes it again, settled, so ready() resolves', async () => {
    const posted: LiveMessage[] = [];
    const r = new LiveRunner((m) => posted.push(m));
    r.handle({ of3dLive: 1, type: 'init', scenario: goodsToPersonSpec(), transport: 'transfer', publishEvery: 30, infoEvery: 250 });
    r.handle({ of3dLive: 1, type: 'play', epoch: 0, speed: 1e-6 });
    r.handle({ of3dLive: 1, type: 'seek', epoch: 1, t: 2 }); // reached at once, while the clock runs: published, not settled
    const last = () => posted.filter((m) => m.type === 'snap').at(-1) as Extract<LiveMessage, { type: 'snap' }>;
    expect(last().meta).toMatchObject({ epoch: 1, settled: 0 });
    const step = last().meta.step;
    r.handle({ of3dLive: 1, type: 'give', buffer: last().buffer });
    r.handle({ of3dLive: 1, type: 'pause', epoch: 1 });
    await new Promise((res) => setTimeout(res, 20));
    expect(last().meta).toMatchObject({ epoch: 1, step, settled: 1 });
    r.close();
  });

  it('an info or snapshot listener that throws is reported, and neither the other listeners nor ready() are held up', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const wt = new WorkerTimeline(goodsToPersonSpec(), { worker: inProcess().worker });
    open.push(wt);
    await wt.ready();
    let infos = 0;
    let snaps = 0;
    wt.on('info', () => {
      throw new Error('listener bug');
    });
    wt.on('info', () => infos++);
    wt.on('snapshot', () => {
      throw new Error('snapshot listener bug');
    });
    wt.on('snapshot', () => snaps++);
    wt.seek(50);
    expect(await within(wt.ready(), 10_000)).toBe('ready');
    expect(wt.info!.time).toBe(wt.sim.time);
    expect([infos, snaps]).toEqual([1, 1]);
    expect(errors.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/a "snapshot" listener threw: snapshot listener bug/), expect.stringMatching(/an "info" listener threw: listener bug/)]);
  }, 60_000);

  it('a seek to a time 1.4 steps past a snapshot here asks the worker (it is another step), and one 0.4 steps past shows it', async () => {
    const spec = goodsToPersonSpec();
    const wt = new WorkerTimeline(spec, { worker: inProcess().worker });
    open.push(wt);
    wt.seek(20);
    await wt.ready();
    const dt = wt.sim.dt;
    const at = wt.sim.time;
    wt.seek(at + 0.4 * dt); // the same step: shown at once
    expect(wt.sim.time).toBe(at);
    await wt.ready();
    await expectSameAsMain(wt, spec, at + 0.4 * dt);
    wt.seek(at + 1.4 * dt);
    await wt.ready();
    expect(wt.sim.time).toBeGreaterThan(at);
    await expectSameAsMain(wt, spec, at + 1.4 * dt);
  }, 60_000);

  it('never shows info for a step ahead of the picture while frames drive the worker', async () => {
    const spec = liveStressScenario({ loops: 3, per: 20 });
    const wt = new WorkerTimeline(spec, { worker: inProcess().worker, publishEvery: 0, infoEvery: 0, lead: 0.5 });
    open.push(wt);
    await wt.ready();
    const infos = () => (wt as unknown as { infos: LiveInfo[] }).infos;
    let t = 0;
    let checked = 0;
    let ahead = 0;
    while (t < 20) {
      t = Math.round((t + 1 / 3) * 1e6) / 1e6;
      wt.sim.advanceTo(t);
      await new Promise((r) => setTimeout(r, 4));
      wt.sim.advanceTo(t);
      if (wt.info) {
        checked++;
        expect(wt.info.step, `frame at ${t}`).toBeLessThanOrEqual(wt.sim.stepCount);
        if (infos().some((i) => i.step > wt.sim.stepCount)) ahead++;
      }
      // Then the same frame again once an info past it is here (waiting on the worker, not the clock, so a
      // busy machine where the worker lags the frames still puts the info-ahead case to the test).
      await arrival(wt, 'info', () => infos().some((i) => i.time > t));
      wt.sim.advanceTo(t);
      if (!wt.info) continue;
      checked++;
      expect(wt.info.step, `frame at ${t}`).toBeLessThanOrEqual(wt.sim.stepCount);
      if (infos().some((i) => i.step > wt.sim.stepCount)) ahead++;
    }
    expect(checked).toBeGreaterThan(30);
    // The worker's info was often ahead of the picture, so the check above meant something.
    expect(ahead).toBeGreaterThan(5);
  }, 60_000);

  it('never hands out info for a step the picture has stepped back from', async () => {
    const spec = liveStressScenario({ loops: 3, per: 20 });
    const wt = new WorkerTimeline(spec, { worker: inProcess().worker, publishEvery: 0, infoEvery: 0 });
    open.push(wt);
    await wt.ready();
    wt.seek(15);
    await wt.ready();
    expect(wt.info!.step).toBeGreaterThan(1);
    // The picture steps back (as when a snapshot for an earlier step is put on show, which under
    // CI load raced the info that was already showing): info must follow it, not stay ahead.
    (wt as unknown as { mirror: { stepCount: number } }).mirror.stepCount = 1;
    expect(wt.info === null || wt.info.step <= 1).toBe(true);
  }, 60_000);

  it('the shared ring grows past 1,024 loads and still gives every load (shared)', async () => {
    const spec = liveStressScenario({ loops: 14, per: 100 });
    const wt = new WorkerTimeline(spec, { worker: inProcess().worker, transport: 'shared' });
    open.push(wt);
    await wt.ready();
    const capacity = () => (wt as unknown as { ringCapacity: number }).ringCapacity;
    expect(capacity()).toBe(1024);
    wt.seek(70);
    await wt.ready();
    expect(wt.sim.loadCount).toBe(1400);
    expect(capacity()).toBeGreaterThanOrEqual(1400);
    await expectSameAsMain(wt, spec, 70);
  }, 60_000);
});

/**
 * 'ready' if `p` resolves within `ms`, else 'waiting'. A guard against ready() never resolving, not a
 * speed check: the callers give 10 s for what takes tens of milliseconds.
 */
function within(p: Promise<unknown>, ms: number): Promise<'ready' | 'waiting'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p.then(() => 'ready' as const), new Promise<'waiting'>((r) => (timer = setTimeout(() => r('waiting'), ms)))]).finally(() => clearTimeout(timer));
}

/**
 * Resolves as soon as a `event` arriving from the worker leaves `ok()` true (at once if it already is),
 * in the listener's own turn, before any later message. Waits on the worker, not the clock; the long
 * ceiling only turns a worker that never gets there into a failure that says so.
 */
function arrival(wt: WorkerTimeline, event: 'snapshot' | 'info', ok: () => boolean, ms = 30_000): Promise<void> {
  if (ok()) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`no ${event} from the worker made the condition true within ${ms} ms`));
    }, ms);
    const off = wt.on(event as 'info', () => {
      if (!ok()) return;
      off();
      clearTimeout(timer);
      resolve();
    });
  });
}

// ------------------------------------------------------------------ same results as the main thread

describe.skipIf(!tsx && !requireTsx)('WorkerTimeline on a worker thread: the same run as the main thread', () => {
  for (const transport of ['transfer', 'shared'] as const) {
    it(`gives the main-thread poses, KPIs, counters, failures and heat at several times and after seeks back (${transport})`, async () => {
      if (!tsx) throw new Error('tsx (a devDependency) is not installed: run `npm ci` (or point OF3D_TSX at tsx/esm/api)');
      const wt = await threaded(failuresSpec, { transport });
      expect(wt.transport).toBe(transport);
      await wt.ready();
      await expectSameAsMain(wt, failuresSpec, 0);
      let down = 0;
      for (const t of [37.3, 300, 1200, 180, 1200.01, 5, 2400]) {
        wt.seek(t);
        await wt.ready();
        await expectSameAsMain(wt, failuresSpec, t);
        down += wt.info!.down.length;
      }
      // Something was down at one of those times, or the failure check above proved nothing.
      expect(down).toBeGreaterThan(0);
    }, 120_000);

    it(`follows a view's frames to the same state, with interpolated poses between snapshots (${transport})`, async () => {
      if (!tsx) throw new Error('tsx is not installed');
      const spec = liveStressScenario({ loops: 4, per: 30 });
      const wt = await threaded(spec, { transport, publishEvery: 5 });
      await wt.ready();
      const sim = wt.sim;
      let t = 0;
      let between = 0;
      let frames = 0;
      while (t < 30) {
        t = Math.round((t + 1 / 3) * 1e6) / 1e6;
        sim.advanceTo(t);
        await new Promise((r) => setTimeout(r, 4));
        // Then the same frame again as soon as the worker has a snapshot past it. (A busy machine's worker
        // can lag 4 ms frames for the whole run, with nothing to interpolate toward: wait on it, not the clock.)
        await arrival(wt, 'snapshot', () => wt.workerTime > t);
        sim.advanceTo(t);
        frames++;
        if (sim.time > 0 && sim.time === t && sim.time % sim.dt > 1e-6) between++;
      }
      // Frames were drawn between two snapshots (interpolated, at the view's own time).
      expect(between, `${between} of ${frames} frames`).toBeGreaterThanOrEqual(5);
      // Stop at a step and wait: exact again.
      wt.seek(30);
      await wt.ready();
      await expectSameAsMain(wt, spec, 30);
    }, 120_000);
  }

  for (const transport of ['transfer', 'shared'] as const) {
    it(`moves vehicles, people, shuttles, lifts, sorter trays, trucks and robot arms as the main thread does (${transport})`, async () => {
      if (!tsx) throw new Error('tsx is not installed');
      const moved = new Set<string>();
      for (const [spec, times] of [
        [fulfilmentSpec(), [200, 600, 350]],
        [crewSpec(), [400, 1300, 650]],
      ] as const) {
        const wt = await threaded(spec, { transport });
        await wt.ready();
        const seen: Record<string, unknown>[] = [];
        for (const t of times) {
          wt.seek(t);
          await wt.ready();
          await expectSameAsMain(wt, spec, t);
          seen.push(equipmentState(wt.sim));
        }
        wt.dispose();
        for (const k of movedKinds(seen)) moved.add(k);
      }
      // Every kind moved between the times compared, so the comparisons above covered moving equipment.
      expect([...moved].sort()).toEqual(['aisle', 'carriers', 'members', 'picking', 'stack', 'truck', 'vehicles']);
    }, 120_000);
  }

  it('fills as fast as a main-thread seek, with a handful of messages and the page free meanwhile', async () => {
    if (!tsx) throw new Error('tsx is not installed');
    const spec = liveStressScenario({ loops: 40, per: 100 });
    const wt = await threaded(spec);
    await wt.ready();
    let messages = 0;
    wt.on('snapshot', () => messages++);
    wt.on('info', () => messages++);
    const elu = (performance as unknown as { eventLoopUtilization: (a?: unknown) => { utilization: number } }).eventLoopUtilization;
    // Speed is compared with the main thread's own seek, measured alongside, as a ratio with room to spare.
    // A busy machine can still slow one side and not the other for a moment, so a fill gets up to three
    // tries (from a fresh run each time) to show it; what each try sends and shows is checked every time.
    const tries: string[] = [];
    for (let k = 0; k < 3; k++) {
      if (k) {
        wt.seek(0); // back to a fresh run (no checkpoints)
        await wt.ready();
      }
      let t0 = performance.now();
      scenarioTimeline(spec).seek(70);
      const mainMs = performance.now() - t0;
      messages = 0;
      // The page is free while the worker fills: it spends most of the time idle, and its timer keeps firing.
      let worst = 0;
      let last = performance.now();
      const probe = setInterval(() => {
        const t = performance.now();
        worst = Math.max(worst, t - last);
        last = t;
      }, 5);
      const busy0 = elu();
      t0 = performance.now();
      wt.seek(70);
      await wt.ready();
      const fill = performance.now() - t0;
      const busy = elu(busy0).utilization;
      clearInterval(probe);
      expect(wt.sim.loadCount).toBe(4000);
      expect(wt.sim.time).toBeCloseTo(70, 6);
      // Only what the page needs at the end: a snapshot and its info (and a larger buffer if it grew).
      expect(messages).toBeLessThanOrEqual(3);
      // The worker's fill is the same steps as the main thread's seek (the worker thread also runs tsx here);
      // the page ran code for under half the fill; no turn of its timer waited 250 ms (a slice is 8 ms, and
      // the page has only a snapshot to take at the end).
      const fast = fill < mainMs * 2.5 + 500;
      tries.push(`fill ${fill.toFixed(0)} ms vs main ${mainMs.toFixed(0)} ms, page busy ${(busy * 100).toFixed(0)}%, worst gap ${worst.toFixed(0)} ms`);
      if (fast && busy < 0.5 && worst < 250) return;
    }
    expect.fail(`no fill of three was as fast as the main thread with the page free: ${tries.join('; ')}`);
  }, 180_000);

  it('picks "transfer" for "auto" when the page is not cross-origin isolated', async () => {
    if (!tsx) throw new Error('tsx is not installed');
    const wt = await threaded(goodsToPersonSpec());
    expect(wt.transport).toBe('transfer');
    await wt.ready();
  }, 60_000);
});

// ------------------------------------------------------------------ errors and disposal

describe('WorkerTimeline: errors in the worker surface on the main thread', () => {
  for (const [name, why] of [
    ['crash', /worker thread exited \(code 3\)/],
    ['throw', /boom in the live worker/],
    ['reply', /the worker could not build it/],
  ] as const) {
    it(`a worker that ${name === 'crash' ? 'exits' : name === 'throw' ? 'throws' : 'reports an error'}: "error" listeners, ready() and the next frame all see it`, async () => {
      const { Worker } = await mod('node:worker_threads');
      const wt = new WorkerTimeline({ ...goodsToPersonSpec(), name }, { worker: new Worker(new URL('./fixtures/live-worker-bad.mjs', import.meta.url)) });
      open.push(wt);
      const seen: Error[] = [];
      wt.on('error', (e) => seen.push(e));
      await expect(wt.ready()).rejects.toThrow(why);
      expect(seen.map((e) => e.message)).toEqual([expect.stringMatching(why)]);
      expect(wt.error?.message).toMatch(/^WorkerTimeline: /);
      expect(() => wt.sim.advanceTo(1)).toThrow(why);
    }, 60_000);
  }

  it('a simulation that throws in the worker: reported, and the worker stops stepping', async () => {
    const w = inProcess();
    const wt = new WorkerTimeline(goodsToPersonSpec(), { worker: w.worker });
    open.push(wt);
    await wt.ready();
    w.runner.sim!.step = () => {
      throw new Error('a node broke');
    };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    wt.seek(10);
    await expect(wt.ready()).rejects.toThrow(/WorkerTimeline: a node broke/);
    // No listener: it went to the console.
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/a node broke/));
  });
});

describe('WorkerTimeline: disposal', () => {
  it('ends the worker, rejects what waits, and refuses commands after', async () => {
    const w = inProcess();
    const wt = new WorkerTimeline(goodsToPersonSpec(), { worker: w.worker });
    const waiting = wt.ready();
    wt.dispose();
    expect(w.terminated()).toBe(true);
    expect(w.sent.at(-1)).toMatchObject({ type: 'close' });
    await expect(waiting).rejects.toThrow(/disposed/);
    await expect(wt.ready()).rejects.toThrow(/disposed/);
    expect(() => wt.seek(1)).toThrow(/WorkerTimeline.seek: the timeline has been disposed/);
    expect(() => wt.play()).toThrow(/disposed/);
    expect(() => (wt.speed = 2)).toThrow(/WorkerTimeline.speed: the timeline has been disposed/);
    // A view still drawing it gets no error, only no more motion.
    expect(wt.sim.advanceTo(5)).toBe(0);
    wt.dispose(); // twice is fine
  });

  it.skipIf(!tsx && !requireTsx)('ends a real worker thread', async () => {
    if (!tsx) throw new Error('tsx is not installed');
    const { Worker } = await mod('node:worker_threads');
    const thread = new Worker(new URL('./fixtures/live-worker.mjs', import.meta.url), { workerData: { tsx } });
    const exited = new Promise<number>((r) => thread.on('exit', r));
    const wt = new WorkerTimeline(goodsToPersonSpec(), { worker: thread });
    await wt.ready();
    wt.dispose();
    await expect(exited).resolves.toBeTypeOf('number');
  }, 60_000);
});

