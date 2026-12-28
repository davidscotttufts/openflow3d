// Edits to a scenario's layout, as data, and how each one changes the scenario.
// `applyEdit` never changes its input: it returns a new scenario that shares
// every node the edit did not touch. No DOM and no three.js.
import type { AisleSpec, LiftSpec, LoadSpec, NodeSpec, PathSpec, Point, ScenarioSpec, Segment } from '../scenario/spec.js';
import { nodeKind } from '../scenario/kinds.js';
import { type XZ, anchorOf, arcThrough, dir, mapNode, normDeg, pathStateAfter, rotateXZ, tidy } from './geometry.js';
import { liftEnds, usedIds } from './palette.js';

/**
 * One change to a scenario. Every edit names nodes by id.
 * - `add`: a new node (its id must be free), at `index` in the node list or at the end.
 * - `remove`: a node; references to it go too (a track's exit, a station's
 *   output, failures and KPIs on it), and so do the sources that feed it (with their failures and KPIs).
 * - `set`: one field of a node; `value: undefined` removes it. Setting `id` renames the node everywhere it is named.
 * - `move`: by [dx, dz] metres. `rotate`: by degrees (from +x toward +z) about `about`, else the node's own point.
 * - `moveEnd`: the start or end of a track to a point (the rest of the track stays where it is).
 * - `extend`: a track by one more segment.
 * - `connect` / `disconnect`: `from` leads into `to` (a track's exits; a station's or machine's output; a source's output).
 * - `scenario`: a top-level field (name, description, seed, duration, …); not `nodes` or `version`.
 */
export type Edit =
  | { op: 'add'; node: NodeSpec; index?: number }
  | { op: 'remove'; id: string }
  | { op: 'set'; id: string; key: string; value: unknown }
  | { op: 'move'; id: string; by: XZ }
  | { op: 'rotate'; id: string; degrees: number; about?: XZ }
  | { op: 'moveEnd'; id: string; end: 'start' | 'end'; to: XZ }
  | { op: 'extend'; id: string; segment: Segment }
  | { op: 'connect'; from: string; to: string }
  | { op: 'disconnect'; from: string; to: string }
  | { op: 'scenario'; key: string; value: unknown };

const EDIT_OPS = ['add', 'remove', 'set', 'move', 'rotate', 'moveEnd', 'extend', 'connect', 'disconnect', 'scenario'];

/** Node types whose single `output` a `connect` sets. */
const OUTPUT_TYPES = new Set(['source', 'station', 'aisle', 'palletizer', 'depalletizer', 'dock']);

const finiteXZ = (v: unknown): v is XZ => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
const show = (v: unknown) => (typeof v === 'string' ? JSON.stringify(v) : v === undefined ? 'nothing' : (JSON.stringify(v) ?? String(v)));

function indexOf(spec: ScenarioSpec, id: unknown, op: string): number {
  if (typeof id !== 'string' || !id) throw new TypeError(`${op}: id must be a node id (text), got ${show(id)}`);
  const i = spec.nodes.findIndex((n) => n?.id === id);
  if (i < 0) throw new Error(`${op}: no node "${id}" in the scenario`);
  return i;
}

function replaceNode(spec: ScenarioSpec, i: number, node: NodeSpec): ScenarioSpec {
  const nodes = spec.nodes.slice();
  nodes[i] = node;
  return { ...spec, nodes };
}

/**
 * Every place a scenario names other nodes, rewritten by `f`: it returns the
 * new id, or null to drop the reference. A required single reference that is
 * dropped (a source's output) drops its node, which `dropped` collects.
 */
function mapRefs(spec: ScenarioSpec, f: (id: string) => string | null, dropped: Set<string>): ScenarioSpec {
  let changed = false;
  const one = <T extends object>(o: T, key: keyof T & string): T => {
    const v = (o as Record<string, unknown>)[key];
    if (typeof v !== 'string') return o;
    const r = f(v);
    if (r === v) return o;
    changed = true;
    const out = { ...o } as Record<string, unknown>;
    if (r === null) delete out[key];
    else out[key] = r;
    return out as T;
  };
  /** A list of ids, or of ids and lists of them (a route's stops): what goes is left out. Undefined: no change; null: nothing left. */
  const many = (list: unknown): string[] | null | undefined => {
    if (!Array.isArray(list)) return undefined;
    const out = list.flatMap((x) => {
      const r = typeof x === 'string' ? f(x) : many(x);
      return r === null ? [] : [r ?? x];
    });
    if (out.length === list.length && out.every((x, i) => x === list[i])) return undefined;
    changed = true;
    return out.length ? out : null;
  };
  const withKey = <T extends object>(o: T, key: string, v: unknown): T => {
    const out = { ...o } as Record<string, unknown>;
    if (v === undefined) delete out[key];
    else out[key] = v;
    return out as T;
  };
  const load = (l: LoadSpec | undefined): LoadSpec | undefined => {
    if (!l) return l;
    let out = one(l, 'dest');
    for (const key of ['dest', 'route'] as const) {
      const r = many(l[key]);
      if (r !== undefined) out = withKey(out, key, r ?? undefined);
    }
    return out;
  };
  const nodes = spec.nodes.flatMap((n0): NodeSpec[] => {
    let n = n0;
    switch (n.type) {
      case 'track': {
        const e = many(n.exits);
        if (e !== undefined) n = withKey(n, 'exits', e ?? undefined);
        break;
      }
      case 'source': {
        const r = typeof n.output === 'string' ? f(n.output) : n.output;
        if (r === null) {
          dropped.add(n.id);
          changed = true;
          return [];
        }
        n = one(n, 'output');
        const l = load(n.load);
        if (l !== n.load) n = { ...n, ...(l && { load: l }) };
        break;
      }
      case 'station':
        n = one(one(n, 'output'), 'crew');
        break;
      case 'aisle': {
        n = one(n, 'output');
        const l = load(n.fill?.load);
        if (n.fill && l !== n.fill.load) n = { ...n, fill: withKey(n.fill, 'load', l) };
        // a front lane whose output goes loses it
        const front = (n as AisleSpec).front, lanes = front?.map((x) => one(x, 'output'));
        if (lanes?.some((x, i) => x !== front![i])) n = { ...(n as AisleSpec), front: lanes };
        break;
      }
      case 'workstation':
        n = one(one(n, 'sourceOutput'), 'orderOutput');
        break;
      case 'palletizer': {
        n = one(n, 'output');
        const l = load(n.pallet);
        if (l !== n.pallet) n = withKey(n, 'pallet', l);
        break;
      }
      case 'depalletizer': {
        n = one(one(n, 'output'), 'palletOutput');
        const l = load(n.case);
        if (l !== n.case) n = withKey(n, 'case', l);
        break;
      }
      case 'dock': {
        n = one(n, 'output');
        const l = load(n.load);
        if (l !== n.load) n = withKey(n, 'load', l);
        break;
      }
      case 'sorter': {
        // A chute must lead somewhere: a renamed target follows; a removed one leaves the chute for the validator to point at.
        const orig = n.chutes ?? [];
        const chutes = orig.map((c) => {
          const r = typeof c.to === 'string' ? f(c.to) : c.to;
          return r === null || r === c.to ? c : ((changed = true), { ...c, to: r });
        });
        if (chutes.some((c, i) => c !== orig[i])) n = { ...n, chutes };
        break;
      }
      case 'fleet': {
        const orig = n.dropoffs ?? [];
        const dropoffs = orig.map((d) => {
          const r = typeof d.output === 'string' ? f(d.output) : d.output;
          return r === null || r === d.output ? d : ((changed = true), { ...d, output: r });
        });
        if (dropoffs.some((d, i) => d !== orig[i])) n = { ...n, dropoffs };
        break;
      }
      default: {
        // A lift (not in the NodeSpec union, which stays as released): a level whose output goes loses it.
        const lf = n as unknown as LiftSpec;
        if (lf.type === 'lift' && Array.isArray(lf.levels)) {
          const levels = lf.levels.map((l) => one(l, 'output'));
          if (levels.some((l, i) => l !== lf.levels[i])) n = { ...lf, levels } as unknown as NodeSpec;
          break;
        }
        // A node type registered from outside the core (openflow3d/equipment-extra) rewrites its own references.
        const kind = nodeKind((n as { type?: unknown }).type);
        if (kind?.refs) {
          const r = kind.refs(n as unknown as Record<string, unknown>, f);
          if (r !== (n as unknown)) {
            changed = true;
            n = r as unknown as NodeSpec;
          }
        }
      }
    }
    return [n];
  });
  let out: ScenarioSpec = { ...spec, nodes };
  if (spec.demand) {
    const demand = spec.demand.map((d) => {
      if (!d?.release) return d;
      const from = many(d.release.from);
      const to = many(d.release.to);
      if (from === undefined && to === undefined) return d;
      return { ...d, release: { ...d.release, ...(from !== undefined && { from: from ?? [] }), ...(to !== undefined && { to: to ?? [] }) } };
    });
    out = { ...out, demand };
  }
  if (spec.liftGroups) {
    // A group shares traffic between two in ends or more: with fewer left, it goes.
    const groups = spec.liftGroups.flatMap((g) => {
      const members = many(g?.members);
      return members === undefined ? [g] : members?.[1] ? [{ ...g, members }] : [];
    });
    out = withKey(out, 'liftGroups', groups.length ? groups : undefined);
  }
  // "<node>" or "<node>/part/<i>" in failures and utilisation KPIs; "<node>.<counter>" in count, rate and mean KPIs.
  // A node id may hold a "." itself ("line.1.received"): the counter's node is the longest head that is a node or that `f` changes.
  let ids: Set<string> | undefined;
  const split = (t: string, sep: string): number => {
    if (sep !== '.') return t.indexOf(sep);
    ids ??= usedIds(spec);
    for (let k = t.lastIndexOf('.'); k > 0; k = t.lastIndexOf('.', k - 1)) {
      const head = t.slice(0, k);
      if (ids.has(head) || f(head) !== head) return k;
    }
    return t.indexOf('.');
  };
  const target = (t: unknown, sep: string): string | null | undefined => {
    if (typeof t !== 'string') return undefined;
    const k = split(t, sep);
    const head = k < 0 ? t : t.slice(0, k);
    const r = f(head);
    if (r === head) return undefined;
    changed = true;
    return r === null ? null : r + (k < 0 ? '' : t.slice(k));
  };
  if (spec.equipment) {
    // The record of which equipment record a node's values came from follows the node, and goes with it.
    const equipment = spec.equipment.flatMap((e) => {
      if (typeof e?.node !== 'string') return [e];
      const r = f(e.node);
      if (r === e.node) return [e];
      changed = true;
      return r === null ? [] : [{ ...e, node: r }];
    });
    out = { ...out, equipment };
  }
  if (spec.failures) {
    out = {
      ...out,
      failures: spec.failures.flatMap((x) => {
        const r = target(x?.target, '/');
        return r === undefined ? [x] : r === null ? [] : [{ ...x, target: r }];
      }),
    };
  }
  if (spec.kpis) {
    out = {
      ...out,
      kpis: spec.kpis.flatMap((k) => {
        if (!k) return [k];
        if (k.utilisation !== undefined) {
          const r = target(k.utilisation, '/');
          return r === undefined ? [k] : r === null ? [] : [{ ...k, utilisation: r }];
        }
        const key = (['count', 'rate', 'mean'] as const).find((x) => typeof k[x] === 'string');
        if (!key) return [k];
        // A node's counter ("sorter.sorted") follows the node; others ("orders.completed") stay.
        const r = target(k[key], '.');
        return r === undefined ? [k] : r === null ? [] : [{ ...k, [key]: r }];
      }),
    };
  }
  return changed ? out : spec;
}

function remove(spec: ScenarioSpec, id: string): ScenarioSpec {
  const i = indexOf(spec, id, 'remove');
  const node = spec.nodes[i]!;
  // The node's own id and the ids it adds: a sorter's inducts, a fleet's pickups and drop-offs, a workstation's ports.
  const gone = new Set([id]);
  if (node.type === 'sorter') for (const x of node.inducts ?? []) gone.add(x.id);
  if (node.type === 'fleet') for (const x of [...(node.pickups ?? []), ...(node.dropoffs ?? [])]) gone.add(x.id);
  if (node.type === 'workstation') gone.add(`${id}.source`).add(`${id}.order`);
  for (const sid of liftEnds(node)) gone.add(sid);
  for (const [sid] of nodeKind((node as { type?: unknown }).type)?.ids?.(node as unknown as Record<string, unknown>) ?? []) gone.add(sid);
  let out: ScenarioSpec = { ...spec, nodes: spec.nodes.filter((_, j) => j !== i) };
  // A removed node takes the sources feeding it, and those take nothing more (a source is never a target).
  const dropped = new Set<string>();
  out = mapRefs(out, (r) => (gone.has(r) ? null : r), dropped);
  // Failures and KPIs on the sources that went with it go too.
  if (dropped.size) out = mapRefs(out, (r) => (dropped.has(r) ? null : r), new Set());
  return out;
}

function rename(spec: ScenarioSpec, id: string, to: unknown): ScenarioSpec {
  const i = indexOf(spec, id, 'set id');
  if (typeof to !== 'string' || !to.trim()) throw new TypeError(`set id: a node's new id must be non-empty text, got ${show(to)}`);
  if (to.includes('/')) throw new Error(`set id: "${to}" has a "/", which ids may not have (it separates parts, as in "aisle/lift/0")`);
  if (to === id) return spec;
  const node = spec.nodes[i]!;
  if (usedIds(spec).has(to)) throw new Error(`set id: "${to}" is already used in the scenario`);
  const pairs = new Map([[id, to]]);
  if (node.type === 'workstation') pairs.set(`${id}.source`, `${to}.source`).set(`${id}.order`, `${to}.order`);
  for (const sid of liftEnds(node)) pairs.set(sid, `${to}${sid.slice(id.length)}`);
  const out = mapRefs(replaceNode(spec, i, { ...node, id: to }), (r) => pairs.get(r) ?? r, new Set());
  return out;
}

function moveEnd(spec: ScenarioSpec, id: string, end: 'start' | 'end', to: XZ): ScenarioSpec {
  const i = indexOf(spec, id, 'moveEnd');
  const n = spec.nodes[i]!;
  if (n.type !== 'track') throw new Error(`moveEnd: "${id}" is a ${n.type}; only a track's ends can be moved`);
  if (end !== 'start' && end !== 'end') throw new RangeError(`moveEnd: end must be "start" or "end", got ${show(end)}`);
  if (!finiteXZ(to)) throw new TypeError(`moveEnd: to must be [x, z] in metres, got ${show(to)}`);
  const p = n.path;
  const segs = p.segments.slice();
  const pt = (y: number): Point => [tidy(to[0]), y, tidy(to[1])];
  if (end === 'start') return replaceNode(spec, i, { ...n, path: moveStart(p, to) });
  const last = segs[segs.length - 1]!;
  const before = pathStateAfter(p, segs.length - 1);
  const y = 'to' in last ? last.to[1] : before.at[1] + ('climb' in last ? last.climb[1] : 'arc' in last ? (last.arc[2] ?? 0) : 0);
  if ('to' in last) segs[segs.length - 1] = { to: pt(last.to[1]) };
  else if ('straight' in last) {
    // Still straight ahead: the run gets longer or shorter; else it turns into a run to the point.
    const [dx, dz] = dir(before.heading);
    const vx = to[0] - before.at[0];
    const vz = to[1] - before.at[2];
    const along = vx * dx + vz * dz;
    const across = Math.abs(-vx * dz + vz * dx);
    segs[segs.length - 1] = across < 1e-6 && along > 1e-6 ? { straight: tidy(along) } : { to: pt(y) };
  } else {
    const endAt = pathStateAfter(p, segs.length).at;
    if (Math.hypot(endAt[0] - to[0], endAt[2] - to[1]) > 1e-6) segs.push({ to: pt(y) });
  }
  return replaceNode(spec, i, { ...n, path: { ...p, segments: segs } });
}

/**
 * A path whose first point moves to `to` while everything after its first
 * segment stays where it is. The first segment is rebuilt to end where it
 * ended; when the next segment is relative (a straight, arc or climb), it
 * must also end facing the same way, so it becomes the arc (or straight) that
 * does, and the start heading follows.
 */
function moveStart(p: PathSpec, to: XZ): PathSpec {
  const segs = p.segments.slice();
  const first = segs[0];
  const start: Point = [tidy(to[0]), p.start[1], tidy(to[1])];
  const path: PathSpec = { ...p, start, segments: segs };
  if (!first) return path;
  const { at, heading } = pathStateAfter(p, 1);
  const rise = tidy(at[1] - p.start[1]);
  const P1: XZ = [at[0], at[2]];
  const toP1: Segment = { to: [tidy(at[0]), at[1], tidy(at[2])] };
  const next = segs[1];
  if (!next || 'to' in next) {
    // Nothing after depends on the heading here: a run (or the same arc) to the old point will do.
    if ('to' in first) {
      delete path.heading;
      return path;
    }
    const a = 'arc' in first ? arcThrough(to, p.heading ?? 0, P1) : null;
    segs[0] = a ? { arc: [tidy(a[0]), tidy(a[1]), ...(rise ? [rise] : [])] as [number, number] } : toP1;
    if (!a) delete path.heading;
    return path;
  }
  // Leave `to` heading `heading`, backwards: the arc from P1 to the new start, walked the other way.
  const back = arcThrough(P1, heading + 180, to);
  const [hx, hz] = dir(heading);
  const along = (P1[0] - to[0]) * hx + (P1[1] - to[1]) * hz;
  if (back) {
    segs[0] = { arc: [tidy(back[0]), tidy(-back[1]), ...(rise ? [rise] : [])] as [number, number] };
    path.heading = normDeg(heading + back[1]);
  } else if (along > 1e-9) {
    segs[0] = rise ? { climb: [tidy(along), rise] } : { straight: tidy(along) };
    path.heading = normDeg(heading);
  } else {
    // On the line ahead of the old point (or on it): no arc leads there facing the same way.
    // A straight (or climb) next becomes a run to where it ended, which is the same line;
    // an arc next can't be kept and starts from the new way in.
    segs[0] = toP1;
    delete path.heading;
    if ('straight' in next || 'climb' in next) {
      const at2 = pathStateAfter(p, 2).at;
      segs[1] = { to: [tidy(at2[0]), at2[1], tidy(at2[2])] };
    }
  }
  if (path.heading === 0) delete path.heading;
  return path;
}

function connect(spec: ScenarioSpec, from: string, to: string, on: boolean): ScenarioSpec {
  const op = on ? 'connect' : 'disconnect';
  const i = indexOf(spec, from, op);
  if (typeof to !== 'string' || !to) throw new TypeError(`${op}: to must be a node id, got ${show(to)}`);
  if (on && !usedIds(spec).has(to)) throw new Error(`connect: no node "${to}" in the scenario`);
  if (on && to === from) throw new Error(`connect: "${from}" can't lead into itself`);
  const n = spec.nodes[i]!;
  if (n.type === 'track') {
    const exits = n.exits ?? [];
    if (on) return exits.includes(to) ? spec : replaceNode(spec, i, { ...n, exits: [...exits, to] });
    if (!exits.includes(to)) return spec;
    const left = exits.filter((x) => x !== to);
    const out = { ...n, exits: left };
    if (!left.length) delete (out as { exits?: string[] }).exits;
    return replaceNode(spec, i, out);
  }
  if (OUTPUT_TYPES.has(n.type)) {
    const cur = (n as { output?: string }).output;
    if (on) return cur === to ? spec : replaceNode(spec, i, { ...n, output: to } as NodeSpec);
    if (cur !== to) return spec;
    const out = { ...n } as { output?: string };
    delete out.output;
    return replaceNode(spec, i, out as NodeSpec);
  }
  throw new Error(`${op}: a ${n.type} ("${from}") has no single output to ${on ? 'set' : 'clear'}; change it in its properties`);
}

/**
 * The scenario after one edit. The input is not changed: nodes the edit does
 * not touch are shared. A bad edit (an unknown id, a taken id, a point that is
 * not [x, z]) throws an error that names it.
 */
export function applyEdit(spec: ScenarioSpec, edit: Edit): ScenarioSpec {
  if (!edit || typeof edit !== 'object' || !EDIT_OPS.includes((edit as { op?: string }).op as string))
    throw new TypeError(`applyEdit: an edit is { op: ${EDIT_OPS.map((o) => `"${o}"`).join(' | ')}, … }, got ${show(edit)}`);
  switch (edit.op) {
    case 'add': {
      const n = edit.node;
      if (!n || typeof n !== 'object' || typeof n.type !== 'string') throw new TypeError(`add: node must be a scenario node { type, id, … }, got ${show(n)}`);
      if (typeof n.id !== 'string' || !n.id) throw new TypeError(`add: the node needs an id (non-empty text), got ${show(n.id)}`);
      if (usedIds(spec).has(n.id)) throw new Error(`add: id "${n.id}" is already used in the scenario`);
      const nodes = spec.nodes.slice();
      const at = edit.index ?? nodes.length;
      if (!Number.isInteger(at) || at < 0 || at > nodes.length) throw new RangeError(`add: index must be a whole number from 0 to ${nodes.length}, got ${show(edit.index)}`);
      nodes.splice(at, 0, n);
      return { ...spec, nodes };
    }
    case 'remove':
      return remove(spec, edit.id);
    case 'set': {
      if (typeof edit.key !== 'string' || !edit.key) throw new TypeError(`set: key must be a field name, got ${show(edit.key)}`);
      if (edit.key === 'id') return rename(spec, edit.id, edit.value);
      const i = indexOf(spec, edit.id, 'set');
      if (edit.key === 'type') throw new Error(`set: a node's type can't change ("${edit.id}" is a ${spec.nodes[i]!.type}); remove it and add another`);
      if (edit.key === '__proto__') throw new Error('set: the key "__proto__" is not allowed');
      const out = { ...spec.nodes[i]! } as Record<string, unknown>;
      if (edit.value === undefined) delete out[edit.key];
      else out[edit.key] = edit.value;
      return replaceNode(spec, i, out as unknown as NodeSpec);
    }
    case 'move': {
      const i = indexOf(spec, edit.id, 'move');
      if (!finiteXZ(edit.by)) throw new TypeError(`move: by must be [dx, dz] in metres, got ${show(edit.by)}`);
      const [dx, dz] = edit.by;
      const n = spec.nodes[i]!;
      if (n.type === 'sink' && !n.position) {
        // A sink drawn at the track that feeds it gets a place of its own.
        const a = anchorOf(n, spec);
        if (!a) return spec;
        return replaceNode(spec, i, { ...n, position: [tidy(a[0] + dx), 0.8, tidy(a[1] + dz)] });
      }
      return replaceNode(spec, i, mapNode(n, (p) => [p[0] + dx, p[1] + dz]));
    }
    case 'rotate': {
      const i = indexOf(spec, edit.id, 'rotate');
      if (typeof edit.degrees !== 'number' || !Number.isFinite(edit.degrees)) throw new TypeError(`rotate: degrees must be a finite number, got ${show(edit.degrees)}`);
      if (edit.about !== undefined && !finiteXZ(edit.about)) throw new TypeError(`rotate: about must be [x, z] in metres, got ${show(edit.about)}`);
      const n = spec.nodes[i]!;
      const about = edit.about ?? anchorOf(n, spec);
      if (!about) return spec;
      return replaceNode(spec, i, mapNode(n, (p) => rotateXZ(p, edit.degrees, about), edit.degrees));
    }
    case 'moveEnd':
      return moveEnd(spec, edit.id, edit.end, edit.to);
    case 'extend': {
      const i = indexOf(spec, edit.id, 'extend');
      const n = spec.nodes[i]!;
      if (n.type !== 'track') throw new Error(`extend: "${edit.id}" is a ${n.type}; only a track can be extended`);
      if (!edit.segment || typeof edit.segment !== 'object') throw new TypeError(`extend: segment must be { straight } | { arc } | { climb } | { to }, got ${show(edit.segment)}`);
      return replaceNode(spec, i, { ...n, path: { ...n.path, segments: [...n.path.segments, edit.segment] } });
    }
    case 'connect':
      return connect(spec, edit.from, edit.to, true);
    case 'disconnect':
      return connect(spec, edit.from, edit.to, false);
    case 'scenario': {
      if (edit.key === 'nodes' || edit.key === 'version' || edit.key === '__proto__') throw new Error(`scenario: "${edit.key}" can't be set this way`);
      if (typeof edit.key !== 'string' || !edit.key) throw new TypeError(`scenario: key must be a field name, got ${show(edit.key)}`);
      const out = { ...spec } as Record<string, unknown>;
      if (edit.value === undefined) delete out[edit.key];
      else out[edit.key] = edit.value;
      return out as unknown as ScenarioSpec;
    }
  }
}

