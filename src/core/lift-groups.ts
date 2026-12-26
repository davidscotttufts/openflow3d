// Lift groups (since 1.4; docs/equipment.md, "Lifts that share traffic"): several in ends that lead to the same places
// (a lift's level, an aisle's front lane) share the loads that would go through any of them, by a rule. The choice is
// made at a divert, before a load reaches any of them, so it is not an option of a lift: a group stands beside the
// nodes. Importing this module registers it with the scenario validator and builder (SCENARIO_LIFT_GROUPS); a
// simulation without a group never reaches this code, and runs as it did, bit for bit.
import type { Activity, Simulation } from './simulation.js';
import type { FlowNode, HistoryEntry, Load } from './load.js';
import { type DecisionContext, decisionContext } from './policy.js';
import { Track } from './track.js';
import { LIFT_GROUPS } from '../scenario/limits.js';

/** One member a lift group could give a load to now (`LiftGroupChoice.members`). */
export interface LiftGroupCandidate {
  /** Its name: "<lift>.L<k>.in" or "<aisle>.F<k>.in" in a scenario. */
  readonly id: string;
  /** Loads given to it and not yet off its lift: on the way, waiting or riding. */
  readonly assigned: number;
  /** Hops from the divert to it. */
  readonly hops: number;
}

/** What a lift group's rule is asked (`LiftGroupRule`). */
export interface LiftGroupChoice {
  /** The group's id. */
  readonly group: string;
  readonly load: Load;
  /** The members that can be chosen (up, reachable from here, leading on to the load's dest), in list order. */
  readonly members: readonly LiftGroupCandidate[];
  /** Every member of the group, in list order. */
  readonly all: readonly string[];
  /** The member the load would take without the group (the fewest hops): rule "nearest". */
  readonly today: string;
}

/** A lift group's rule: the id of one of `members`, or null (or undefined) for `today`'s. */
export type LiftGroupRule = (choice: LiftGroupChoice, ctx: DecisionContext) => string | null | undefined;

/** Options for `liftGroup`. */
export interface LiftGroupOptions {
  /** Names its counters: "<id>.assigned", "<id>.assigned.<member>", "<id>.reassigned", stat "<id>.wait". */
  id: string;
  /**
   * Two or more in ends that lead to the same places: a lift's inlet (`lift.inlet(k)`) or an aisle's front-lane port
   * (`aisle.front[k].port`), each in one group. `{ id, node }` names one in the counters (default: the node's id).
   */
  members: readonly (FlowNode | { id: string; node: FlowNode })[];
  /** "shortestQueue" (default), "nearest", "roundRobin", a registered rule's name (`registerLiftGroupRule`), or a rule. */
  rule?: string | LiftGroupRule;
}

/** A lift group's figures (`LiftGroup.report`, `run --limits`). */
export interface LiftGroupReport {
  group: string;
  rule: string;
  /** Loads given to the group. */
  assigned: number;
  /** Loads chosen again because their member went down before they entered it. */
  reassigned: number;
  /** Seconds from entering a member to being on its carriage. */
  wait: { count: number; mean: number };
  /** Each member: loads given to it, loads waiting at it now, and its lift's busy share (0–1). */
  members: { id: string; assigned: number; waiting: number; busy: number }[];
}

type Fn = (params: Record<string, unknown>) => LiftGroupRule;
const rules = new Map<string, { make: Fn; description: string }>();

/**
 * Register a lift-group rule by name (conventionally "liftGroup.<name>"), so a scenario's `rule` can name it: "nearest"
 * is short for "liftGroup.nearest". `make` is called once per group, so a rule may keep state (a turn) of its own.
 */
export function registerLiftGroupRule(name: string, make: (params: Record<string, unknown>) => LiftGroupRule, description = ''): void {
  rules.set(name, { make, description });
}

/** The registered lift-group rules, by name. */
export function liftGroupRules(): { name: string; description: string }[] {
  return [...rules].map(([name, r]) => ({ name, description: r.description })).sort((a, b) => (a.name < b.name ? -1 : 1));
}

const ruleName = (r: string) => (r.includes('.') ? r : `liftGroup.${r}`);

registerLiftGroupRule('liftGroup.nearest', () => (c) => c.today, 'The fewest hops: the way a load takes without the group.');
registerLiftGroupRule(
  'liftGroup.shortestQueue',
  () => (c) => {
    let b = c.members[0]!;
    for (const m of c.members) if (m.assigned < b.assigned || (m.assigned === b.assigned && m.hops < b.hops)) b = m;
    return b.id;
  },
  'The fewest loads given and not yet off the lift; ties: fewer hops, then list order (the default).',
);
registerLiftGroupRule(
  'liftGroup.roundRobin',
  () => {
    let last = -1;
    return (c) => {
      for (let k = 1; k <= c.all.length; k++) {
        const i = (last + k) % c.all.length;
        if (c.members.some((m) => m.id === c.all[i])) return c.all[(last = i)]!;
      }
      return null;
    };
  },
  'In turn, in list order, leaving out members that cannot be chosen.',
);

interface Member {
  name: string;
  node: FlowNode;
  /** The lift (a lift's inlet) or the aisle (a lane's port). */
  owner: FlowNode & { utilisation?(): number; liftUtilisation?(i: number): number; liftCount?: number; front?: readonly { port: FlowNode | null; lift?: number }[] };
  isLift: boolean;
  /** Ids of the owner and its in ends: a load bound for one of them is not the group's. */
  own: Set<string>;
  /** Lane F1 of an aisle: tracks feeding the aisle itself, which is F1's in end too; and the routes they were found for. */
  direct: Track[] | null;
  probe?: Map<FlowNode, number>;
  active: number;
}

interface Ticket {
  m: Member;
  entered: number;
  aboard: boolean;
  act?: Activity;
  prev: ((e: HistoryEntry) => void) | undefined;
}

/** A group of lifts that share traffic (`liftGroup`). */
export interface LiftGroup {
  readonly id: string;
  readonly rule: string;
  /** Member names, in list order. */
  readonly members: readonly string[];
  report(): LiftGroupReport;
}

const groupsBy = new WeakMap<Simulation, LiftGroup[]>();

/** The lift groups of a simulation, in the order they were made. */
export function liftGroupsOf(sim: Simulation): readonly LiftGroup[] {
  return groupsBy.get(sim) ?? [];
}

/** Members of every group of a simulation, by node, and the tickets of loads given to one. */
const state = new WeakMap<Simulation, { by: Map<FlowNode, [Group, Member]>; tickets: Map<Load, [Group, Ticket]>; skip: WeakMap<Load, Track>; ids: Map<number, Load>; listen: () => void }>();

type Group = LiftGroup & { pick(c: LiftGroupChoice): string | null | undefined; list: Member[] };

/**
 * Make a lift group: the loads whose way goes through one of `members` are given one by `rule`, once, at the first
 * divert from which two or more members can be reached and lead on to their dest, and go there; they are chosen again
 * only if their member goes down before they enter it. Loads bound for a member's own lift or aisle are left alone.
 */
export function liftGroup(sim: Simulation, opts: LiftGroupOptions): LiftGroup {
  const gid = opts?.id;
  if (typeof gid !== 'string' || !gid) throw new Error(`liftGroup: id must be a non-empty string, got ${JSON.stringify(gid)}`);
  const at = `liftGroup "${gid}"`;
  if (!Array.isArray(opts.members) || opts.members.length < 2) throw new Error(`${at}: members must list at least two in ends (a group of one shares nothing)`);
  let st = state.get(sim);
  if (!st) {
    state.set(sim, (st = { by: new Map(), tickets: new Map(), skip: new WeakMap(), ids: new Map(), listen: () => undefined }));
    install(sim, st);
  }
  const S = st;
  const list: Member[] = opts.members.map((x, i) => {
    const node = (x && 'node' in x ? x.node : x) as FlowNode;
    const name = x && 'node' in x ? x.id : node?.id;
    const n = node as FlowNode & { lift?: FlowNode; level?: number };
    const lift = n && typeof n.level === 'number' && n.lift ? n.lift : null;
    const aisle = lift ? undefined : (n?.outlets?.()[0] as Member['owner'] | undefined);
    const lanes = aisle?.front;
    if (!lift && !lanes?.some((L) => L.port === node)) throw new Error(`${at}: members[${i}] ${JSON.stringify(name)} is not a lift level's or an aisle front lane's in end`);
    if (S.by.has(node)) throw new Error(`${at}: members[${i}] "${name}" is already in lift group "${S.by.get(node)![0].id}"; a member belongs to one group`);
    const owner = (lift ?? aisle) as Member['owner'];
    const own = new Set([owner.id, ...(lift ? (lift as unknown as { inlets: FlowNode[] }).inlets : lanes!.map((L) => L.port)).filter((p): p is FlowNode => !!p).map((p) => p.id)]);
    return { name, node, owner, isLift: !!lift, own, direct: null, active: 0 };
  });
  const ref = opts.rule ?? 'shortestQueue';
  let rule: LiftGroupRule;
  if (typeof ref === 'function') rule = ref;
  else {
    const r = typeof ref === 'string' && rules.get(ruleName(ref));
    if (!r) throw new Error(`${at}: unknown rule ${JSON.stringify(ref)} (rules: nearest, shortestQueue, roundRobin${liftGroupRules().filter((x) => !/^liftGroup\.(nearest|shortestQueue|roundRobin)$/.test(x.name)).map((x) => `, ${x.name}`).join('')})`);
    rule = r.make({});
  }
  const ctx = decisionContext(sim, gid, 'liftGroup');
  const m = sim.metrics;
  const g: Group = {
    id: gid,
    rule: typeof ref === 'string' ? ref : 'custom',
    members: list.map((x) => x.name),
    list,
    pick: (c) => rule(c, ctx),
    report: () => {
      const s = m.stat(`${gid}.wait`);
      const w = new Map<Member, number>();
      for (const [gg, t] of S.tickets.values()) if (gg === g && t.entered >= 0 && !(t.aboard || t.act?.lifted !== undefined)) w.set(t.m, (w.get(t.m) ?? 0) + 1);
      return {
        group: gid,
        rule: g.rule,
        assigned: m.count(`${gid}.assigned`),
        reassigned: m.count(`${gid}.reassigned`),
        wait: { count: s.count, mean: s.count ? s.mean : 0 },
        members: list.map((x) => ({ id: x.name, assigned: m.count(`${gid}.assigned.${x.name}`), waiting: w.get(x) ?? 0, busy: busyOf(sim, x) })),
      };
    },
  };
  for (const x of list) {
    S.by.set(x.node, [g, x]);
    // An aisle's lift says when a load is aboard only in its activity record.
    if (!x.isLift) S.listen();
  }
  const all = groupsBy.get(sim) ?? [];
  all.push(g);
  groupsBy.set(sim, all);
  sim.invalidateRoutes();
  return g;
}

function busyOf(sim: Simulation, x: Member): number {
  const o = x.owner;
  if (x.isLift) return o.utilisation?.() ?? 0;
  const k = o.front?.find((L) => L.port === x.node)?.lift;
  const n = o.liftCount ?? 1;
  if (k !== undefined) return o.liftUtilisation?.(k) ?? 0;
  let t = 0;
  for (let i = 0; i < n; i++) t += o.liftUtilisation?.(i) ?? 0;
  return sim.time > 0 ? t / n : 0;
}

/** Route loads of every group of `sim` (the simulation's `groupRoute` hook), and follow them in and off their members. */
function install(sim: Simulation, S: NonNullable<ReturnType<typeof state.get>>): void {
  const m = sim.metrics;
  const D = (dest: string) => sim.distancesTo(dest);
  const isDown = (n: FlowNode) => !!n.down;
  /** Hops from x to member M's in end (Infinity: it can't be reached). */
  const reach = (x: FlowNode, M: Member): number => {
    let d = x === M.node ? 0 : (D(M.node.id).get(x) ?? Infinity);
    for (const p of feeders(M)) d = Math.min(d, (x === p ? 0 : (D(p.id).get(x) ?? Infinity)) + 1);
    return d;
  };
  /** Hops from x to `dest` through M (Infinity: none). */
  const via = (x: FlowNode, M: Member, dd: Map<FlowNode, number>): number => {
    let d = reach1(x, M.node) + (dd.get(M.node) ?? Infinity);
    for (const p of feeders(M)) d = Math.min(d, (x === p ? 0 : (D(p.id).get(x) ?? Infinity)) + 1 + (dd.get(M.owner) ?? Infinity));
    return d;
  };
  const reach1 = (x: FlowNode, n: FlowNode) => (x === n ? 0 : (D(n.id).get(x) ?? Infinity));
  /** Lane F1's in end is the aisle itself too: the tracks that feed it (looked for again when the routes change). */
  const feeders = (M: Member): Track[] => {
    if (M.isLift || M.owner.front?.[0]?.port !== M.node) return [];
    const probe = D(M.node.id);
    if (M.probe !== probe) {
      M.probe = probe;
      M.direct = [...sim.nodes].filter((t): t is Track => t instanceof Track && t.exits.includes(M.owner));
    }
    return M.direct!;
  };
  /** The exit of `track` the usual rule takes toward `dest` (fewest hops, ties: the earlier), ignoring room. */
  const todayExit = (exits: readonly FlowNode[], dd: Map<FlowNode, number>): FlowNode | null => {
    let best: FlowNode | null = null;
    let bd = Infinity;
    for (const e of exits) {
      const d = e.down ? undefined : dd.get(e);
      if (d !== undefined && d < bd) (best = e), (bd = d);
    }
    return best;
  };
  /** The member the load's way goes through by the usual rule, from `track` (null: none, or a router decides). */
  const walk = (track: Track, dest: string, dd: Map<FlowNode, number>): [Group, Member] | null => {
    let x: FlowNode | null = track;
    let from: FlowNode | null = null;
    const seen = new Set<FlowNode>();
    while (x && !seen.has(x)) {
      if (from) {
        const hit = S.by.get(x) ?? (from instanceof Track ? direct(x) : undefined);
        if (hit) return hit;
        if (x.id === dest) return null;
      }
      seen.add((from = x));
      if (x instanceof Track) x = x.router ? null : x.exits.length === 1 ? x.exits[0]! : todayExit(x.exits, dd);
      else x = sim.closestTo(x.outlets?.() ?? [], dest);
    }
    return null;
  };
  /** An aisle reached from a track: its lane F1's member, if F1 is in a group. */
  const direct = (x: FlowNode): [Group, Member] | undefined => {
    for (const [n, gm] of S.by) if (gm[1].owner === x && gm[1].owner.front?.[0]?.port === n) return gm;
  };
  /** The members of `g` that can be chosen from `track` for `load`, with their hops. */
  const candidates = (track: Track, g: Group, dest: string, dd: Map<FlowNode, number>) => {
    const out: { M: Member; hops: number }[] = [];
    for (const M of g.list) {
      if (isDown(M.node) || M.own.has(dest)) continue;
      let hops = Infinity;
      let ok = false;
      for (const e of track.exits) {
        if (e.down) continue;
        hops = Math.min(hops, reach(e, M) + 1);
        if (via(e, M, dd) < Infinity) ok = true;
      }
      if (ok && hops < Infinity) out.push({ M, hops });
    }
    return out;
  };
  const choose = (g: Group, load: Load, cands: { M: Member; hops: number }[], near: Member | null): Member => {
    const members = cands.map((c) => ({ id: c.M.name, assigned: c.M.active, hops: c.hops }));
    // (the usual way's member can be one that is down, reached by a track with one exit: then the nearest that is up)
    const today = cands.find((c) => c.M === near) ?? cands.reduce((a, c) => (c.hops < a.hops ? c : a));
    const id = g.pick({ group: g.id, load, members, all: g.members, today: today.M.name }) ?? today.M.name;
    const c = cands.find((x) => x.M.name === id);
    if (!c) throw new Error(`liftGroup "${g.id}": its rule chose ${JSON.stringify(id)} for load ${load.id}, which is not one of the members that can be chosen now (${members.map((x) => x.id).join(', ')})`);
    return c.M;
  };
  const give = (g: Group, M: Member, n: number) => {
    M.active += n;
    m.inc(`${g.id}.assigned.${M.name}`, n);
  };
  const finish = (load: Load, t: Ticket) => {
    t.m.active--;
    load.onLog = t.prev;
    S.tickets.delete(load);
    S.ids.delete(load.id);
  };
  /** A history entry of a load given to a member: entered, aboard, off. */
  const follow = (load: Load, g: Group, t: Ticket, e: HistoryEntry) => {
    const M = t.m;
    if (e.event === 'consumed') return finish(load, t);
    if (t.entered < 0) {
      const hit = e.event === 'enter' && (M.isLift ? (e.at === M.node.id ? M : undefined) : e.at === M.owner.id ? M : undefined);
      if (hit) t.entered = e.t;
      else if (e.event === 'enter') {
        // It entered another member of the group (a way the usual rule took round a full exit): it is that one's now.
        const other = g.list.find((x) => x !== M && (x.isLift ? e.at === x.node.id : e.at === x.owner.id));
        if (other) {
          give(g, M, -1);
          give(g, other, 1);
          t.m = other;
          t.entered = e.t;
        }
      }
      return;
    }
    if (M.isLift && !t.aboard && e.at === M.owner.id) {
      t.aboard = true;
      m.stat(`${g.id}.wait`).add(e.t - t.entered);
      return;
    }
    const off = M.isLift ? !M.own.has(e.at) : e.at === M.owner.id ? e.event === 'passed' || e.event === 'retrieved' : !M.own.has(e.at);
    if (off) {
      if (!M.isLift && t.act?.lifted !== undefined) m.stat(`${g.id}.wait`).add(t.act.lifted - t.entered);
      finish(load, t);
    }
  };
  S.listen = () => {
    S.listen = () => undefined;
    sim.on('activity', (a) => {
      const l = a.load === undefined ? undefined : S.ids.get(a.load);
      const gt = l && S.tickets.get(l);
      if (gt && !gt[1].m.isLift && gt[1].entered >= 0 && a.actor.startsWith(`${gt[1].m.owner.id}/lift/`)) gt[1].act = a;
    });
  };

  const toward = (track: Track, load: Load, t: Ticket, dest: string): FlowNode | undefined => {
    const dd = D(dest);
    const e = todayExit(track.exits, dd);
    // The usual way goes through the member anyway: route as always (so rule "nearest" is the usual run, bit for bit).
    if (e && via(e, t.m, dd) === dd.get(e)) return undefined;
    let best: FlowNode | undefined;
    let bd = Infinity;
    for (const x of track.exits) {
      const d = x.down ? Infinity : reach(x, t.m);
      if (d < bd) (best = x), (bd = d);
    }
    return best;
  };

  sim.groupRoute = (track, load) => {
    if (track.router) return undefined;
    const dest = load.dest!;
    const gt = S.tickets.get(load);
    if (gt) {
      const [g, t] = gt;
      if (t.entered >= 0) return undefined;
      if (isDown(t.m.node)) {
        const dd = D(dest);
        const cands = candidates(track, g, dest, dd);
        if (!cands.length) return undefined;
        const near = walk(track, dest, dd);
        const M = choose(g, load, cands, near && near[0] === g ? near[1] : null);
        give(g, t.m, -1);
        give(g, M, 1);
        t.m = M;
        m.inc(`${g.id}.reassigned`);
      }
      return toward(track, load, t, dest);
    }
    if (S.skip.get(load) === track) return undefined;
    const dd = D(dest);
    const near = walk(track, dest, dd);
    const cands = near && !near[1].own.has(dest) ? candidates(track, near[0], dest, dd) : [];
    if (cands.length < 2) {
      S.skip.set(load, track);
      return undefined;
    }
    const g = near![0];
    const M = choose(g, load, cands, near![1]);
    const t: Ticket = { m: M, entered: -1, aboard: false, prev: load.onLog };
    S.tickets.set(load, [g, t]);
    S.ids.set(load.id, load);
    give(g, M, 1);
    m.inc(`${g.id}.assigned`);
    const prev = t.prev;
    load.onLog = (e) => {
      prev?.(e);
      follow(load, g, t, e);
    };
    return toward(track, load, t, dest);
  };
}

// The scenario's `liftGroups`: checked by the validator and built by the builder when this module is loaded.
LIFT_GROUPS.shape = {
  type: 'array',
  description: 'Lifts that share traffic: in ends ("<lift>.L<k>.in", "<aisle>.F<k>.in") that lead to the same places, sharing the loads that would go through any of them by a rule (since 1.4).',
  items: {
    type: 'object',
    required: ['id', 'members'],
    additionalProperties: false,
    properties: {
      id: { type: 'string', minLength: 1, description: 'Names the counters "<id>.assigned", "<id>.assigned.<member>", "<id>.reassigned" and the stat "<id>.wait".' },
      members: { type: 'array', minItems: 2, items: { type: 'string' }, description: 'Two or more in ends, each in one group.' },
      rule: { type: 'string', description: '"shortestQueue" (default: fewest loads given and not yet off the lift), "nearest" (the fewest hops, as without the group), "roundRobin", or a registered "liftGroup.<name>".' },
    },
  },
};
LIFT_GROUPS.check = (v, ids, err, suggest) => {
  if (!Array.isArray(v)) return err('$.liftGroups', 'must be a list of { id, members, rule? }');
  const owner = new Map<string, string>();
  const gids = new Map<string, number>();
  v.forEach((g: unknown, i) => {
    const p = `liftGroups[${i}]`;
    if (!g || typeof g !== 'object' || Array.isArray(g)) return err(p, 'must be an object { id, members, rule? }');
    const o = g as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!['id', 'members', 'rule'].includes(k)) err(`${p}.${k}`, `unknown field${suggest(k, ['id', 'members', 'rule'])} (expected id, members, rule)`);
    if (typeof o.id !== 'string' || !o.id) err(`${p}.id`, 'must be a non-empty string');
    else if (gids.has(o.id)) err(`${p}.id`, `liftGroups[${gids.get(o.id)}] already has the id "${o.id}"`);
    else if (ids.has(o.id)) err(`${p}.id`, `"${o.id}" is already a node id; give the group its own, or their counters mix`);
    else gids.set(o.id, i);
    if (!Array.isArray(o.members) || o.members.length < 2) err(`${p}.members`, 'must list at least two in ends (a group of one shares nothing)');
    else
      o.members.forEach((x: unknown, j) => {
        const q = `${p}.members[${j}]`;
        if (typeof x !== 'string') return err(q, 'must be an in end: "<lift>.L<k>.in" or "<aisle>.F<k>.in"');
        const t = ids.get(x);
        const mm = /^(.+)\.(L|F)\d+\.in$/.exec(x);
        if (!t) return err(q, `unknown node "${x}"${suggest(x, [...ids.keys()])}`);
        if (!(t === 'port' && mm && ids.get(mm[1]!) === (mm[2] === 'L' ? 'lift' : 'aisle')))
          return err(q, `"${x}" is not a lift level's or an aisle front lane's in end (expected "<lift>.L<k>.in" or "<aisle>.F<k>.in")`);
        const was = owner.get(x);
        if (was !== undefined) err(q, `"${x}" is already in ${was}; a member belongs to one group`);
        else owner.set(x, `liftGroups[${i}]`);
      });
    if (o.rule !== undefined && (typeof o.rule !== 'string' || !rules.has(ruleName(o.rule)))) {
      const known = ['nearest', 'shortestQueue', 'roundRobin', ...liftGroupRules().map((r) => r.name).filter((n) => !/^liftGroup\.(nearest|shortestQueue|roundRobin)$/.test(n))];
      err(`${p}.rule`, `must be ${known.map((k) => `"${k}"`).join(', ')}${typeof o.rule === 'string' ? suggest(o.rule, known) : ''}`);
    }
  });
};
LIFT_GROUPS.build = (sim, groups, node) => {
  for (const g of groups) liftGroup(sim, { id: g.id, members: g.members.map((id) => ({ id, node: node(id)! })), rule: g.rule });
};
