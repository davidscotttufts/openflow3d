// The assistant benchmark's tasks: plain-language requests to build a
// scenario, each with expectations a correct scenario must meet. Every
// expected figure is derivable by hand; the derivation is in the comment
// above the task. Ranges allow for sampling noise over the three grading
// seeds (GRADE_SEEDS) and for reasonable modelling choices (conveyor speed,
// layout), not for a different reading of the request.
//
// The `reference` scenario meets the expectations. The mock provider submits
// it, and the harness test checks it, so a task whose figures are wrong
// fails in CI rather than in a paid run.
import type { NodeSpec, ScenarioSpec } from '../../src/core/index.js';
import {
  arrivals,
  busy,
  conveyorLength,
  counterRate,
  duration,
  emptyTransit,
  figure,
  hourly,
  nodes,
  ofType,
  perRun,
  spec,
  stationUtil,
  throughput,
  timeInSystem,
} from './expect.js';
import type { Task } from './types.js';

type P = [number, number, number];

/** A straight conveyor along +x from `start`. */
const belt = (id: string, start: P, length: number, exits: string[], extra: Partial<Extract<NodeSpec, { type: 'track' }>> = {}): NodeSpec => ({
  type: 'track',
  id,
  path: { start, segments: [{ straight: length }] },
  exits,
  ...extra,
});
const station = (id: string, position: P, processTime: Extract<NodeSpec, { type: 'station' }>['processTime'], output: string, extra: Partial<Extract<NodeSpec, { type: 'station' }>> = {}): NodeSpec => ({
  type: 'station',
  id,
  position,
  processTime,
  output,
  ...extra,
});
const scenario = (name: string, dur: number, nodes: NodeSpec[], more: Partial<ScenarioSpec> = {}): ScenarioSpec => ({ version: 1, name, duration: dur, nodes, ...more });

/**
 * Waypoints and one-way lanes of a loop: out along z = 0 from x = 0 to `length`,
 * back along z = `gap`, a waypoint every `step` metres. Pickup at "o0", drop-off at
 * "o<n>". Vehicles pass each other on it, unlike a single two-way corridor.
 */
function loop(length: number, step = 5, gap = 3) {
  const n = Math.round(length / step);
  const waypoints: Record<string, P> = {};
  const lanes: [string, string, 'one-way'][] = [];
  for (let i = 0; i <= n; i++) {
    waypoints[`o${i}`] = [(i * length) / n, 0, 0];
    waypoints[`r${i}`] = [(i * length) / n, 0, gap];
  }
  for (let i = 0; i < n; i++) {
    lanes.push([`o${i}`, `o${i + 1}`, 'one-way']);
    lanes.push([`r${i + 1}`, `r${i}`, 'one-way']);
  }
  lanes.push([`o${n}`, `r${n}`, 'one-way'], [`r0`, `o0`, 'one-way']);
  return { waypoints, lanes, homes: Array.from({ length: n - 1 }, (_, i) => `r${i + 1}`), pick: 'o0', drop: `o${n}` };
}

/** A loop sorter about 101 m round (two 35 m straights, two 5 m-radius ends) with an induct at 1 m and a chute every 8 m on the return side, each chute a short track into `to`. */
function sorter(id: string, chutes: { to: string; reject?: boolean }[], extra: Partial<Extract<NodeSpec, { type: 'sorter' }>> = {}): NodeSpec[] {
  const half = 35 + Math.PI * 5; // start of the return straight
  const out: NodeSpec[] = [
    {
      type: 'sorter',
      id,
      path: { start: [0, 0.8, 0], heading: 0, segments: [{ straight: 35 }, { arc: [5, 180] }, { straight: 35 }, { arc: [5, 180] }] },
      pitch: 1.2,
      speed: 2,
      maxLaps: 3,
      inducts: [{ id: `${id}-induct`, at: 1, capacity: 2 }],
      chutes: chutes.map((c, i) => ({ at: half + 4 + 8 * i, to: `${id}-chute-${i}`, ...(c.reject ? { reject: true } : {}) })),
      ...extra,
    },
  ];
  chutes.forEach((c, i) => {
    const x = 35 - 4 - 8 * i;
    out.push({ type: 'track', id: `${id}-chute-${i}`, path: { start: [x, 0.8, 10.6], segments: [{ to: [x, 0.5, 14] }] }, speed: 0.8, exits: [c.to] });
  });
  return out;
}

/** A shuttle aisle (8 levels × 24 bays, 2 lifts, 85 % full of 300 SKUs) with a conveyor loop past three pick stations, as in examples/scenarios/goods-to-person.json. */
const GTP_NODES: NodeSpec[] = [
  { type: 'aisle', id: 'aisle', position: [0, 0, 0], levels: 8, bays: 24, lifts: 2, lift: { speed: 5, accel: 4, handlingTime: 0.8 }, output: 'out', fill: { share: 0.85, skus: 300, load: { kind: 'tote', length: 0.6, width: 0.4, height: 0.32 } } },
  { type: 'track', id: 'out', speed: 1.2, path: { start: [-2.6, 0.8, 0.4], heading: 180, segments: [{ straight: 1.4 }, { arc: [1, -90] }, { straight: 1.1 }] }, exits: ['spur1', 'main2'] },
  { type: 'track', id: 'main2', speed: 1.2, path: { start: [-5, 0.8, 2.5], heading: 90, segments: [{ straight: 3 }] }, exits: ['spur2', 'main3'] },
  { type: 'track', id: 'main3', speed: 1.2, path: { start: [-5, 0.8, 5.5], heading: 90, segments: [{ straight: 3 }] }, exits: ['spur3', 'tail'] },
  { type: 'track', id: 'tail', speed: 1.2, path: { start: [-5, 0.8, 8.5], heading: 90, segments: [{ straight: 1.5 }, { arc: [1.5, 180] }] }, exits: ['ret0'] },
  { type: 'track', id: 'ret0', speed: 1.2, path: { start: [-8, 0.8, 10], heading: 270, segments: [{ straight: 1.5 }] }, exits: ['ret1'] },
  { type: 'track', id: 'ret1', speed: 1.2, path: { start: [-8, 0.8, 8.5], heading: 270, segments: [{ straight: 3 }] }, exits: ['ret2'] },
  { type: 'track', id: 'ret2', speed: 1.2, path: { start: [-8, 0.8, 5.5], heading: 270, segments: [{ straight: 3 }] }, exits: ['home'] },
  { type: 'track', id: 'home', speed: 1.2, path: { start: [-8, 0.8, 2.5], heading: 270, segments: [{ straight: 1.9 }, { arc: [1, 90] }, { straight: 4.4 }] }, exits: ['aisle'] },
  { type: 'track', id: 'spur1', speed: 1.2, path: { start: [-5, 0.8, 2.5], heading: 90, segments: [{ arc: [1, 90] }] }, exits: ['pick1'] },
  { type: 'station', id: 'pick1', position: [-6.5, 0.8, 3.5], yaw: 90, processTime: { uniform: [6, 10] }, output: 'exit1' },
  { type: 'track', id: 'exit1', speed: 1.2, path: { start: [-7, 0.8, 3.5], heading: 180, segments: [{ arc: [1, 90] }] }, exits: ['home'] },
  { type: 'track', id: 'spur2', speed: 1.2, path: { start: [-5, 0.8, 5.5], heading: 90, segments: [{ arc: [1, 90] }] }, exits: ['pick2'] },
  { type: 'station', id: 'pick2', position: [-6.5, 0.8, 6.5], yaw: 90, processTime: { uniform: [6, 10] }, output: 'exit2' },
  { type: 'track', id: 'exit2', speed: 1.2, path: { start: [-7, 0.8, 6.5], heading: 180, segments: [{ arc: [1, 90] }] }, exits: ['ret2'] },
  { type: 'track', id: 'spur3', speed: 1.2, path: { start: [-5, 0.8, 8.5], heading: 90, segments: [{ arc: [1, 90] }] }, exits: ['pick3'] },
  { type: 'station', id: 'pick3', position: [-6.5, 0.8, 9.5], yaw: 90, processTime: { uniform: [6, 10] }, output: 'exit3' },
  { type: 'track', id: 'exit3', speed: 1.2, path: { start: [-7, 0.8, 9.5], heading: 180, segments: [{ arc: [1, 90] }] }, exits: ['ret1'] },
];

/** Whether a distribution is exponential with this mean ({ exp }, or an erlang or gamma of shape 1). */
const isExp = (d: unknown, mean: number): boolean => {
  if (!d || typeof d !== 'object') return false;
  const o = d as { exp?: unknown; erlang?: unknown; gamma?: unknown };
  if (o.exp === mean) return true;
  const shaped = (Array.isArray(o.erlang) ? o.erlang : Array.isArray(o.gamma) ? o.gamma : null) as unknown[] | null;
  return !!shaped && shaped[0] === 1 && shaped[1] === mean;
};

/** Sorted busy shares of the stations, lowest first. */
const sortedUtil = (r: { stations: { busy: number }[] }) => r.stations.map((s) => s.busy).sort((a, b) => a - b);
const totalConsumed = (r: { consumedBySink: Record<string, number> }) => Object.values(r.consumedBySink).reduce((a, b) => a + b, 0);
const sinkShares = (r: { consumedBySink: Record<string, number> }) => {
  const t = totalConsumed(r);
  return Object.values(r.consumedBySink).map((v) => (t ? v / t : 0)).sort((a, b) => a - b);
};

export const TASKS: Task[] = [
  // ------------------------------------------------------------ conveyors and stations
  // λ = 3600/40 = 90/h, μ = 3600/30 = 120/h. Under capacity, so throughput ≈ λ = 90/h
  // and utilisation ρ = λ/μ = 0.75.
  {
    id: 'single-station',
    category: 'stations',
    prompt:
      'Build a scenario: totes arrive at random (Poisson), on average one every 40 seconds, onto a 20 m conveyor that feeds one pick station. Picking takes 30 seconds per tote on average (exponentially distributed). Picked totes leave the system. Run it for 1 hour.',
    expect: [nodes('station', 1), conveyorLength({ min: 19, max: 21 }), duration(3600), arrivals({ min: 76, max: 104 }), throughput({ min: 76, max: 104 }), stationUtil({ min: 0.63, max: 0.87 })],
    reference: scenario('Single pick station', 3600, [
      { type: 'source', id: 'in', output: 'feed', interval: { exp: 40 } },
      belt('feed', [0, 0.8, 0], 20, ['pick']),
      station('pick', [20.6, 0.8, 0], { exp: 30 }, 'out'),
      { type: 'sink', id: 'out' },
    ]),
  },
  // λ = 90/h shared by two stations of μ = 60/h each: throughput ≈ 90/h, mean
  // utilisation λ/(2μ) = 0.75 for any split that keeps both under capacity.
  // The trap: a conveyor whose loads have no destination sends every tote to
  // its first exit, so one station does all the work (60/h at most).
  // Sharing the work also means no tote waits for a busy picker while the
  // other is idle. Split at random onto a spur each, each picker is an M/M/1
  // with λ = 45/h, μ = 60/h: W = 1/(60 − 45) h = 240 s, plus ≈ 25 s on the
  // conveyor; the reference measures ≈ 314 s over 4 h. A belt that ends at
  // both stations, each tote bound for one of them, blocks at its head (the
  // tote for the busy picker holds up the one for the idle picker): ≈ 810 s,
  // and over 4 h its throughput is only just under the band, so the ceiling
  // on time in system is what tells the two apart. Run 4 h, not 1: over 1 h
  // about 6 totes are still inside at the end and the reference's 77/h sat
  // just over the floor.
  {
    id: 'two-pickers',
    category: 'stations',
    prompt:
      'Two pickers, each at their own station, are fed by a 20 m conveyor. Totes arrive every 40 s on average (random arrivals). Each pick takes 60 s on average, exponentially distributed. Both pickers share the work. Run 4 h.',
    expect: [nodes('station', 2), duration(14400), throughput({ min: 76, max: 104 }), stationUtil({ min: 0.63, max: 0.87 }), timeInSystem({ max: 500 })],
    reference: scenario('Two pickers', 14400, [
      { type: 'source', id: 'in', output: 'feed', interval: { exp: 40 }, load: { dest: ['p1', 'p2'] } },
      belt('feed', [0, 0.8, 0], 16, ['s1', 's2']),
      { type: 'track', id: 's1', path: { start: [16, 0.8, 0], segments: [{ arc: [2, -90] }, { straight: 1 }] }, exits: ['p1'] },
      { type: 'track', id: 's2', path: { start: [16, 0.8, 0], segments: [{ arc: [2, 90] }, { straight: 1 }] }, exits: ['p2'] },
      station('p1', [18, 0.8, -3.6], { exp: 60 }, 'out', { yaw: -90 }),
      station('p2', [18, 0.8, 3.6], { exp: 60 }, 'out', { yaw: 90 }),
      { type: 'sink', id: 'out' },
    ]),
  },
  // Deterministic: one tote every 30 s is 120/h exactly; a 20 s station is busy
  // 20/30 = 0.667 of the time. Over 2 h nothing is random, so the bands are tight.
  {
    id: 'deterministic-line',
    category: 'stations',
    prompt:
      'A fixed-rhythm line: exactly one carton every 30 seconds enters a 10 m conveyor to a labelling station that takes exactly 20 seconds per carton; labelled cartons leave. No randomness anywhere. Run 2 hours.',
    expect: [nodes('station', 1), duration(7200), throughput({ min: 117, max: 121 }), stationUtil({ min: 0.64, max: 0.68 })],
    reference: scenario('Deterministic line', 7200, [
      { type: 'source', id: 'in', output: 'feed', interval: 30 },
      belt('feed', [0, 0.8, 0], 10, ['label']),
      station('label', [10.6, 0.8, 0], 20, 'out'),
      { type: 'sink', id: 'out' },
    ]),
  },
  // Offered 180/h to a station that can do 3600/30 = 120/h: overloaded, so
  // throughput is capped near 120/h and the station is busy almost all the time.
  {
    id: 'overloaded-station',
    category: 'stations',
    prompt:
      'Show me an overloaded pick station: totes arrive at random at 180 per hour onto a 15 m conveyor, and the single station needs 30 s per tote on average (exponential). Run 1 hour.',
    expect: [nodes('station', 1), duration(3600), arrivals({ min: 100 }), throughput({ min: 100, max: 128 }), stationUtil({ min: 0.9 })],
    reference: scenario('Overloaded station', 3600, [
      { type: 'source', id: 'in', output: 'feed', rate: 180 },
      belt('feed', [0, 0.8, 0], 15, ['pick']),
      station('pick', [15.6, 0.8, 0], { exp: 30 }, 'out'),
      { type: 'sink', id: 'out' },
    ]),
  },
  // Tandem line: λ = 72/h (one per 50 s). Station 1 ρ = 25/50 = 0.5, station 2
  // ρ = 35/50 = 0.7. Throughput ≈ 72/h.
  {
    id: 'tandem-line',
    category: 'stations',
    prompt:
      'Two stations in series joined by conveyors: cases arrive at random every 50 s on average onto a 5 m conveyor to station A (25 s average, exponential), then a 5 m conveyor to station B (35 s average, exponential), then they leave. Run 2 hours.',
    expect: [
      nodes('station', 2),
      duration(7200),
      throughput({ min: 62, max: 82 }),
      perRun('lower station utilisation', (r) => sortedUtil(r)[0] ?? NaN, { min: 0.4, max: 0.6 }),
      perRun('higher station utilisation', (r) => sortedUtil(r)[1] ?? NaN, { min: 0.6, max: 0.8 }),
    ],
    reference: scenario('Tandem line', 7200, [
      { type: 'source', id: 'in', output: 'c1', interval: { exp: 50 } },
      belt('c1', [0, 0.8, 0], 5, ['A']),
      station('A', [5.6, 0.8, 0], { exp: 25 }, 'c2'),
      belt('c2', [6.2, 0.8, 0], 5, ['B']),
      station('B', [11.8, 0.8, 0], { exp: 35 }, 'out'),
      { type: 'sink', id: 'out' },
    ]),
  },
  // λ = 100/h, three stations with a mean of (60+120)/2 = 90 s each: utilisation
  // = 100 × 90 / 3600 / 3 = 0.833; throughput ≈ 100/h. Three stations with one
  // packer each, as the prompt says, not one station with capacity 3 (that is
  // two-up-station's subject): a station's utilisation is the share of time
  // with at least one load, which at capacity 3 reads ≈ 0.96.
  {
    id: 'three-packers',
    category: 'stations',
    prompt:
      'Three separate packing stations, one packer each, stand side by side off one infeed conveyor (about 15 m) and share its cartons. Cartons arrive at random at 100 per hour. Packing takes anywhere between 60 and 120 seconds, uniformly. Run 2 hours.',
    expect: [nodes('station', 3), duration(7200), throughput({ min: 85, max: 112 }), stationUtil({ min: 0.7, max: 0.92 })],
    reference: scenario('Three packers', 7200, [
      { type: 'source', id: 'in', output: 'feed', rate: 100, load: { dest: ['k1', 'k2', 'k3'] } },
      belt('feed', [0, 0.8, 0], 12, ['s1', 's2', 's3']),
      { type: 'track', id: 's1', path: { start: [12, 0.8, 0], segments: [{ arc: [2, -90] }, { straight: 1 }] }, exits: ['k1'] },
      belt('s2', [12, 0.8, 0], 3, ['k2']),
      { type: 'track', id: 's3', path: { start: [12, 0.8, 0], segments: [{ arc: [2, 90] }, { straight: 1 }] }, exits: ['k3'] },
      station('k1', [14, 0.8, -3.6], { uniform: [60, 120] }, 'out', { yaw: -90 }),
      station('k2', [15.6, 0.8, 0], { uniform: [60, 120] }, 'out'),
      station('k3', [14, 0.8, 3.6], { uniform: [60, 120] }, 'out', { yaw: 90 }),
      { type: 'sink', id: 'out' },
    ]),
  },
  // One station, two people working side by side: capacity 2, 2 × 3600/50 = 144/h
  // of capacity for 120/h offered. Throughput ≈ 120/h.
  {
    id: 'two-up-station',
    category: 'stations',
    prompt:
      'One pick station where two operators work side by side, so it can work on two totes at once. Each tote takes 50 s on average (exponential). Totes arrive at random at 120 per hour on a 10 m conveyor. Run 2 hours.',
    expect: [
      nodes('station', 1),
      duration(7200),
      spec('the station holds two totes at once (capacity 2)', (s) => ofType(s, 'station')[0]?.capacity === 2 || `capacity ${ofType(s, 'station')[0]?.capacity ?? 1}`),
      throughput({ min: 104, max: 136 }),
    ],
    reference: scenario('Two-up station', 7200, [
      { type: 'source', id: 'in', output: 'feed', rate: 120 },
      belt('feed', [0, 0.8, 0], 10, ['pick']),
      station('pick', [10.8, 0.8, 0], { exp: 50 }, 'out', { capacity: 2, columns: 2 }),
      { type: 'sink', id: 'out' },
    ]),
  },
  // 120/h, half to each of two lanes, so each sink gets ≈ 60/h: shares 0.5 ± noise.
  {
    id: 'split-lanes',
    category: 'conveyors',
    prompt:
      'Parcels arrive at random at 120 per hour on a 10 m conveyor that splits into two outbound lanes of 8 m each. Each parcel is addressed to one of the two lanes with equal probability, and each lane ends at its own shipping point. Run 2 hours.',
    expect: [
      nodes('sink', 2),
      duration(7200),
      throughput({ min: 104, max: 136 }),
      perRun('smaller lane share', (r) => sinkShares(r)[0] ?? NaN, { min: 0.42, max: 0.5 }),
    ],
    reference: scenario('Split lanes', 7200, [
      { type: 'source', id: 'in', output: 'main', rate: 120, load: { dest: ['ship-a', 'ship-b'] } },
      belt('main', [0, 0.8, 0], 10, ['lane-a', 'lane-b']),
      { type: 'track', id: 'lane-a', path: { start: [10, 0.8, 0], segments: [{ arc: [2, -90] }, { straight: 4.86 }] }, exits: ['ship-a'] },
      { type: 'track', id: 'lane-b', path: { start: [10, 0.8, 0], segments: [{ arc: [2, 90] }, { straight: 4.86 }] }, exits: ['ship-b'] },
      { type: 'sink', id: 'ship-a' },
      { type: 'sink', id: 'ship-b' },
    ]),
  },
  // A source limited to 50 loads, one every 10 s: all 50 are created in the first
  // 500 s and all reach the sink well within 30 min: 50 consumed.
  {
    id: 'fixed-batch',
    category: 'conveyors',
    prompt: 'Release a batch of exactly 50 totes, one every 10 seconds, onto a 15 m conveyor that ends at a sink. No more totes after those 50. Run 30 minutes.',
    expect: [duration(1800), perRun('loads created', (r) => r.created, { min: 50, max: 50 }), perRun('loads delivered', totalConsumed, { min: 50, max: 50 })],
    reference: scenario('Fixed batch', 1800, [
      { type: 'source', id: 'in', output: 'feed', interval: 10, limit: 50 },
      belt('feed', [0, 0.8, 0], 15, ['out']),
      { type: 'sink', id: 'out' },
    ]),
  },
  // A 60 m belt at 0.5 m/s takes 120 s end to end; at one carton per 20 s
  // (3 m apart) there is no queueing, so time in system ≈ 120 s.
  {
    id: 'belt-transit-time',
    category: 'conveyors',
    prompt: 'A 60 m belt conveyor running at 0.5 m/s carries cartons straight to shipping. One carton enters every 20 seconds. Run 1 hour.',
    expect: [conveyorLength({ min: 59, max: 61 }), duration(3600), throughput({ min: 170, max: 180 }), timeInSystem({ min: 115, max: 130 })],
    reference: scenario('Belt transit', 3600, [
      { type: 'source', id: 'in', output: 'belt', interval: 20 },
      belt('belt', [0, 0.8, 0], 60, ['ship'], { speed: 0.5, style: 'belt' }),
      { type: 'sink', id: 'ship' },
    ]),
  },
  // M/M/1 with λ = 60/h, μ = 3600/45 = 80/h: ρ = 0.75 and W = 1/(μ − λ) =
  // 1/20 h = 180 s in the queue and in service. A load also rides the conveyor,
  // and the prompt leaves its length and speed to the model ("enough
  // conveyor"): 300 m at 1 m/s adds 300 s. So the figure graded is time in
  // system less the empty-belt transit (emptyTransit: Σ track length / speed
  // from the source to the sink, 0.8 m/s where unset), which is W whatever the
  // conveyor. The reference's 30 m at 2 m/s is 15 s of it and it measures
  // ≈ 202 s. Over three 4 h runs the sample mean is noisy, so the band is
  // wide (the old 130–260 less the reference's 15 s). It catches a wrong mean
  // or rate, but not reliably the wrong distribution: 45 s deterministic is
  // M/D/1, Wq = ρ S / (2 (1 − ρ)) = 0.75 × 45 / 0.5 = 67.5 s, W = 112.5 s, yet
  // on the reference's layout it measures ≈ 126 s (≈ 141 s before taking the
  // transit off, inside the old band too). So the distributions the prompt
  // names are checked on the scenario itself.
  {
    id: 'mm1-time-in-system',
    category: 'stations',
    prompt:
      'Model an M/M/1 queue as a conveyor-fed station: Poisson arrivals at 60 per hour and exponential service with a mean of 45 s. Give the queue enough conveyor that no arrival is ever turned away. Run 4 hours.',
    expect: [
      nodes('station', 1),
      duration(14400),
      throughput({ min: 52, max: 68 }),
      stationUtil({ min: 0.66, max: 0.84 }),
      spec('Poisson arrivals at 60/h and exponential service with a mean of 45 s', (s) => {
        const src = ofType(s, 'source');
        if (src.length !== 1) return `${src.length} sources`;
        const a = src[0]!;
        if (!(a.rate === 60 || isExp(a.interval, 60))) return `arrivals ${JSON.stringify(a.rate ?? a.interval)}`;
        const p = ofType(s, 'station')[0]?.processTime;
        return isExp(p, 45) || `service ${JSON.stringify(p)}`;
      }),
      figure('mean time in system less empty-belt transit (s)', (m) => m.mean((r) => r.timeInSystem) - emptyTransit(m.spec), { min: 115, max: 245 }),
    ],
    reference: scenario('M/M/1', 14400, [
      { type: 'source', id: 'in', output: 'feed', rate: 60 },
      belt('feed', [0, 0.8, 0], 30, ['srv'], { speed: 2 }),
      station('srv', [30.6, 0.8, 0], { exp: 45 }, 'out'),
      { type: 'sink', id: 'out' },
    ]),
  },

  // ------------------------------------------------------------ crews
  // 2 × 30/h = 60/h of work at 45 s: 60 × 45 / 3600 = 0.75 person-hours per hour,
  // shared by 2 people, so each person is 0.375 busy. A person's busy share is
  // their station work only (walking is not counted: it equals the stations'
  // busy share), so it moves with the arrivals drawn: 120 per 2 h is Poisson,
  // sd 11 (9.1%) a seed and 5.3% for the mean of 3 seeds. The floor is
  // 0.375 × (1 − 3.8 × 0.053) ≈ 0.30, 3.8 sd below, so a correct scenario
  // misses it under 1 time in 10,000 (0.35 was 1.3 sd below: about 1 in 10). What the band
  // tested, 45 s of crew work a tote, is checked without that noise: the
  // crew's work in finished tasks (from reaching the station to finishing,
  // so walking is not counted) / totes processed at crew stations, 43–48 s
  // (exactly the work time whatever the arrivals or where people wait between
  // totes, such as a crew that walks home; 30 s or 60 s of work falls outside).
  // Throughput ≈ 60/h into the outbound sink the prompt names.
  {
    id: 'shared-crew',
    category: 'crews',
    prompt:
      'Two stations about 10 m apart are worked by a shared crew of 2 people who walk to whichever station has a tote waiting. Each station has its own 5 m infeed conveyor, and totes arrive at random at 30 per hour on each. Each tote takes 45 s of work. Finished totes from both stations go to one outbound point. Run 2 hours.',
    expect: [
      nodes('station', 2),
      nodes('crew', 1),
      duration(7200),
      spec('a crew of 2 people works both stations', (s) => {
        const crew = ofType(s, 'crew')[0];
        if ((crew?.size ?? 1) !== 2) return `crew size ${crew?.size ?? 1}`;
        return ofType(s, 'station').every((st) => st.crew === crew!.id) || 'a station has no crew';
      }),
      throughput({ min: 52, max: 68 }),
      busy('crew busy (per person)', /\/person\//, { min: 0.3, max: 0.9 }),
      perRun('mean crew work per tote (s)', (x) => {
        const work = Object.values(x.crewWork).reduce((a, b) => a + b, 0);
        const done = x.stations.filter((s) => s.crew !== null).reduce((a, s) => a + s.processed, 0);
        return done ? work / done : NaN;
      }, { min: 43, max: 48 }),
    ],
    reference: scenario('Shared crew', 7200, [
      { type: 'source', id: 'in-a', output: 'feed-a', rate: 30 },
      { type: 'source', id: 'in-b', output: 'feed-b', rate: 30 },
      belt('feed-a', [0, 0.8, 0], 5, ['st-a']),
      belt('feed-b', [0, 0.8, 10], 5, ['st-b']),
      station('st-a', [5.6, 0.8, 0], 45, 'out', { crew: 'crew' }),
      station('st-b', [5.6, 0.8, 10], 45, 'out', { crew: 'crew' }),
      { type: 'crew', id: 'crew', home: [7, 0, 5], size: 2 },
      { type: 'sink', id: 'out' },
    ]),
  },
  // 4 stations × 20/h = 80/h; work 80 × 50 / 3600 = 1.11 person-hours per hour for
  // 2 people: 0.56 busy on work alone, more with walking. Throughput ≈ 80/h.
  {
    id: 'crew-four-stations',
    category: 'crews',
    prompt:
      'Four stations in a row, 5 m apart, each with its own short infeed conveyor and random arrivals of 20 totes per hour. They are all worked by one crew of 2 people who walk between them. Each tote needs 50 s of work. Run 2 hours.',
    expect: [nodes('station', 4), nodes('crew', 1), duration(7200), throughput({ min: 68, max: 92 })],
    reference: scenario('Crew of two, four stations', 7200, [
      ...[0, 1, 2, 3].flatMap((i): NodeSpec[] => [
        { type: 'source', id: `in-${i}`, output: `feed-${i}`, rate: 20 },
        belt(`feed-${i}`, [0, 0.8, i * 5], 4, [`st-${i}`]),
        station(`st-${i}`, [4.6, 0.8, i * 5], 50, 'out', { crew: 'crew' }),
      ]),
      { type: 'crew', id: 'crew', home: [6, 0, 7.5], size: 2 },
      { type: 'sink', id: 'out' },
    ]),
  },
  // 40/h at 45 s mean is 0.5 of one person; a 15 min break per 2 h of work
  // leaves capacity far above demand: throughput ≈ 40/h. At about half busy,
  // 2 h of work takes about 4 h, so 8 h holds 1–2 breaks (0.125–0.25 an hour).
  {
    id: 'crew-breaks',
    category: 'crews',
    prompt:
      'One pick station worked by a crew of one person, who takes a 15-minute break after every 2 hours of work. Totes arrive at random at 40 per hour on a 20 m conveyor; each pick takes 45 s on average (exponential). Run an 8-hour shift.',
    expect: [
      nodes('crew', 1),
      duration(28800),
      spec('breaks of 15 min after 2 h', (s) => {
        const b = ofType(s, 'crew')[0]?.breaks;
        return (b?.after === 7200 && b?.length === 900) || `breaks ${JSON.stringify(b)}`;
      }),
      throughput({ min: 34, max: 46 }),
      counterRate('breaks per hour', /\.breaks$/, { min: 0.1, max: 0.3 }),
    ],
    reference: scenario('Crew with breaks', 28800, [
      { type: 'source', id: 'in', output: 'feed', rate: 40 },
      belt('feed', [0, 0.8, 0], 20, ['pick']),
      station('pick', [20.6, 0.8, 0], { exp: 45 }, 'out', { crew: 'picker' }),
      { type: 'crew', id: 'picker', home: [21, 0, 2], size: 1, breaks: { after: 7200, length: 900 } },
      { type: 'sink', id: 'out' },
    ]),
  },

  // ------------------------------------------------------------ fleets
  // 60/h for 3 AMRs. A round trip is 2 × 30 m / 1.5 m/s = 40 s of driving plus
  // 2 × 5 s handling = 50 s, so the fleet is busy 60 × 50 / 3600 / 3 ≈ 0.28
  // (less if empty returns don't count as busy). Throughput ≈ 60/h.
  {
    id: 'amr-shuttle-run',
    category: 'fleets',
    prompt:
      'Three AMRs carry totes from a pickup point to a drop-off 30 m away; they can pass each other. AMR speed is 1.5 m/s and loading and unloading take 5 s each. Totes arrive at random at 60 per hour at the pickup, and from the drop-off they leave the system. Run 2 hours.',
    expect: [
      nodes('fleet', 1),
      spec('3 vehicles', (s) => ofType(s, 'fleet')[0]?.vehicles === 3 || `${ofType(s, 'fleet')[0]?.vehicles} vehicles`),
      duration(7200),
      throughput({ min: 50, max: 70 }),
      busy('vehicle busy', /\/vehicle\//, { min: 0.12, max: 0.4 }),
    ],
    reference: scenario('AMR shuttle run', 7200, [
      { type: 'source', id: 'in', output: 'feed', rate: 60 },
      belt('feed', [-4, 0.5, 0], 3, ['pick-up']),
      {
        type: 'fleet',
        id: 'amr',
        kind: 'amr',
        vehicles: 3,
        speed: 1.5,
        handlingTime: 5,
        ...(({ pick, drop, ...g }) => ({ ...g, pickups: [{ id: 'pick-up', at: pick, capacity: 6 }], dropoffs: [{ id: 'drop', at: drop, output: 'out' }] }))(loop(30)),
      },
      { type: 'sink', id: 'out' },
    ]),
  },
  // One pallet every 120 s. A cycle is 40 m / 2 m/s loaded + 20 s back + 2 × 10 s
  // handling = 60 s, so the forklift is busy 60/120 = 0.5 (0.33 if the empty
  // return isn't counted busy). Throughput = 30/h.
  {
    id: 'single-forklift',
    category: 'fleets',
    prompt:
      'One forklift moves pallets from an inbound point to a storage drop point 40 m away. A pallet arrives exactly every 2 minutes. The forklift drives at 2 m/s and takes 10 s to pick up and 10 s to set down. Run 4 hours.',
    expect: [
      nodes('fleet', 1),
      spec('1 vehicle', (s) => ofType(s, 'fleet')[0]?.vehicles === 1 || `${ofType(s, 'fleet')[0]?.vehicles} vehicles`),
      duration(14400),
      throughput({ min: 28, max: 31 }),
      busy('forklift busy', /\/vehicle\//, { min: 0.3, max: 0.6 }),
    ],
    reference: scenario('Single forklift', 14400, [
      { type: 'source', id: 'in', output: 'inbound', interval: 120, load: { kind: 'pallet', length: 1.2, width: 0.8, height: 1 } },
      {
        type: 'fleet',
        id: 'fork',
        kind: 'forklift',
        vehicles: 1,
        speed: 2,
        handlingTime: 10,
        waypoints: { a: [0, 0, 0], b: [20, 0, 0], c: [40, 0, 0] },
        lanes: [['a', 'b'], ['b', 'c']],
        homes: ['a'],
        pickups: [{ id: 'inbound', at: 'a', capacity: 10 }],
        dropoffs: [{ id: 'store', at: 'c', output: 'out' }],
      },
      { type: 'sink', id: 'out' },
    ]),
  },
  // 120 loads/h over 50 m at 1 m/s with 5 s handling at each end: a cycle is
  // 50 + 50 + 10 = 110 s, so one vehicle does 3600/110 ≈ 32.7/h and 120/h needs
  // 120/32.7 = 3.7 vehicles. "At least 25 % spare" means utilisation ≤ 0.8,
  // so 3.7/0.8 = 4.6: at least 5 vehicles, and "no more than twice that" is
  // 2 × 5 = 10. Throughput ≈ 120/h.
  {
    id: 'fleet-sizing',
    category: 'fleets',
    prompt:
      'AGVs move totes 50 m from a pickup to a drop-off and come back empty. Totes arrive at random at 120 per hour. The AGVs drive at 1 m/s and take 5 s to load and 5 s to unload. Work out how many AGVs are needed to keep up with at least 25% spare capacity, build the scenario with that many (and no more than twice that), and run it for 2 hours.',
    expect: [
      nodes('fleet', 1),
      spec('5 to 10 vehicles', (s) => {
        const v = ofType(s, 'fleet')[0]?.vehicles ?? 0;
        return (v >= 5 && v <= 10) || `${v} vehicles`;
      }),
      duration(7200),
      throughput({ min: 100, max: 135 }),
    ],
    reference: scenario('AGV fleet sizing', 7200, [
      { type: 'source', id: 'in', output: 'feed', rate: 120 },
      belt('feed', [-6, 0.5, 0], 5, ['pick-up']),
      {
        type: 'fleet',
        id: 'agv',
        kind: 'agv',
        vehicles: 5,
        speed: 1,
        handlingTime: 5,
        ...(({ pick, drop, ...g }) => ({ ...g, pickups: [{ id: 'pick-up', at: pick, capacity: 8 }], dropoffs: [{ id: 'drop', at: drop, output: 'out' }] }))(loop(50)),
      },
      { type: 'sink', id: 'out' },
    ]),
  },

  // ------------------------------------------------------------ sorters
  // 600/h spread evenly over 3 destinations: each gets ≈ 200/h, a share of 1/3.
  // A 100 m loop at 2 m/s with 1.2 m pitch passes 6000 carriers an hour, far
  // above 600/h, so nothing should be rejected.
  {
    id: 'sorter-three-chutes',
    category: 'sorters',
    prompt:
      'A tilt-tray loop sorter about 100 m round, running at 2 m/s with trays every 1.2 m. Cartons arrive at random at 600 per hour on a 10 m infeed conveyor and are inducted onto the sorter. Each carton is for one of three destinations, equally likely; each destination is a chute ending in its own shipping lane. Run 1 hour.',
    expect: [
      nodes('sorter', 1),
      nodes('sink', { min: 3, max: 4 }),
      duration(3600),
      throughput({ min: 520, max: 680 }),
      counterRate('sorted /h', /\.sorted$/, { min: 520, max: 680 }),
      perRun('busiest destination share', (r) => {
        const v = Object.entries(r.consumedBySink).filter(([, n]) => n > 0).map(([, n]) => n);
        const t = v.reduce((a, b) => a + b, 0);
        return t ? Math.max(...v) / t : NaN;
      }, { min: 0.3, max: 0.38 }),
    ],
    reference: scenario('Sorter, three chutes', 3600, [
      { type: 'source', id: 'in', output: 'feed', rate: 600, load: { kind: 'case', length: 0.5, width: 0.4, height: 0.3, dest: ['d1', 'd2', 'd3'] } },
      belt('feed', [-9, 0.8, -2], 10, ['sorter-induct'], { speed: 1.5 }),
      ...sorter('sorter', [{ to: 'd1' }, { to: 'd2' }, { to: 'd3' }]),
      { type: 'sink', id: 'd1' },
      { type: 'sink', id: 'd2' },
      { type: 'sink', id: 'd3' },
    ]),
  },
  // Cartons for 4 destinations, 25 % each, but the sorter only has chutes for 3:
  // the fourth quarter goes to the reject chute. Rejected ≈ 0.25 × 400 = 100/h.
  {
    id: 'sorter-reject',
    category: 'sorters',
    prompt:
      'A loop sorter (about 100 m round, 2 m/s, 1.2 m pitch) with three destination chutes and one reject chute, each ending in its own sink. Cartons arrive at random at 400 per hour and are addressed equally to four destinations, but only three of them have a chute: cartons for the fourth must end up in the reject chute. Run 2 hours.',
    expect: [
      nodes('sorter', 1),
      duration(7200),
      throughput({ min: 350, max: 450 }),
      counterRate('rejected /h', /\.rejected$/, { min: 75, max: 125 }),
      counterRate('sorted /h', /\.sorted$/, { min: 260, max: 340 }),
    ],
    reference: scenario('Sorter with reject', 7200, [
      { type: 'source', id: 'in', output: 'feed', rate: 400, load: { kind: 'case', length: 0.5, width: 0.4, height: 0.3, dest: ['d1', 'd2', 'd3', 'reject'] } },
      belt('feed', [-9, 0.8, -2], 10, ['sorter-induct'], { speed: 1.5 }),
      ...sorter('sorter', [{ to: 'd1' }, { to: 'd2' }, { to: 'd3' }, { to: 'reject', reject: true }]),
      { type: 'sink', id: 'd1' },
      { type: 'sink', id: 'd2' },
      { type: 'sink', id: 'd3' },
      { type: 'sink', id: 'reject' },
    ]),
  },

  // ------------------------------------------------------------ storage
  // Single-line orders at 300/h into a system that can pick far more (three
  // stations at 6–10 s per tote ≈ 1350/h): completed orders ≈ 300/h, and lines
  // picked = orders.
  {
    id: 'gtp-single-line',
    category: 'storage',
    prompt:
      'A goods-to-person system: one shuttle storage aisle (8 levels, 24 bays, 2 lifts) about 85% full of totes holding 300 SKUs. A conveyor loop takes totes from the aisle past three pick stations and back into storage. Picking takes 6 to 10 s per tote (uniform). Orders arrive at 300 per hour, each for a single line. SKU popularity follows a Zipf distribution with exponent 0.8. Run 1 hour.',
    expect: [
      nodes('aisle', 1),
      nodes('station', 3),
      duration(3600),
      spec('orders at 300/h, one line each', (s) => {
        const d = s.demand?.[0];
        if (!d) return 'no demand';
        if (d.rate !== 300) return `rate ${JSON.stringify(d.rate)}`;
        return d.lines === undefined || d.lines === 1 || (typeof d.lines === 'object' && 'const' in d.lines && d.lines.const === 1) || `lines ${JSON.stringify(d.lines)}`;
      }),
      counterRate('orders completed /h', /^orders\.completed$/, { min: 260, max: 330 }),
    ],
    reference: scenario('Goods-to-person, single-line orders', 3600, GTP_NODES, {
      demand: [{ type: 'orders', rate: 300, lines: 1, skus: { count: 300, zipf: 0.8 }, release: { from: ['aisle'], to: ['pick1', 'pick2', 'pick3'], wip: 4 } }],
    }),
  },
  // Orders at 200/h with 1, 2 or 3 lines equally likely: 2 lines on average, so
  // 400 lines/h; completed orders ≈ 200/h. The prompt names the Zipf exponent:
  // at the default 1 the top SKU is ≈ 16% of lines (≈ 64/h) and its one or two
  // totes can't go round a longer loop that often, so the band holds only for
  // the stated 0.8.
  {
    id: 'gtp-multi-line',
    category: 'storage',
    prompt:
      'Same kind of goods-to-person system: one shuttle aisle (8 levels × 24 bays, 2 lifts, 85% full, 300 SKUs), a conveyor loop past three pick stations (6–10 s per tote) and back to storage. Orders arrive at 200 per hour; each order has 1, 2 or 3 lines, equally likely. SKU popularity follows a Zipf distribution with exponent 0.8. Run 2 hours.',
    expect: [
      nodes('aisle', 1),
      nodes('station', 3),
      duration(7200),
      counterRate('orders completed /h', /^orders\.completed$/, { min: 170, max: 225 }),
      counterRate('lines picked /h', /(^|\.)release\.lines$/, { min: 340, max: 450 }),
    ],
    reference: scenario('Goods-to-person, multi-line orders', 7200, GTP_NODES, {
      demand: [{ type: 'orders', rate: 200, lines: { choice: [[1, 1], [2, 1], [3, 1]] }, skus: { count: 300, zipf: 0.8 }, release: { from: ['aisle'], to: ['pick1', 'pick2', 'pick3'], wip: 4 } }],
    }),
  },

  // ------------------------------------------------------------ failures
  // Deterministic: 60/h in, 30 s per tote. The 10 min stop (20:00–30:00) backs
  // up 10 totes on the conveyor; at 120/h capacity against 60/h arriving the
  // backlog clears in 10 min, so the hour still delivers ≈ 59 and the station
  // does the same work: busy 59 × 30 / 3600 ≈ 0.49.
  {
    id: 'planned-station-stop',
    category: 'failures',
    prompt:
      'One tote exactly every 60 s goes down a 40 m conveyor to a station that takes exactly 30 s per tote. The station is stopped for maintenance from minute 20 to minute 30. Run 1 hour.',
    expect: [
      duration(3600),
      spec('the station is down from 1200 s for 600 s', (s) => {
        const st = ofType(s, 'station').map((n) => n.id);
        const f = (s.failures ?? []).find((x) => st.includes(x.target));
        return (f?.at === 1200 && f?.duration === 600) || `failures ${JSON.stringify(s.failures ?? [])}`;
      }),
      throughput({ min: 56, max: 61 }),
      stationUtil({ min: 0.45, max: 0.52 }),
    ],
    reference: scenario('Planned station stop', 3600, [
      { type: 'source', id: 'in', output: 'feed', interval: 60 },
      belt('feed', [0, 0.8, 0], 40, ['st']),
      station('st', [40.6, 0.8, 0], 30, 'out'),
      { type: 'sink', id: 'out' },
    ], { failures: [{ target: 'st', at: 1200, duration: 600 }] }),
  },
  // Random breakdowns: MTBF 30 min, MTTR 5 min, so a cycle is 35 min and there
  // are about 8 × 60 / 35 ≈ 14 failures in 8 h (≈ 1.7/h). Availability 30/35 =
  // 0.86 leaves capacity 90/h × 0.86 ≈ 77/h above the 60/h offered:
  // throughput ≈ 60/h.
  {
    id: 'random-breakdowns',
    category: 'failures',
    prompt:
      'A station that takes exactly 40 s per tote breaks down at random: time between failures is exponential with a mean of 30 minutes, and repairs take 5 minutes on average (exponential). Totes arrive at random at 60 per hour on a 30 m conveyor. Run 8 hours.',
    expect: [
      duration(28800),
      spec('random failures with MTBF 1800 s and MTTR 300 s', (s) => {
        const f = (s.failures ?? []).find((x) => x.mtbf !== undefined);
        const mean = (d: unknown) => (typeof d === 'number' ? d : d && typeof d === 'object' && 'exp' in d ? (d as { exp: number }).exp : NaN);
        return (mean(f?.mtbf) === 1800 && mean(f?.mttr) === 300) || `failures ${JSON.stringify(s.failures ?? [])}`;
      }),
      counterRate('failures /h', /^failures$/, { min: 1, max: 2.5 }),
      throughput({ min: 52, max: 68 }),
    ],
    reference: scenario('Random breakdowns', 28800, [
      { type: 'source', id: 'in', output: 'feed', rate: 60 },
      belt('feed', [0, 0.8, 0], 30, ['st']),
      station('st', [30.6, 0.8, 0], 40, 'out'),
      { type: 'sink', id: 'out' },
    ], { failures: [{ target: 'st', mtbf: { exp: 1800 }, mttr: { exp: 300 } }] }),
  },
  // Sorter chute 0 down for the middle hour of a 2 h run: its cartons go round
  // (maxLaps) and then to reject. A third of 300/h for 1 h ≈ 100 rejects over
  // 2 h, i.e. ≈ 50/h; the other two chutes are unaffected.
  {
    id: 'sorter-chute-failure',
    category: 'failures',
    prompt:
      'A loop sorter (about 100 m, 2 m/s, 1.2 m pitch) with three destination chutes and a reject chute, each ending in a sink. Cartons arrive at random at 300 per hour, addressed equally to the three destinations. The first destination chute is out of order from 30 to 90 minutes; cartons that cannot be sorted go to reject. Run 2 hours.',
    expect: [
      nodes('sorter', 1),
      duration(7200),
      spec('a sorter chute fails at 1800 s for 3600 s', (s) => {
        const f = (s.failures ?? []).find((x) => /\/chute\/\d+$/.test(x.target));
        return (f?.at === 1800 && f?.duration === 3600) || `failures ${JSON.stringify(s.failures ?? [])}`;
      }),
      throughput({ min: 255, max: 345 }),
      counterRate('rejected /h', /\.rejected$/, { min: 35, max: 65 }),
    ],
    reference: scenario('Sorter chute failure', 7200, [
      { type: 'source', id: 'in', output: 'feed', rate: 300, load: { kind: 'case', length: 0.5, width: 0.4, height: 0.3, dest: ['d1', 'd2', 'd3'] } },
      belt('feed', [-9, 0.8, -2], 10, ['sorter-induct'], { speed: 1.5 }),
      ...sorter('sorter', [{ to: 'd1' }, { to: 'd2' }, { to: 'd3' }, { to: 'reject', reject: true }]),
      { type: 'sink', id: 'd1' },
      { type: 'sink', id: 'd2' },
      { type: 'sink', id: 'd3' },
      { type: 'sink', id: 'reject' },
    ], { failures: [{ target: 'sorter/chute/0', at: 1800, duration: 3600 }] }),
  },
  // Two AMRs, one breaks down for 20 min at 30 min. Demand 40/h over 25 m: a
  // cycle is 2 × 25 / 1 + 2 × 5 = 60 s, so one AMR alone does 60/h > 40/h and
  // throughput stays ≈ 40/h.
  {
    id: 'amr-breakdown',
    category: 'failures',
    prompt:
      'Two AMRs carry totes 25 m from a pickup to a drop-off on a loop where they can pass. Speed 1 m/s, 5 s to load and 5 s to unload. Totes arrive at random at 40 per hour. AMR number 2 breaks down at 30 minutes and is repaired 20 minutes later. Run 2 hours.',
    expect: [
      nodes('fleet', 1),
      duration(7200),
      spec('one vehicle fails at 1800 s for 1200 s', (s) => {
        const f = (s.failures ?? []).find((x) => /\/vehicle\/\d+$/.test(x.target));
        return (f?.at === 1800 && f?.duration === 1200) || `failures ${JSON.stringify(s.failures ?? [])}`;
      }),
      throughput({ min: 33, max: 47 }),
    ],
    reference: scenario('AMR breakdown', 7200, [
      { type: 'source', id: 'in', output: 'feed', rate: 40 },
      belt('feed', [-4, 0.5, 0], 3, ['pick-up']),
      {
        type: 'fleet',
        id: 'amr',
        vehicles: 2,
        speed: 1,
        handlingTime: 5,
        ...(({ pick, drop, ...g }) => ({ ...g, pickups: [{ id: 'pick-up', at: pick, capacity: 6 }], dropoffs: [{ id: 'drop', at: drop, output: 'out' }] }))(loop(25)),
      },
      { type: 'sink', id: 'out' },
    ], { failures: [{ target: 'amr/vehicle/1', at: 1800, duration: 1200 }] }),
  },

  // ------------------------------------------------------------ demand profiles
  // A step: 60/h before noon, 180/h after, over a whole day. Mean 120/h. The
  // hours 02–10 should see ≈ 60/h and 14–22 ≈ 180/h; a straight line from 60 to
  // 180 would give ≈ 90–110 and 130–170 there instead. The station (15 s,
  // 240/h) keeps up throughout.
  {
    id: 'step-demand',
    category: 'demand',
    prompt:
      'Totes arrive at random at 60 per hour from midnight until noon, then at 180 per hour from noon until midnight. They go along a 20 m conveyor to a station that takes 15 s per tote. Run 24 hours.',
    expect: [
      duration(86400),
      hourly('arrivals /h, 02:00–10:00', [2, 3, 4, 5, 6, 7, 8, 9], 'created', { min: 50, max: 70 }),
      hourly('arrivals /h, 14:00–22:00', [14, 15, 16, 17, 18, 19, 20, 21], 'created', { min: 160, max: 195 }),
      throughput({ min: 108, max: 125 }),
    ],
    reference: scenario('Step demand', 86400, [
      { type: 'source', id: 'in', output: 'feed', rate: [[0, 60], [11.999, 60], [12, 180], [23.999, 180]] },
      belt('feed', [0, 0.8, 0], 20, ['st'], { speed: 1.5 }),
      station('st', [20.6, 0.8, 0], 15, 'out'),
      { type: 'sink', id: 'out' },
    ]),
  },
  // A daily peak: 0 at night, rising linearly from 0 at 06:00 to 400/h at 12:00
  // and back to 0 at 18:00. Total = ½ × 12 h × 400/h = 2400 a day, so 100/h on
  // average; the hour 11–12 averages ≈ 367/h and 00–05 sees none.
  {
    id: 'peak-demand',
    category: 'demand',
    prompt:
      'Parcels arrive at random onto a 20 m conveyor that goes straight to dispatch. There are no arrivals between 18:00 and 06:00; from 06:00 the arrival rate rises steadily to 400 per hour at noon, then falls steadily back to zero at 18:00. Run 24 hours.',
    expect: [
      duration(86400),
      hourly('arrivals /h, 00:00–05:00', [0, 1, 2, 3, 4], 'created', { max: 1 }),
      hourly('arrivals /h, 11:00–13:00', [11, 12], 'created', { min: 320, max: 410 }),
      perRun('parcels delivered in the day', (r) => r.hourly.reduce((a, h) => a + h.consumed, 0), { min: 2200, max: 2600 }),
    ],
    reference: scenario('Peak demand', 86400, [
      { type: 'source', id: 'in', output: 'feed', rate: [[0, 0], [6, 0], [12, 400], [18, 0], [23.99, 0]] },
      belt('feed', [0, 0.8, 0], 20, ['out'], { speed: 1.5 }),
      { type: 'sink', id: 'out' },
    ]),
  },
  // 50/h for the first 4 h, then 150/h for 4 h, into a station of 3600/30 =
  // 120/h. The first half keeps up (≈ 50/h delivered); in the second half the
  // station is the limit, so hours 5–7 deliver ≈ 120/h, not 150.
  {
    id: 'surge-over-capacity',
    category: 'demand',
    prompt:
      'Random arrivals at 50 totes per hour for the first 4 hours of the shift, then 150 per hour for the next 4 hours. A 25 m conveyor feeds one station that takes 30 s per tote on average (exponential). Run the 8-hour shift and show what happens in the second half.',
    expect: [
      duration(28800),
      hourly('delivered /h, hours 1–3', [1, 2, 3], 'consumed', { min: 40, max: 60 }),
      hourly('delivered /h, hours 5–7', [5, 6, 7], 'consumed', { min: 100, max: 135 }),
    ],
    reference: scenario('Surge over capacity', 28800, [
      { type: 'source', id: 'in', output: 'feed', rate: [[0, 50], [3.999, 50], [4, 150], [8, 150], [8.001, 50]] },
      belt('feed', [0, 0.8, 0], 25, ['st']),
      station('st', [25.6, 0.8, 0], { exp: 30 }, 'out'),
      { type: 'sink', id: 'out' },
    ]),
  },

  // ------------------------------------------------------------ docks and pallets
  // A truck every 30 min with 20 pallets, 45 s each: 2 trucks × 20 = 40
  // pallets/h, and the door is busy 20 × 45 / 1800 = 0.5 of the time.
  {
    id: 'inbound-dock',
    category: 'docks',
    prompt:
      'An inbound dock door: a truck arrives every 30 minutes with 20 pallets, unloaded one at a time at 45 s per pallet onto a 10 m conveyor that takes them away. Run 4 hours.',
    expect: [
      nodes('dock', 1),
      duration(14400),
      counterRate('trucks /h', /\.trucks$/, { min: 1.75, max: 2.25 }),
      throughput({ min: 36, max: 41 }),
    ],
    reference: scenario('Inbound dock', 14400, [
      { type: 'dock', id: 'door', position: [0, 0, 0], yaw: 180, mode: 'inbound', interval: 1800, capacity: 20, handlingTime: 45, output: 'belt', load: { kind: 'pallet', length: 1.2, width: 0.8, height: 1.2 } },
      belt('belt', [1, 0.3, 0], 10, ['out']),
      { type: 'sink', id: 'out' },
    ]),
  },
  // Cases every 15 s (240/h) into a palletizer that builds 4 × 3 = 12-case pallets:
  // 240 / 12 = 20 pallets/h leave for the sink.
  {
    id: 'palletizer',
    category: 'docks',
    prompt:
      'Cases arrive exactly every 15 seconds on a 12 m conveyor into a palletizer that builds pallets of 4 cases per layer, 3 layers high, at 4 s per case. Finished pallets go to a sink. Run 2 hours.',
    expect: [
      nodes('palletizer', 1),
      duration(7200),
      counterRate('pallets built /h', /\.pallets$/, { min: 19, max: 20.5 }),
      throughput({ min: 19, max: 20.5 }),
    ],
    reference: scenario('Palletizer', 7200, [
      { type: 'source', id: 'in', output: 'feed', interval: 15, load: { kind: 'case', length: 0.5, width: 0.4, height: 0.3 } },
      belt('feed', [0, 0.8, 0], 12, ['pal']),
      { type: 'palletizer', id: 'pal', position: [13, 0, 0], perLayer: 4, layers: 3, cycleTime: 4, output: 'out', pallet: { dest: 'out' } },
      { type: 'sink', id: 'out' },
    ]),
  },
];
