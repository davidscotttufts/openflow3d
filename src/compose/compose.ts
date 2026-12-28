// composeScenario: a site of placed fragments → one ordinary scenario.
import { editDistance } from '../core/keys.js';
import { SCENARIO_LIMITS } from '../scenario/limits.js';
import type { PathSpec, ScenarioSpec } from '../scenario/spec.js';
import { validateScenario } from '../scenario/validate.js';
import { ComposeError, type ComposeIssue } from './error.js';
import { COMPOSE_LIMITS, DEFAULT_TOLERANCE } from './limits.js';
import type { FragmentSpec, SiteSpec } from './spec.js';
import { angleBetween, composedIds, endOf, isObj, liftEnd, nodeRefs, ownIds, pathEnds, placeNode, portIds, renameOwn, type Placement } from './transform.js';

type Obj = Record<string, unknown>;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPoint = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((x) => isNum(x) && Math.abs(x) <= SCENARIO_LIMITS.maxExtent);

/** Instance, fragment and port names: letters, digits, "_" and "-". */
const NAME = /^[A-Za-z0-9_-]+$/;
/** What separates an instance's prefix from the ids inside it ("cell:belt"). Node ids may not contain "/", so not that. */
export const SEPARATOR = ':';

/** The longest id a "/id" may give: checked first, so a huge one costs nothing and is not quoted whole. */
const MAX_SITE_REF = 512;
/** A path where a load is sent. */
const SENT_AT = /\.(dest|route\[\d+\])(\[\d+\])?$/;
/**
 * A reference to a node of the whole site: "/" and the node's composed id
 * ("/pack:bench", "/cell:line:bench", "/bench" for one of the site's own).
 * Read only where a load is sent (`dest`, an entry of a `dest` list, a stop of a `route`),
 * where orders are released (`release.from`, `release.to`) and among a lift group's `members`:
 * tracks still join only through ports.
 */
const SITE_REF_AT = /(\.(dest|route\[\d+\])(\[\d+\])?|(^|\.)(release\.(from|to)|liftGroups\[\d+\]\.members)\[\d+\])$/;
/** What follows the "/": placed fragments' ids joined by ":", then a node's id, which holds no "/" and no ":". */
const isComposedId = (v: string): boolean => {
  const parts = v.split(SEPARATOR);
  const node = parts.pop()!;
  return node !== '' && node === node.trim() && !node.includes('/') && parts.every((part) => NAME.test(part));
};

const PART_KEYS = ['nodes', 'demand', 'failures', 'kpis', 'equipment', 'liftGroups', 'use', 'connect'];
const KEYS = {
  site: ['$schema', 'compose', 'kind', 'name', 'description', 'seed', 'dt', 'duration', 'warmup', 'streams', 'fragments', 'tolerance', ...PART_KEYS],
  fragment: ['$schema', 'compose', 'kind', 'name', 'description', 'ports', ...PART_KEYS],
};

/** How to read fragments a site names by file. */
export interface ComposeOptions {
  /**
   * Read a fragment the site gives as a string (a file name): return the parsed
   * JSON. Called once for each such entry of `fragments`, with the string and
   * the fragment's name. The CLI reads the file beside the site file.
   */
  load?: (ref: string, name: string) => unknown;
}

/** " (did you mean "x"?)" for a close match, else "" (`prefix` goes before the match, as "/" for a site-wide id). */
function suggest(word: string, options: Iterable<string>, prefix = ''): string {
  let best = '';
  let bestD = Infinity;
  for (const o of options) {
    const d = editDistance(word.toLowerCase(), o.toLowerCase());
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  return best && bestD <= Math.max(1, Math.floor(word.length / 3)) ? ` (did you mean "${prefix}${best}"?)` : '';
}

/**
 * Check one compose file, a site or a fragment, for its shape: the fields it
 * may have, names, placements, ports and joins. The scenario parts in it
 * (nodes, demand, failures, KPIs) are checked by `composeScenario`, once
 * they are composed, with the scenario validator. Returns every problem found.
 */
export function validateComposeFile(input: unknown): ComposeIssue[] {
  const issues: ComposeIssue[] = [];
  const err = (path: string, message: string) => issues.push({ path, message });
  if (!isObj(input)) {
    err('$', `a compose file must be a JSON object, not ${input === null ? 'null' : Array.isArray(input) ? 'a list' : typeof input}`);
    return issues;
  }
  const f = input;
  if (f.compose !== 1) err('$.compose', `must be 1 (the compose file format version)${f.version === 1 ? '; this looks like a scenario, which is used as it is' : ''}`);
  if (f.kind !== 'site' && f.kind !== 'fragment') return err('$.kind', `must be "site" or "fragment", not ${JSON.stringify(f.kind) ?? 'missing'}`), issues;
  const kind = f.kind;
  for (const k of Object.keys(f)) if (!KEYS[kind].includes(k)) err(`$.${k}`, `unknown field for a ${kind}${suggest(k, KEYS[kind])}${k === 'version' ? ' (version belongs to the composed scenario; a compose file has "compose": 1)' : ''}`);
  for (const k of ['name', 'description', '$schema']) if (f[k] !== undefined && typeof f[k] !== 'string') err(`$.${k}`, 'must be a string');
  for (const k of ['nodes', 'demand', 'failures', 'kpis', 'equipment', 'liftGroups']) {
    if (f[k] === undefined) continue;
    if (!Array.isArray(f[k])) err(`$.${k}`, k === 'liftGroups' ? 'must be a list of { id, members, rule? }' : 'must be a list');
    else if (k === 'liftGroups')
      (f[k] as unknown[]).forEach((g, i) => {
        if (!isObj(g)) return err(`liftGroups[${i}]`, 'must be { id, members, rule? }');
        if (typeof g.id === 'string' && g.id.includes(SEPARATOR)) err(`liftGroups[${i}].id`, `must not contain "${SEPARATOR}": it separates a placed fragment's id from the ids inside it`);
        if (g.members !== undefined && !Array.isArray(g.members)) err(`liftGroups[${i}].members`, 'must be a list of in ends, "<lift>.L<k>.in" or "<aisle>.F<k>.in"');
      });
    else if (k === 'nodes')
      (f[k] as unknown[]).forEach((n, i) => {
        if (!isObj(n)) return err(`nodes[${i}]`, 'must be an object');
        for (const { id, path } of ownIds(n, `nodes[${i}]`)) if (id.includes(SEPARATOR)) err(path, `must not contain "${SEPARATOR}": it separates a placed fragment's id from the ids inside it`);
      });
  }
  if (f.use !== undefined) {
    if (!Array.isArray(f.use)) err('$.use', 'must be a list of { id, fragment, at?, rotate? }');
    else
      f.use.forEach((u, i) => {
        const p = `use[${i}]`;
        if (!isObj(u)) return err(p, 'must be { id, fragment, at?, rotate? }');
        for (const k of Object.keys(u)) if (!['id', 'fragment', 'at', 'rotate'].includes(k)) err(`${p}.${k}`, `unknown field${suggest(k, ['id', 'fragment', 'at', 'rotate'])} (expected id, fragment, at, rotate)`);
        if (typeof u.id !== 'string' || !NAME.test(u.id)) err(`${p}.id`, `must be a name of letters, digits, "_" and "-" (it becomes the prefix of the fragment's ids), not ${JSON.stringify(u.id) ?? 'missing'}`);
        if (typeof u.fragment !== 'string' || !u.fragment) err(`${p}.fragment`, 'must be the name of a fragment in the site\'s "fragments"');
        if (u.at !== undefined && !isPoint(u.at)) err(`${p}.at`, `must be [x, y, z] in metres, each within ±${SCENARIO_LIMITS.maxExtent}`);
        if (u.rotate !== undefined && !isNum(u.rotate)) err(`${p}.rotate`, 'must be degrees (a number)');
      });
  }
  if (f.connect !== undefined) {
    if (!Array.isArray(f.connect)) err('$.connect', 'must be a list of { from, to }');
    else
      f.connect.forEach((c, i) => {
        const p = `connect[${i}]`;
        if (!isObj(c)) return err(p, 'must be { from: "<instance>.<port>", to: "<instance>.<port>" }');
        for (const k of Object.keys(c)) if (k !== 'from' && k !== 'to') err(`${p}.${k}`, `unknown field${suggest(k, ['from', 'to'])} (expected from, to)`);
        for (const k of ['from', 'to']) if (typeof c[k] !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(c[k] as string)) err(`${p}.${k}`, `must be "<instance>.<port>", like "infeed.out", not ${JSON.stringify(c[k]) ?? 'missing'}`);
      });
  }
  if (kind === 'fragment') {
    if (f.ports !== undefined) {
      if (!isObj(f.ports)) err('$.ports', 'must map port names to { direction, track, position?, heading? }');
      else
        for (const [name, port] of Object.entries(f.ports)) {
          const p = `ports.${name}`;
          if (!NAME.test(name)) err(p, 'a port name is letters, digits, "_" and "-"');
          if (!isObj(port)) {
            err(p, 'must be { direction, track, position?, heading? }');
            continue;
          }
          for (const k of Object.keys(port)) if (!['direction', 'track', 'position', 'heading'].includes(k)) err(`${p}.${k}`, `unknown field${suggest(k, ['direction', 'track', 'position', 'heading'])} (expected direction, track, position, heading)`);
          if (port.direction !== 'in' && port.direction !== 'out') err(`${p}.direction`, 'must be "in" (loads enter at the start of the track) or "out" (loads leave at its end)');
          if (typeof port.track !== 'string' || !port.track) err(`${p}.track`, 'must be the id of a track in the fragment');
          if (port.position !== undefined && !isPoint(port.position)) err(`${p}.position`, 'must be [x, y, z] in metres');
          if (port.heading !== undefined && !isNum(port.heading)) err(`${p}.heading`, 'must be degrees (a number)');
        }
    }
  } else {
    if (f.fragments !== undefined) {
      if (!isObj(f.fragments)) err('$.fragments', 'must map fragment names to a fragment, or to the name of its .json file');
      else {
        const names = Object.keys(f.fragments);
        if (names.length > COMPOSE_LIMITS.maxFragments) err('$.fragments', `has ${names.length} fragments; at most ${COMPOSE_LIMITS.maxFragments} (COMPOSE_LIMITS.maxFragments)`);
        for (const name of names) {
          const v = f.fragments[name];
          if (!NAME.test(name)) err(`fragments.${name}`, 'a fragment name is letters, digits, "_" and "-"');
          if (typeof v === 'string') {
            if (!/\.json$/i.test(v)) err(`fragments.${name}`, `must be a fragment, or a .json file name; "${v}" is not a .json file`);
          } else if (!isObj(v)) err(`fragments.${name}`, 'must be a fragment object, or the name of its .json file');
        }
      }
    }
    if (f.tolerance !== undefined) {
      if (!isObj(f.tolerance)) err('$.tolerance', 'must be { gap?, angle? }');
      else {
        for (const k of Object.keys(f.tolerance)) if (k !== 'gap' && k !== 'angle') err(`tolerance.${k}`, `unknown field${suggest(k, ['gap', 'angle'])} (expected gap, angle)`);
        if (f.tolerance.gap !== undefined && !(isNum(f.tolerance.gap) && f.tolerance.gap >= 0 && f.tolerance.gap <= 10)) err('tolerance.gap', 'must be metres from 0 to 10');
        if (f.tolerance.angle !== undefined && !(isNum(f.tolerance.angle) && f.tolerance.angle >= 0 && f.tolerance.angle <= 180)) err('tolerance.angle', 'must be degrees from 0 to 180');
      }
    }
  }
  return issues;
}

/** The parts of a scenario a site or fragment expands to, in its own frame, with where each node came from. */
interface Expanded {
  nodes: Obj[];
  /** For each node, the file path it came from ("fragments.cell.nodes[2]"). */
  from: string[];
  demand: Obj[];
  failures: Obj[];
  kpis: Obj[];
  equipment: Obj[];
  liftGroups: Obj[];
  /** For each lift group, the file path it came from ("fragments.cell.liftGroups[0]"). */
  groupsFrom: string[];
}

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/**
 * Expand a site into one ordinary scenario. Each placed fragment's ids get its
 * instance id as a prefix (`cell:belt`, and `line:cell:belt` for a fragment
 * inside a fragment), every position, path, heading and yaw is turned by
 * `rotate` and moved by `at`, every reference is rewritten to the new ids, and
 * each `connect` adds the in port's track to the exits of the out port's
 * track, after checking that the two ends meet (within `tolerance`).
 *
 * The order is fixed: a part's own nodes, then each placed fragment's in
 * `use` order. Order matters to the engine, so the same site always gives the
 * same scenario and, for the same seed, the same run.
 *
 * Throws a `ComposeError` listing every problem: an unknown fragment or port,
 * ports that don't meet, ids used twice, fragments that use each other in a
 * loop, too deep or too large (`COMPOSE_LIMITS`), a fragment naming a node it
 * doesn't have, and anything the scenario validator finds in the result.
 */
export function composeScenario(site: SiteSpec | unknown, options: ComposeOptions = {}): ScenarioSpec {
  const issues = validateComposeFile(site);
  if (!issues.length && (site as Obj).kind !== 'site') issues.push({ path: '$.kind', message: 'must be "site" to compose: a fragment is placed in a site' });
  if (issues.length) throw new ComposeError(issues);
  const s = site as SiteSpec;
  const err = (path: string, message: string) => issues.push({ path, message });

  // The fragment library: inline, or read through options.load.
  const library = new Map<string, FragmentSpec>();
  for (const [name, entry] of Object.entries(s.fragments ?? {})) {
    let frag: unknown = entry;
    if (typeof entry === 'string') {
      if (!options.load) {
        err(`fragments.${name}`, `is a file ("${entry}"); give options.load to read it, or put the fragment in the site`);
        continue;
      }
      try {
        frag = options.load(entry, name);
      } catch (e) {
        err(`fragments.${name}`, `could not read "${entry}": ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
    }
    const found = validateComposeFile(frag);
    for (const i of found) err(`fragments.${name}${i.path === '$' ? '' : `.${i.path.replace(/^\$\./, '')}`}`, i.message);
    if (!found.length && (frag as Obj).kind !== 'fragment') err(`fragments.${name}.kind`, 'must be "fragment": a site cannot be placed in a site');
    if (!found.length) library.set(name, frag as FragmentSpec);
  }
  if (issues.length) throw new ComposeError(issues);

  const tolerance = { gap: s.tolerance?.gap ?? DEFAULT_TOLERANCE.gap, angle: s.tolerance?.angle ?? DEFAULT_TOLERANCE.angle };
  let instances = 0;
  let nodeCount = 0;
  /** Set when a limit is passed: expansion stops at once (a fragment used twice at each of 16 levels is 65,536 copies). */
  let stop = false;

  /** Expand `part` (at file path `at`), reached through the fragments in `chain`. */
  /** Each "/id" a fragment holds, with the field it is in: checked against the composed site. */
  const siteRefs: { ref: string; path: string }[] = [];
  const expand = (part: FragmentSpec | SiteSpec, at: string, chain: string[]): Expanded | null => {
    const pre = (p: string) => (at ? `${at}.${p}` : p);
    const out: Expanded = { nodes: [], from: [], demand: [], failures: [], kpis: [], equipment: [], liftGroups: [], groupsFrom: [] };
    const before = issues.length;

    // Own nodes and the ids they bring.
    const ids = new Map<string, string>(); // id → path
    (part.nodes ?? []).forEach((n, i) => {
      const node = clone(n) as unknown as Obj;
      for (const { id, path } of ownIds(node, `nodes[${i}]`)) {
        if (ids.has(id)) err(pre(path), `duplicate id "${id}" (also ${ids.get(id)})`);
        ids.set(id, path);
      }
      for (const pid of portIds(node)) ids.set(pid, `nodes[${i}].id`);
      out.nodes.push(node);
      out.from.push(pre(`nodes[${i}]`));
    });
    // Ids used twice here make every later message a guess: stop at that.
    if (issues.length > before) return null;
    nodeCount += out.nodes.length;
    for (const k of ['demand', 'failures', 'kpis', 'equipment'] as const) out[k].push(...((clone(part[k]) ?? []) as unknown as Obj[]));
    (part.liftGroups ?? []).forEach((g, i) => {
      out.liftGroups.push(clone(g) as unknown as Obj);
      out.groupsFrom.push(pre(`liftGroups[${i}]`));
    });

    // Placed fragments.
    const placed = new Map<string, { frag: FragmentSpec; name: string; index: number }>();
    for (const [i, u] of (part.use ?? []).entries()) {
      if (stop) break;
      const p = pre(`use[${i}]`);
      if (placed.has(u.id)) {
        err(`${p}.id`, `"${u.id}" is already the id of use[${placed.get(u.id)!.index}]; each placed fragment needs its own id`);
        continue;
      }
      if (ids.has(u.id)) {
        err(`${p}.id`, `"${u.id}" is also the id of ${ids.get(u.id)}; a placed fragment's id must differ from the node ids beside it`);
        continue;
      }
      const frag = library.get(u.fragment);
      if (!frag) {
        const known = Object.keys(s.fragments ?? {});
        err(`${p}.fragment`, `unknown fragment "${u.fragment}"${suggest(u.fragment, known)}${known.length ? `; the site has ${known.map((x) => `"${x}"`).join(', ')}` : '; the site\'s "fragments" is empty'}`);
        continue;
      }
      if (chain.includes(u.fragment)) {
        err(`${p}.fragment`, `fragments use each other in a loop: ${[...chain, u.fragment].join(' → ')}`);
        continue;
      }
      if (chain.length + 1 > COMPOSE_LIMITS.maxDepth) {
        err(`${p}.fragment`, `fragments are nested more than ${COMPOSE_LIMITS.maxDepth} deep (COMPOSE_LIMITS.maxDepth): ${[...chain, u.fragment].join(' → ')}`);
        stop = true;
        break;
      }
      if (++instances > COMPOSE_LIMITS.maxInstances) {
        err(p, `the site places more than ${COMPOSE_LIMITS.maxInstances} fragments in all (COMPOSE_LIMITS.maxInstances)`);
        stop = true;
        break;
      }
      placed.set(u.id, { frag, name: u.fragment, index: i });
      const inner = expand(frag, `fragments.${u.fragment}`, [...chain, u.fragment]);
      if (!inner) continue;
      if (nodeCount > COMPOSE_LIMITS.maxNodes) {
        err(p, `the composed scenario would have more than ${COMPOSE_LIMITS.maxNodes} nodes (COMPOSE_LIMITS.maxNodes)`);
        stop = true;
        break;
      }
      place(inner, u.id, { at: u.at ?? [0, 0, 0], rotate: u.rotate ?? 0 });
      for (const n of inner.nodes) for (const { id } of ownIds(n, '')) ids.set(id, p);
      for (const n of inner.nodes) for (const pid of portIds(n)) ids.set(pid, p);
      out.nodes.push(...inner.nodes);
      out.from.push(...inner.from);
      for (const k of ['demand', 'failures', 'kpis', 'equipment'] as const) out[k].push(...inner[k]);
      out.liftGroups.push(...inner.liftGroups);
      out.groupsFrom.push(...inner.groupsFrom);
    }
    if (stop) return null;

    // Joins: the out track's loads go on to the in track.
    const byId = new Map(out.nodes.map((n) => [n.id as string, n]));
    const portOf = (ref: string, path: string, want: 'in' | 'out') => {
      const [inst, port] = ref.split('.') as [string, string];
      const pl = placed.get(inst);
      if (!pl) {
        if (!(part.use ?? []).some((u) => u.id === inst)) err(path, `no placed fragment "${inst}" here${suggest(inst, placed.keys())}; "use" has ${[...placed.keys()].map((x) => `"${x}"`).join(', ') || 'none'}`);
        return null;
      }
      const ports = pl.frag.ports ?? {};
      const def = Object.hasOwn(ports, port) ? ports[port] : undefined;
      if (!def) return err(path, `"${inst}" (fragment "${pl.name}") has no port "${port}"${suggest(port, Object.keys(ports))}; its ports: ${Object.keys(ports).join(', ') || 'none'}`), null;
      if (def.direction !== want) return err(path, `"${ref}" is an ${def.direction} port; ${want === 'out' ? '"from" must be an out port' : '"to" must be an in port'}`), null;
      // A lift's end ("<lift>.L<k>.in" or ".out") or an aisle lane's ("<aisle>.F<k>.in" or ".out"): only its height can be matched.
      const le = liftEnd(def.track);
      const host = le && byId.get(`${inst}${SEPARATOR}${le.lift}`);
      const end = le && host ? endOf(host, le) : undefined;
      if (end) return 'problem' in end ? null : { level: end.level, id: end.id, height: end.height, ref };
      const track = byId.get(`${inst}${SEPARATOR}${def.track}`);
      if (!track) return null; // reported when the fragment was expanded
      return { track, id: track.id as string, ref };
    };
    (part.connect ?? []).forEach((c, i) => {
      const p = pre(`connect[${i}]`);
      const a = portOf(c.from, `${p}.from`, 'out');
      const b = portOf(c.to, `${p}.to`, 'in');
      if (!a || !b) return;
      if (!a.track || !b.track) {
        // A lift or lane end: the heights must meet (the track runs up to the carriage or lane from the side).
        let ya = a.height, yb = b.height;
        try {
          if (a.track) ya = pathEnds(a.track.path as PathSpec).end[1];
          if (b.track) yb = pathEnds(b.track.path as PathSpec).start[1];
        } catch (e) {
          return err(p, `a joined track's path can't be followed: ${e instanceof Error ? e.message : String(e)}`);
        }
        const dy = Math.abs(ya! - yb!);
        if (dy > tolerance.gap) return err(p, `port mismatch: "${c.from}" is at height ${+ya!.toFixed(3)} m, "${c.to}" at ${+yb!.toFixed(3)} m: ${+dy.toFixed(3)} m apart (tolerance ${tolerance.gap} m)`);
        if (a.track) {
          const exits = Array.isArray(a.track.exits) ? (a.track.exits as string[]) : [];
          if (exits.includes(b.id)) return err(p, `"${c.from}" already leads to "${b.id}"`);
          a.track.exits = [...exits, b.id];
        } else {
          if (a.level!.output !== undefined) return err(p, `"${c.from}" already leads to "${a.level!.output as string}"`);
          a.level!.output = b.id;
        }
        return;
      }
      let ea, eb;
      try {
        ea = pathEnds(a.track.path as PathSpec);
        eb = pathEnds(b.track.path as PathSpec);
      } catch (e) {
        return err(p, `a joined track's path can't be followed: ${e instanceof Error ? e.message : String(e)}`);
      }
      const gap = Math.hypot(ea.end[0] - eb.start[0], ea.end[1] - eb.start[1], ea.end[2] - eb.start[2]);
      const angle = angleBetween(ea.endHeading, eb.startHeading);
      if (gap > tolerance.gap || angle > tolerance.angle) {
        const f = (v: number) => +v.toFixed(3);
        const why = [gap > tolerance.gap ? `a gap of ${f(gap)} m (tolerance ${tolerance.gap} m)` : '', angle > tolerance.angle ? `an angle of ${f(angle)}° (tolerance ${tolerance.angle}°)` : ''].filter(Boolean).join(' and ');
        return err(p, `port mismatch: "${c.from}" ends at [${ea.end.map(f).join(', ')}] heading ${f(ea.endHeading)}°, "${c.to}" starts at [${eb.start.map(f).join(', ')}] heading ${f(eb.startHeading)}°: ${why}`);
      }
      const exits = Array.isArray(a.track.exits) ? (a.track.exits as string[]) : [];
      if (exits.includes(b.track.id as string)) return err(p, `"${c.from}" already leads to "${b.track.id}"`);
      a.track.exits = [...exits, b.track.id as string];
    });

    // A fragment: its ports name its tracks and match their ends; it names only its own nodes.
    if (chain.length) {
      const name = chain[chain.length - 1]!;
      const frag = part as FragmentSpec;
      for (const [pn, port] of Object.entries(frag.ports ?? {})) {
        const p = pre(`ports.${pn}.track`);
        const le = liftEnd(port.track);
        const host = le && byId.get(le.lift);
        const end = le && host ? endOf(host, le) : undefined;
        if (le && end) {
          const what = le.lane ? 'aisle' : 'lift';
          if ('problem' in end) err(p, end.problem);
          else if (le.direction !== port.direction) err(pre(`ports.${pn}.direction`), `"${port.track}" is the ${what}'s ${le.direction} end at ${end.name}; the port's direction must be "${le.direction}"`);
          else if (port.position !== undefined && Math.abs(port.position[1] - end.height) > tolerance.gap)
            err(pre(`ports.${pn}.position`), `port mismatch: ${end.name} of ${what} "${le.lift}" is at height ${end.height} m, not ${port.position[1]} m (tolerance ${tolerance.gap} m)`);
          continue;
        }
        const t = byId.get(port.track);
        if (!t) {
          err(p, `fragment "${name}" has no node "${port.track}"${suggest(port.track, byId.keys())}`);
          continue;
        }
        if (t.type !== 'track') {
          err(p, `"${port.track}" is a ${String(t.type)}; a port is the end of a track`);
          continue;
        }
        if (port.position === undefined && port.heading === undefined) continue;
        let e;
        try {
          e = pathEnds(t.path as PathSpec);
        } catch {
          continue; // the scenario validator names the bad path
        }
        const pos = port.direction === 'in' ? e.start : e.end;
        const hd = port.direction === 'in' ? e.startHeading : e.endHeading;
        const f = (v: number) => +v.toFixed(3);
        if (port.position !== undefined) {
          const gap = Math.hypot(pos[0] - port.position[0], pos[1] - port.position[1], pos[2] - port.position[2]);
          if (gap > tolerance.gap) err(pre(`ports.${pn}.position`), `port mismatch: the track ${port.direction === 'in' ? 'starts' : 'ends'} at [${pos.map(f).join(', ')}], ${f(gap)} m from [${port.position.join(', ')}] (tolerance ${tolerance.gap} m)`);
        }
        if (port.heading !== undefined) {
          const angle = angleBetween(hd, port.heading);
          if (angle > tolerance.angle) err(pre(`ports.${pn}.heading`), `port mismatch: the track heads ${f(hd)}° at its ${port.direction === 'in' ? 'start' : 'end'}, ${f(angle)}° from ${port.heading}° (tolerance ${tolerance.angle}°)`);
        }
      }
      const local = (v: string, path: string) => {
        if (v.startsWith('/')) {
          // "/id" where a load is sent or an order released: a node of the whole site, checked once it is composed.
          if (v.length > MAX_SITE_REF + 1) err(path, `"${v.slice(0, 40)}…" is ${v.length - 1} characters after the "/": a node's id in the composed site is at most ${MAX_SITE_REF}`);
          else if (!SITE_REF_AT.test(path)) err(path, `"${v}" starts with "/", which names a node of the whole site: that is read only where a load is sent ("dest", "route"), orders are released ("release.from", "release.to") or lifts share traffic ("liftGroups" members). A fragment reaches other tracks through its ports`);
          else if (!isComposedId(v.slice(1))) err(path, `"${v}" must be "/" and a node's id in the composed site, like "/pack:bench": the ids of the placed fragments joined by ":", then the node's id`);
          else siteRefs.push({ ref: v, path });
          return v;
        }
        // A composed id ("c:st") where a load is sent, orders released or lifts grouped: the site-wide form starts with "/".
        if (!ids.has(v) && v.includes(':') && SITE_REF_AT.test(path) && isComposedId(v))
          err(path, `unknown node "${v}" in fragment "${name}": a node of the whole site, by its composed id, is written with a "/" first (did you mean "/${v}"?)`);
        else if (!ids.has(v)) err(path, `unknown node "${v}" in fragment "${name}"${suggest(v, ids.keys())}; a fragment names only its own nodes, and reaches others through its ports`);
        return v;
      };
      // Only its own nodes (they come first): those of placed fragments were checked in theirs.
      out.nodes.slice(0, (part.nodes ?? []).length).forEach((n, i) => nodeRefs(n, out.from[i]!, local));
      const own = (k: 'demand' | 'failures' | 'kpis' | 'equipment') => (part[k] ?? []).length;
      out.demand.slice(0, own('demand')).forEach((d, i) => {
        const r = isObj(d.release) ? d.release : {};
        for (const k of ['from', 'to']) if (Array.isArray(r[k])) (r[k] as unknown[]).forEach((x, j) => typeof x === 'string' && local(x, pre(`demand[${i}].release.${k}[${j}]`)));
      });
      out.failures.slice(0, own('failures')).forEach((x, i) => typeof x.target === 'string' && local(x.target.split('/')[0]!, pre(`failures[${i}].target`)));
      out.kpis.slice(0, own('kpis')).forEach((x, i) => typeof x.utilisation === 'string' && local(x.utilisation.split('/')[0]!, pre(`kpis[${i}].utilisation`)));
      out.equipment.slice(0, own('equipment')).forEach((x, i) => typeof x.node === 'string' && local(x.node, pre(`equipment[${i}].node`)));
      // A lift group's members: its own in ends, or "/id" for an in end of the whole site.
      out.liftGroups.slice(0, (part.liftGroups ?? []).length).forEach((g, i) => {
        if (Array.isArray(g.members)) g.members.forEach((m, j) => typeof m === 'string' && local(m, pre(`liftGroups[${i}].members[${j}]`)));
      });
    }
    return issues.length === before ? out : null;
  };

  const top = expand(s, '', []);
  // A fragment placed twice reports its problems twice: once is enough.
  if (!top || issues.length) throw new ComposeError([...new Map(issues.map((i) => [`${i.path}\n${i.message}`, i])).values()]);

  const scenario: Obj = { version: 1 };
  for (const k of ['name', 'description', 'seed', 'dt', 'duration', 'warmup', 'streams'] as const) if (s[k] !== undefined) scenario[k] = s[k];
  scenario.nodes = top.nodes;
  for (const k of ['demand', 'failures', 'kpis', 'equipment'] as const) if (top[k].length || s[k] !== undefined) scenario[k] = top[k];
  if (top.liftGroups.length || s.liftGroups !== undefined) scenario.liftGroups = top.liftGroups;

  // "/id" in a destination or a release names a node of the whole site: now there is one, it is a plain id.
  // A fragment's "/id" that names nothing is reported first, with the fragment's own field.
  const composed = composedIds(top.nodes);
  const missing = new Map<string, ComposeIssue>();
  // A lift level's in end is no node a load can be sent to: the lift is.
  const liftOf = new Map(top.nodes.flatMap((n) => (n.type === 'lift' ? portIds(n).map((e) => [e, String(n.id)] as const) : [])));
  for (const { ref, path } of siteRefs) {
    const lift = liftOf.get(ref.slice(1));
    if (lift !== undefined && SENT_AT.test(path)) missing.set(`${path}\n${ref}`, { path, message: `"${ref}" is a lift level's in end, which a load can't be sent to: send it to the lift, "/${lift}"` });
    else if (!composed.has(ref.slice(1))) missing.set(`${path}\n${ref}`, { path, message: `"${ref}" names a node the composed site does not have${suggest(ref.slice(1), composed, '/')}` });
  }
  if (missing.size) throw new ComposeError([...missing.values()]);
  const whole = (v: string, path: string) => (v.startsWith('/') && SITE_REF_AT.test(path) && isComposedId(v.slice(1)) ? v.slice(1) : v);
  for (const n of top.nodes) nodeRefs(n, '', whole);
  for (const d of top.demand) {
    const r = d.release;
    if (isObj(r)) for (const k of ['from', 'to']) if (Array.isArray(r[k])) r[k] = (r[k] as unknown[]).map((v, j) => (typeof v === 'string' ? whole(v, `release.${k}[${j}]`) : v));
  }
  top.liftGroups.forEach((g, i) => {
    if (Array.isArray(g.members)) g.members = g.members.map((v, j) => (typeof v === 'string' ? whole(v, `liftGroups[${i}].members[${j}]`) : v));
  });
  // A KPI on one member named site-wide: "g:share.assigned./a:lift-b.L2.in" reads "g:share.assigned.a:lift-b.L2.in".
  for (const k of top.kpis)
    for (const kind of ['count', 'rate', 'mean']) {
      const v = k[kind];
      const at = typeof v === 'string' ? v.indexOf('.assigned./') : -1;
      if (at >= 0 && isComposedId((v as string).slice(at + 11))) k[kind] = (v as string).slice(0, at + 10) + (v as string).slice(at + 11);
    }

  const found = validateScenario(scenario);
  if (found.length) {
    // Say which file a node or a lift group came from: "nodes[7].output … (from fragments.cell.nodes[2])".
    throw new ComposeError(
      found.map((i) => {
        const m = /^(nodes|liftGroups)\[(\d+)\]/.exec(i.path);
        const from = m ? (m[1] === 'nodes' ? top.from : top.groupsFrom)[Number(m[2])] : undefined;
        return { path: `composed scenario: ${i.path}`, message: `${i.message}${from ? ` (from ${from})` : ''}` };
      }),
    );
  }
  return scenario as unknown as ScenarioSpec;
}

/**
 * Prefix every id of an expanded fragment with `prefix:` and rewrite every
 * reference to them, then move it all by the placement. References to ids it
 * doesn't have (a run-wide counter name in a KPI) are left alone.
 */
function place(x: Expanded, prefix: string, at: Placement): void {
  const ids = new Set<string>();
  for (const n of x.nodes) {
    for (const { id } of ownIds(n, '')) ids.add(id);
    for (const pid of portIds(n)) ids.add(pid);
  }
  const ren = (v: string) => (ids.has(v) ? `${prefix}${SEPARATOR}${v}` : v);
  /** Lift group ids: their counters ("<group>.assigned") are renamed in KPIs as a node's are. */
  const groups = x.liftGroups.flatMap((g) => (typeof g.id === 'string' ? [g.id] : []));
  for (const n of x.nodes) {
    renameOwn(n, ren);
    nodeRefs(n, '', ren);
    placeNode(n, at);
  }
  for (const d of x.demand) {
    if (typeof d.id === 'string') d.id = `${prefix}${SEPARATOR}${d.id}`;
    const r = d.release;
    if (isObj(r)) for (const k of ['from', 'to']) if (Array.isArray(r[k])) r[k] = (r[k] as unknown[]).map((v) => (typeof v === 'string' ? ren(v) : v));
  }
  /** "<id>/part/i" with the id renamed. */
  const head = (v: string) => {
    const cut = v.indexOf('/');
    return cut < 0 ? ren(v) : ren(v.slice(0, cut)) + v.slice(cut);
  };
  for (const f of x.failures) if (typeof f.target === 'string') f.target = head(f.target);
  for (const k of x.kpis) {
    if (typeof k.name === 'string') k.name = `${prefix}: ${k.name}`;
    if (typeof k.utilisation === 'string') k.utilisation = head(k.utilisation);
    // A counter or statistic "<node>.<name>": the longest id it starts with ("orders.completed" is run-wide, left alone).
    for (const kind of ['count', 'rate', 'mean']) {
      const v = k[kind];
      if (typeof v !== 'string') continue;
      let best = '';
      for (const id of [...ids, ...groups]) if (v.startsWith(`${id}.`) && id.length > best.length) best = id;
      // A group's counter for one member ("<group>.assigned.<lift>.L2.in"): the member is renamed too.
      const each = `${best}.assigned.`;
      // A member named site-wide ("/a:lift-b.L2.in") keeps its "/" until the whole site is known.
      const m = v.slice(each.length);
      if (best && groups.includes(best) && v.startsWith(each)) k[kind] = `${prefix}${SEPARATOR}${each}${m.startsWith('/') ? m : ren(m)}`;
      else if (best) k[kind] = `${prefix}${SEPARATOR}${v}`;
    }
  }
  for (const e of x.equipment) if (typeof e.node === 'string') e.node = ren(e.node);
  for (const g of x.liftGroups) {
    if (typeof g.id === 'string') g.id = `${prefix}${SEPARATOR}${g.id}`;
    if (Array.isArray(g.members)) g.members = g.members.map((v) => (typeof v === 'string' ? ren(v) : v));
  }
}
