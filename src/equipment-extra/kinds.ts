// The scenario node types of openflow3d/equipment-extra: their checks (with
// JSON paths) and how each is built (build.ts). index.ts registers them with the core.
import type { NodeKind } from '../scenario/kinds.js';
import { buildStacker, stackerMeta } from './build.js';
import { checker } from './check.js';

const STACKER_KEYS = ['type', 'id', 'position', 'yaw', 'bays', 'levels', 'bayPitch', 'levelHeight', 'pdHeight', 'travelSpeed', 'liftSpeed', 'handlingTime', 'assignment', 'classShares', 'classDemand', 'dual', 'retrieveInterval', 'output', 'inputCapacity', 'outputCapacity', 'fill'];

/** The stacker crane node ("stacker"). */
export const stackerKind: NodeKind = {
  ...stackerMeta,
  check(n, p, c) {
    const k = checker(n, p, c, STACKER_KEYS);
    k.placed();
    for (const f of ['bays', 'levels']) k.num(f, { int: true, min: 1, max: 1000 });
    for (const f of ['bayPitch', 'levelHeight', 'travelSpeed', 'liftSpeed']) k.num(f, { above: true });
    k.num('pdHeight');
    k.num('handlingTime');
    for (const f of ['inputCapacity', 'outputCapacity']) k.num(f, { int: true, min: 1 });
    k.oneOf('assignment', ['random', 'closest', 'class']);
    k.shares('classShares');
    k.shares('classDemand');
    k.bool('dual');
    k.dist('retrieveInterval');
    k.out('output');
    const f = n.fill as Record<string, unknown> | undefined;
    if (f !== undefined) {
      if (!f || typeof f !== 'object' || Array.isArray(f)) k.err(`${p}.fill`, 'must be { count?, share?, load? }');
      else {
        for (const key of Object.keys(f)) if (!['count', 'share', 'load'].includes(key)) k.err(`${p}.fill.${key}`, 'unknown field (expected count, share, load)');
        if ((f.count === undefined) === (f.share === undefined)) k.err(`${p}.fill`, 'give either count or share');
        k.numIn(f, 'count', `${p}.fill`, { int: true, min: 0 });
        k.numIn(f, 'share', `${p}.fill`, { min: 0, max: 1 });
        k.load(f.load, `${p}.fill.load`);
      }
    }
    if (typeof n.bays === 'number' && typeof n.levels === 'number' && typeof f?.count === 'number' && f.count > 2 * n.bays * n.levels)
      k.err(`${p}.fill.count`, `must be at most ${2 * n.bays * n.levels}, the locations of ${n.bays} bays × ${n.levels} levels × 2 sides`);
  },
  build: buildStacker,
};
