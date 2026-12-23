// How the openflow3d/equipment-extra nodes are built from scenario JSON, with
// no checks: the page scripts register these alone (the validator runs before
// a page is built). kinds.ts adds the checks.
import { DEG, vec3 } from '../core/math.js';
import { sample, type Dist } from '../core/dist.js';
import type { Simulation } from '../core/simulation.js';
import { loadInit } from '../scenario/assemble.js';
import type { NodeKind, NodeKindBuild } from '../scenario/kinds.js';
import type { LoadSpec } from '../scenario/spec.js';
import type { StackerSpec } from './spec.js';
import { StackerCrane } from './stacker.js';

/** What the core is told about a "stacker" besides its checks. */
export const stackerMeta = {
  type: 'stacker',
  targets: ['stacker'],
  parts: () => ['crane', 1],
  records: { counters: ['stored', 'retrieved'], stats: ['cycle.single', 'cycle.dual', 'wait'] },
} satisfies Omit<NodeKind, 'check' | 'build'>;

export function buildStacker(sim: Simulation, raw: Record<string, unknown>, b: NodeKindBuild): StackerCrane {
  const n = raw as unknown as StackerSpec;
  const iv = n.retrieveInterval;
  const crane = new StackerCrane(sim, {
    id: n.id,
    position: vec3(...n.position),
    yaw: (n.yaw ?? 0) * DEG,
    bays: n.bays,
    levels: n.levels,
    bayPitch: n.bayPitch,
    levelHeight: n.levelHeight,
    pdHeight: n.pdHeight,
    travelSpeed: n.travelSpeed,
    liftSpeed: n.liftSpeed,
    handlingTime: n.handlingTime,
    assignment: n.assignment,
    classShares: n.classShares,
    classDemand: n.classDemand,
    dual: n.dual,
    retrieveInterval: iv === undefined ? undefined : (rng) => sample(iv as Dist, rng),
    inputCapacity: n.inputCapacity,
    outputCapacity: n.outputCapacity,
  });
  b.later(() => {
    if (n.output) crane.output = b.node(n.output);
  });
  if (n.fill) {
    const count = Math.min(crane.slotCount, n.fill.count ?? Math.floor((n.fill.share ?? 0) * crane.slotCount));
    const base = loadInit(n.fill.load as LoadSpec | undefined);
    const [sa, sb] = n.classShares ?? [0.2, 0.3];
    crane.fill(count, (i) => (n.assignment === 'class' ? { ...base, data: { ...base.data, class: i < sa * count ? 'A' : i < (sa + sb) * count ? 'B' : 'C' } } : base));
  }
  return crane;
}
