// Policies that score each choice of a decision from a few numeric features:
// a weighted sum (a rule table) or a small neural network. Both are plain JSON
// parameters, so they can be named in scenario files and cross into workers, and
// both use only + × max, so the same weights give the same decisions in every
// JavaScript engine.
import type { CrewPolicy } from './equipment/crew.js';
import type { FleetPolicy } from './equipment/fleet.js';
import type { ReleasePolicy } from './demand.js';
import { assertKnownKeys } from './keys.js';
import { registerPolicy } from './policy.js';
import { type AssignView, type ChooseTaskView, type StationView, assignView, chooseTaskView, stationView } from './views.js';

/** The decisions learned policies make. */
export type LearnedPoint = 'assign' | 'chooseTask' | 'station';

/** Feature names per decision, in order. */
export const CHOICE_FEATURES: Readonly<Record<LearnedPoint, readonly string[]>> = {
  assign: ['distance', 'oldestWait', 'waiting', 'unclaimed'],
  chooseTask: ['priority', 'waited', 'distance'],
  station: ['assigned'],
};

/** The choices of a decision, each with its features. */
export interface Choices {
  answers: ({ pickup: string; vehicle: number } | number | string)[];
  features: number[][];
}

/** The choices a decision offers and their features (`CHOICE_FEATURES`). */
export function choiceFeatures(point: LearnedPoint, view: AssignView | ChooseTaskView | StationView): Choices {
  const answers: Choices['answers'] = [];
  const features: number[][] = [];
  if (point === 'assign') {
    const v = view as AssignView;
    for (const p of v.pickups)
      for (const veh of v.vehicles) {
        const d = veh.distance[p.id] ?? Infinity;
        if (!(d < Infinity)) continue;
        answers.push({ pickup: p.id, vehicle: veh.index });
        features.push([d, p.oldestWait, p.waiting, p.unclaimed]);
      }
  } else if (point === 'chooseTask') {
    for (const w of (view as ChooseTaskView).waiting) {
      answers.push(w.index);
      features.push([w.priority, w.waited, w.distance]);
    }
  } else {
    for (const s of (view as StationView).stations) {
      answers.push(s.id);
      features.push([s.assigned]);
    }
  }
  return { answers, features };
}

/** A small fully connected network: `w[out][in]`, `b[out]`; the last layer has one output, the choice's score. */
export interface MlpSpec {
  layers: { w: number[][]; b: number[]; act?: 'relu' | 'linear' }[];
}

/** The score of one choice. */
export function mlpScore(net: MlpSpec, x: readonly number[]): number {
  let h: number[] = [...x];
  for (const l of net.layers) {
    const out: number[] = new Array(l.b.length);
    for (let o = 0; o < l.b.length; o++) {
      let s = l.b[o]!;
      const row = l.w[o]!;
      for (let i = 0; i < h.length; i++) s += row[i]! * h[i]!;
      out[o] = l.act === 'relu' ? Math.max(0, s) : s;
    }
    h = out;
  }
  return h[0]!;
}

/** The largest network `fleet.mlp` / `crew.mlp` / `release.mlp` accept: layers, and weights plus biases. */
const MLP_MAX_LAYERS = 64;
const MLP_MAX_PARAMS = 1_000_000;

/** Check a network's shape for `inputs` features; throws on a mistake. */
export function checkMlp(net: MlpSpec, inputs: number): void {
  if (!net || typeof net !== 'object' || !Array.isArray(net.layers) || !net.layers.length) throw new Error('network needs at least one layer');
  assertKnownKeys(net, ['layers'], 'network', 'key');
  if (net.layers.length > MLP_MAX_LAYERS) throw new Error(`network has ${net.layers.length} layers; at most ${MLP_MAX_LAYERS} are allowed`);
  let n = inputs;
  let params = 0;
  net.layers.forEach((l, k) => {
    if (!l || typeof l !== 'object') throw new Error(`layer ${k}: must be { w, b, act? }`);
    // A misspelt key ("activation" for "act") would otherwise be ignored and its default used.
    assertKnownKeys(l, ['w', 'b', 'act'], `layer ${k}`, 'key');
    if (Array.isArray(l.b)) {
      params += l.b.length * (n + 1);
      // Checked before the rows are walked, so an oversized network fails at once.
      if (params > MLP_MAX_PARAMS) throw new Error(`network has more than ${MLP_MAX_PARAMS} weights (layer ${k}); it is scored at every decision, so keep it small`);
    }
    if (!Array.isArray(l.b) || !Array.isArray(l.w) || l.w.length !== l.b.length) throw new Error(`layer ${k}: w needs one row per output`);
    for (const row of l.w) if (!Array.isArray(row) || row.length !== n || !row.every(Number.isFinite)) throw new Error(`layer ${k}: each row of w needs ${n} finite numbers`);
    if (!l.b.every(Number.isFinite)) throw new Error(`layer ${k}: b must be finite numbers`);
    if (l.act !== undefined && l.act !== 'relu' && l.act !== 'linear') throw new Error(`layer ${k}: act must be "relu" or "linear"`);
    n = l.b.length;
  });
  if (n !== 1) throw new Error('the last layer must have one output (the score)');
}

type Scorer = (x: readonly number[]) => number;

/** The highest-scoring choice (the first on a tie), or null if there are none. A NaN score counts as -Infinity. */
function best(point: LearnedPoint, view: AssignView | ChooseTaskView | StationView, score: Scorer): Choices['answers'][number] | null {
  const c = choiceFeatures(point, view);
  let bi = -1;
  let bs = -Infinity;
  for (let i = 0; i < c.features.length; i++) {
    const raw = score(c.features[i]!);
    const s = Number.isNaN(raw) ? -Infinity : raw;
    if (bi < 0 || s > bs) {
      bi = i;
      bs = s;
    }
  }
  return bi < 0 ? null : c.answers[bi]!;
}

/** A policy that takes the choice with the highest score (fleet `assign`, crew `chooseTask` or release `station`). */
export function scoringPolicy(kind: 'fleet', score: Scorer): FleetPolicy;
export function scoringPolicy(kind: 'crew', score: Scorer): CrewPolicy;
export function scoringPolicy(kind: 'release', score: Scorer): ReleasePolicy;
export function scoringPolicy(kind: 'fleet' | 'crew' | 'release', score: Scorer): FleetPolicy | CrewPolicy | ReleasePolicy {
  if (kind === 'fleet') return { assign: (obs, ctx) => best('assign', assignView(obs, ctx.sim.time), score) as { pickup: string; vehicle: number } | null };
  if (kind === 'crew') return { chooseTask: (obs, ctx) => best('chooseTask', chooseTaskView(obs, ctx.sim.time), score) as number | null };
  return { station: (obs, ctx) => best('station', stationView(obs, ctx.sim.time), score) as string | null };
}

const POINT = { fleet: 'assign', crew: 'chooseTask', release: 'station' } as const;

/** A weighted sum of the features (higher wins). */
export function linearPolicy(kind: 'fleet' | 'crew' | 'release', weights: readonly number[], scale?: readonly number[]): FleetPolicy | CrewPolicy | ReleasePolicy {
  const n = CHOICE_FEATURES[POINT[kind]].length;
  if (!Array.isArray(weights) || weights.length !== n || !weights.every(Number.isFinite)) throw new Error(`${kind}.linear: weights needs ${n} numbers (${CHOICE_FEATURES[POINT[kind]].join(', ')})`);
  if (scale != null && (!Array.isArray(scale) || scale.length !== n || !scale.every(Number.isFinite))) throw new Error(`${kind}.linear: scale needs ${n} finite numbers`);
  return scoringPolicy(kind as 'fleet', (x) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += weights[i]! * x[i]! * (scale ? scale[i]! : 1);
    return s;
  });
}

/** A small neural network's score (higher wins). */
export function mlpPolicy(kind: 'fleet' | 'crew' | 'release', net: MlpSpec, scale?: readonly number[]): FleetPolicy | CrewPolicy | ReleasePolicy {
  const n = CHOICE_FEATURES[POINT[kind]].length;
  checkMlp(net, n);
  if (scale != null && (!Array.isArray(scale) || scale.length !== n || !scale.every(Number.isFinite))) throw new Error(`${kind}.mlp: scale needs ${n} finite numbers`);
  return scoringPolicy(kind as 'fleet', (x) => mlpScore(net, scale ? x.map((v, i) => v * scale[i]!) : x));
}

const DEFAULT_WEIGHTS = { fleet: [-1, 0, 0, 0], crew: [1000, 1, 0], release: [-1] };
for (const kind of ['fleet', 'crew', 'release'] as const) {
  const names = CHOICE_FEATURES[POINT[kind]].join(', ');
  registerPolicy(
    `${kind}.linear`,
    kind,
    (p) => (assertKnownKeys(p, ['weights', 'scale'], `${kind}.linear`, 'param'), linearPolicy(kind, (p.weights as number[] | undefined) ?? DEFAULT_WEIGHTS[kind], p.scale as number[] | undefined)),
    `Highest weighted sum of ${names} ({ weights, scale? }).`,
  );
  registerPolicy(
    `${kind}.mlp`,
    kind,
    (p) => {
      assertKnownKeys(p, ['net', 'scale'], `${kind}.mlp`, 'param');
      if (!p.net) throw new Error(`${kind}.mlp needs params.net ({ layers: [{ w, b, act }] })`);
      return mlpPolicy(kind, p.net as MlpSpec, p.scale as number[] | undefined);
    },
    `Highest score of a small neural network over ${names} ({ net, scale? }).`,
  );
}
