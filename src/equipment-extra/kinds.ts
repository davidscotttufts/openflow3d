// The scenario node types of openflow3d/equipment-extra: their checks (with
// JSON paths) and how each is built (build.ts). index.ts registers them with the core.
import type { NodeKind } from '../scenario/kinds.js';
import { buildCubeGrid, buildStacker, cubeGridMeta, stackerMeta } from './build.js';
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

const CUBE_KEYS = ['type', 'id', 'position', 'yaw', 'columns', 'rows', 'depth', 'cellSize', 'binHeight', 'robots', 'speed', 'handleTime', 'fill', 'zipf', 'placement', 'requestInterval', 'ports'];

/** The cube-grid storage node ("cubegrid"). */
export const cubeGridKind: NodeKind = {
  ...cubeGridMeta,
  check(n, p, c) {
    const k = checker(n, p, c, CUBE_KEYS);
    k.placed();
    for (const f of ['columns', 'rows']) k.num(f, { int: true, min: 1, max: 200 });
    k.num('depth', { int: true, min: 1, max: 100 });
    k.num('robots', { int: true, min: 1, max: 1000 });
    for (const f of ['cellSize', 'binHeight', 'speed']) k.num(f, { above: true });
    k.num('handleTime');
    k.num('zipf');
    if (n.fill !== undefined && !(typeof n.fill === 'number' && n.fill >= 0 && n.fill < 1)) k.err(`${p}.fill`, 'must be a share from 0 to below 1 (robots need room to dig)');
    k.oneOf('placement', ['port', 'random']);
    k.dist('requestInterval');
    if (n.ports !== undefined) {
      if (!Array.isArray(n.ports) || !n.ports.length) return k.err(`${p}.ports`, 'must be a non-empty list of { at, pickTime?, output?, capacity? }');
      const cols = typeof n.columns === 'number' ? n.columns : 10;
      const rows = typeof n.rows === 'number' ? n.rows : 8;
      n.ports.forEach((port: unknown, j: number) => {
        const at = `${p}.ports[${j}]`;
        if (!port || typeof port !== 'object' || Array.isArray(port)) return k.err(at, 'must be { at, pickTime?, output?, capacity? }');
        const o = port as Record<string, unknown>;
        for (const key of Object.keys(o)) if (!['at', 'pickTime', 'output', 'capacity'].includes(key)) k.err(`${at}.${key}`, 'unknown field (expected at, pickTime, output, capacity)');
        const v = o.at;
        const ok = Array.isArray(v) && v.length === 2 && v.every((x) => Number.isInteger(x));
        const [x, z] = ok ? (v as [number, number]) : [0, 0];
        if (!ok) k.err(`${at}.at`, 'must be a cell [column, row]');
        else if (!((x === -1 || x === cols) && z >= 0 && z < rows) && !((z === -1 || z === rows) && x >= 0 && x < cols)) k.err(`${at}.at`, `must be a cell just outside the grid, beside it: column -1 or ${cols} with a row from 0 to ${rows - 1}, or row -1 or ${rows} with a column from 0 to ${cols - 1}`);
        k.dist('pickTime', o, at);
        k.out('output', o, at);
        k.numIn(o, 'capacity', at, { int: true, min: 1, max: 100 });
      });
    }
  },
  build: buildCubeGrid,
};
