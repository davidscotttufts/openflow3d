// The placement solver: which ports fit, where a brick goes so two ports
// meet, the nearest place a dragged brick clicks into, and the edits of a
// compose site that put it there. Pure functions: nothing here keeps a site,
// and no argument is changed.
import { COMPOSE_LIMITS } from '../compose/limits.js';
import type { ConnectionSpec, SiteSpec } from '../compose/spec.js';
import { canonicalJson } from '../scenario/fingerprint.js';
import { LibraryError } from './brick.js';
import type { BrickInstance, BrickPort, BrickTransform, InstantiatedBrick, PlacedBrick, Placement, PortPair, Snap } from './spec.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** Instance ids, as compose has them. */
const NAME = /^[A-Za-z0-9_-]+$/;
const RAD = Math.PI / 180;

/** Rounded to a nanometre, as composing does; never -0. */
const clean = (v: number) => Math.round(v * 1e9) / 1e9 || 0;
/** An angle from 0 up to 360. */
const turn = (deg: number) => {
  const q = clean(((deg % 360) + 360) % 360);
  return q === 360 ? 0 : q;
};
/** The smallest angle between two headings, 0 to 180. */
const between = (a: number, b: number) => {
  const d = (((a - b) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
};
/** cos of `deg`, exact for quarter turns, as composing has it. */
function cosOf(deg: number): number {
  const q = ((deg % 360) + 360) % 360;
  return q === 0 ? 1 : q === 90 || q === 270 ? 0 : q === 180 ? -1 : Math.cos(deg * RAD);
}
/** sin of `deg`, exact for quarter turns. */
function sinOf(deg: number): number {
  const q = ((deg % 360) + 360) % 360;
  return q === 0 || q === 180 ? 0 : q === 90 ? 1 : q === 270 ? -1 : Math.sin(deg * RAD);
}

const fail = (path: string, message: string, what = 'Cannot place the brick'): never => {
  throw new LibraryError([{ path, message }], what);
};

/** Do two ports fit? The same key, and kinds that pair up: flow-out with flow-in, mount with mount, signal with signal. */
export function portsFit(a: BrickPort, b: BrickPort): boolean {
  if (a.key !== b.key) return false;
  return a.kind === 'flow-out' ? b.kind === 'flow-in' : a.kind === 'flow-in' ? b.kind === 'flow-out' : a.kind === b.kind;
}

/**
 * Every pair of ports of two bricks that fit, in the order of `a`'s ports and
 * then `b`'s: the keys are the same and the kinds pair up (flow-out with
 * flow-in either way round, mount with mount, signal with signal).
 */
export function compatiblePorts(a: InstantiatedBrick, b: InstantiatedBrick): PortPair[] {
  const out: PortPair[] = [];
  for (const p of a.ports) for (const q of b.ports) if (portsFit(p, q)) out.push({ portA: p.id, portB: q.id });
  return out;
}

/** Where each port of a placed brick is in the site: x, y, z and heading, four numbers a port. Kept for as long as the brick object is. */
const worldPorts = new WeakMap<PlacedBrick, Float64Array>();

function portsInSite(b: PlacedBrick): Float64Array {
  let w = worldPorts.get(b);
  if (w) return w;
  const ports = b.brick.ports;
  w = new Float64Array(ports.length * 4);
  const c = cosOf(b.rotate);
  const s = sinOf(b.rotate);
  for (let i = 0; i < ports.length; i++) {
    const p = ports[i]!;
    w[i * 4] = p.position[0] * c - p.position[2] * s + b.at[0];
    w[i * 4 + 1] = p.position[1] + b.at[1];
    w[i * 4 + 2] = p.position[0] * s + p.position[2] * c + b.at[2];
    w[i * 4 + 3] = p.heading + b.rotate;
  }
  worldPorts.set(b, w);
  return w;
}

/** Where a brick goes so its port `q` meets a port at (x, y, z) heading `h` in the site. `mount`: the two face each other. */
function meet(x: number, y: number, z: number, h: number, mount: boolean, q: BrickPort): BrickTransform {
  const rotate = turn(h + (mount ? 180 : 0) - q.heading);
  const c = cosOf(rotate);
  const s = sinOf(rotate);
  return { at: [clean(x - (q.position[0] * c - q.position[2] * s)), clean(y - q.position[1]), clean(z - (q.position[0] * s + q.position[2] * c))], rotate };
}

function portOf(brick: InstantiatedBrick, id: string, path: string): { port: BrickPort; index: number } {
  const index = brick.ports.findIndex((p) => p.id === id);
  if (index < 0) fail(path, `brick "${brick.id}" has no port ${JSON.stringify(String(id).slice(0, 40))}; its ports: ${brick.ports.map((p) => p.id).join(', ') || 'none'}`);
  return { port: brick.ports[index]!, index };
}

function checkInstance(b: BrickInstance, path: string): void {
  if (!isObj(b) || !isObj(b.brick) || !Array.isArray(b.brick.ports)) fail(path, 'must be { instance, brick }, with a brick from instantiateBrick');
  if (typeof b.instance !== 'string' || !NAME.test(b.instance) || b.instance.length > 64) fail(`${path}.instance`, 'must be letters, digits, "_" and "-", 64 at most: it becomes the prefix of the brick\'s node ids');
}

function checkTransform(t: BrickTransform, path: string): void {
  if (!isObj(t) || !(Array.isArray(t.at) && t.at.length === 3 && t.at.every(isNum))) fail(`${path}.at`, 'must be [x, y, z] in metres, three finite numbers');
  if (!isNum(t.rotate)) fail(`${path}.rotate`, 'must be degrees, a finite number');
}

/**
 * The `connect` entries that join two ports of two bricks in a site: one for
 * a flow-out and a flow-in port, from the out port to the in port whichever
 * brick has it; none for mount and signal ports, which join no tracks.
 * Throws a `LibraryError` when a port is not there or the two do not fit.
 */
export function joinPorts(a: BrickInstance, portA: string, b: BrickInstance, portB: string): ConnectionSpec[] {
  checkInstance(a, 'a');
  checkInstance(b, 'b');
  const p = portOf(a.brick, portA, 'portA').port;
  const q = portOf(b.brick, portB, 'portB').port;
  if (a.instance === b.instance) fail('b.instance', `"${b.instance}" is the first brick's id too: each placed brick needs its own`);
  if (!portsFit(p, q)) {
    fail(
      'portB',
      p.key !== q.key
        ? `the ports do not fit: "${a.brick.id}.${p.id}" has key "${p.key}" and "${b.brick.id}.${q.id}" has key "${q.key}"`
        : `the ports do not fit: a ${p.kind} port and a ${q.kind} port do not pair up (flow-out with flow-in, mount with mount, signal with signal)`,
    );
  }
  if (p.kind === 'flow-out') return [{ from: `${a.instance}.${p.port!}`, to: `${b.instance}.${q.port!}` }];
  if (p.kind === 'flow-in') return [{ from: `${b.instance}.${q.port!}`, to: `${a.instance}.${p.port!}` }];
  return [];
}

/**
 * Where brick `b` goes so that its port `portB` meets port `portA` of the
 * placed brick `a`, and the edits of the site that put it there.
 *
 * The transform is a turn about the vertical axis and a move, so the two
 * ports are at the same point. Flow ports: `b`'s direction of travel there
 * equals `a`'s, so loads run straight on from one track to the other. Mount
 * ports: the two headings are opposed, each pointing out of its own brick, so
 * the bricks stand face to face. The edits are the fragment for the site's
 * `fragments`, the `use` entry, and for flow ports the `connect` entry from
 * the out port to the in port; `applyPlacement` adds them.
 *
 * Two bricks can meet at more than one pair of ports at once: two stations
 * with two lines each, two aisles face to face. `options.meeting` joins
 * those too: `true` looks at `a`'s other ports, and a list of placed bricks
 * (`placedBricks(site, bricks)`) at theirs as well. Every pair that fits and
 * stands together within both ports' tolerances gets its `connect` entry,
 * and `joined` lists them all, the pair asked for first. Ports a placed
 * brick lists in `taken` are left alone. Without the option only the pair
 * asked for is joined.
 *
 * Throws a `LibraryError` when a port is not there, the two do not fit
 * (different keys, or kinds that do not pair up), the two ids are the same,
 * or the ports are signal ports: a signal joins no geometry, so it places
 * nothing.
 */
export function place(a: PlacedBrick, portA: string, b: BrickInstance, portB: string): Placement;
export function place(a: PlacedBrick, portA: string, b: BrickInstance, portB: string, options: { meeting?: boolean | readonly PlacedBrick[] }): Placement;
export function place(a: PlacedBrick, portA: string, b: BrickInstance, portB: string, options: { meeting?: boolean | readonly PlacedBrick[] } = {}): Placement {
  checkInstance(a, 'a');
  checkTransform(a, 'a');
  const connect = joinPorts(a, portA, b, portB);
  const { port: p, index } = portOf(a.brick, portA, 'portA');
  const q = portOf(b.brick, portB, 'portB').port;
  if (p.kind === 'signal') fail('portA', 'signal ports place nothing: a signal joins no geometry. Place the brick by a flow or mount port, or with placeAt');
  const w = portsInSite(a);
  const transform = meet(w[index * 4]!, w[index * 4 + 1]!, w[index * 4 + 2]!, w[index * 4 + 3]!, p.kind === 'mount', q);
  const out: Placement = { transform, edits: { fragment: { name: b.brick.fragmentName, fragment: b.brick.fragment }, use: { id: b.instance, fragment: b.brick.fragmentName, at: transform.at, rotate: transform.rotate }, connect } };
  const meeting = options.meeting;
  if (meeting === undefined || meeting === false) return out;
  if (meeting !== true && !Array.isArray(meeting)) fail('options.meeting', 'must be true, or the list of placed bricks to look at');
  if (Array.isArray(meeting))
    meeting.forEach((x: PlacedBrick, i) => {
      checkInstance(x, `options.meeting[${i}]`);
      checkTransform(x, `options.meeting[${i}]`);
    });
  // Every other pair of ports that stands together once `b` is there: joined too.
  const others = meeting === true ? [a] : [a, ...(meeting as readonly PlacedBrick[]).filter((x) => x !== a && x.instance !== a.instance)];
  const here: PlacedBrick = { ...b, ...transform, taken: [portB] };
  out.joined = [{ a: a.instance, portA, portB }];
  for (const m of meetingPorts(others, here)) {
    if (m.a.instance === a.instance && m.portA === portA) continue;
    out.joined.push({ a: m.a.instance, portA: m.portA, portB: m.portB });
    for (const c of joinPorts(m.a, m.portA, b, m.portB)) if (!connect.some((x) => x.from === c.from && x.to === c.to)) connect.push(c);
  }
  return out;
}

/** A brick placed on its own, joined to nothing: the first brick of a site, or one dropped where nothing is near. */
export function placeAt(b: BrickInstance, transform: BrickTransform): Placement {
  checkInstance(b, 'b');
  checkTransform(transform, 'transform');
  const t: BrickTransform = { at: [clean(transform.at[0]), clean(transform.at[1]), clean(transform.at[2])], rotate: turn(transform.rotate) };
  return { transform: t, edits: { fragment: { name: b.brick.fragmentName, fragment: b.brick.fragment }, use: { id: b.instance, fragment: b.brick.fragmentName, at: t.at, rotate: t.rotate }, connect: [] } };
}

/** The dragged brick's ports in the site, reused from call to call. */
let scratch = new Float64Array(64);

/**
 * The nearest place a dragged brick clicks into: of every port of `placed`
 * and every port of `candidate` that fit, the pair closest together with the
 * candidate at `placement`, if that is within `maxDistance` metres; and
 * where the candidate goes so the two meet (as `place` works it out). `null`
 * when nothing is in reach.
 *
 * Signal ports are left out, and so are the ports a placed brick lists in
 * `taken`. `options.maxAngle` (degrees) also leaves out a pair that would
 * turn the candidate further than that from `placement.rotate`. Of two pairs
 * equally near, the first in the order of `placed`, then of its ports, then
 * of the candidate's ports wins, so the answer never depends on anything
 * else.
 *
 * It is made to be called on every pointer move: it remembers where each
 * placed brick's ports are (by the `PlacedBrick` object, so make a new
 * object to move a brick) and allocates only its result.
 */
export function nearestSnap(placed: readonly PlacedBrick[], candidate: InstantiatedBrick, placement: BrickTransform, maxDistance: number, options: { maxAngle?: number } = {}): Snap | null {
  if (!(isNum(maxDistance) && maxDistance >= 0)) throw new RangeError(`nearestSnap: maxDistance must be metres, 0 or more, got ${String(maxDistance)}`);
  if (!isObj(placement) || !(Array.isArray(placement.at) && placement.at.length === 3 && placement.at.every(isNum)) || !isNum(placement.rotate)) throw new RangeError('nearestSnap: placement must be { at: [x, y, z], rotate } in finite numbers');
  const maxAngle = options.maxAngle;
  if (maxAngle !== undefined && !(isNum(maxAngle) && maxAngle >= 0)) throw new RangeError(`nearestSnap: maxAngle must be degrees, 0 or more, got ${String(maxAngle)}`);
  const cand = candidate.ports;
  const n = cand.length;
  if (scratch.length < n * 3) scratch = new Float64Array(n * 3);
  const c = cosOf(placement.rotate);
  const s = sinOf(placement.rotate);
  for (let j = 0; j < n; j++) {
    const q = cand[j]!.position;
    scratch[j * 3] = q[0] * c - q[2] * s + placement.at[0];
    scratch[j * 3 + 1] = q[1] + placement.at[1];
    scratch[j * 3 + 2] = q[0] * s + q[2] * c + placement.at[2];
  }
  let best = maxDistance * maxDistance;
  let bestA = -1;
  let bestP = -1;
  let bestQ = -1;
  for (let k = 0; k < placed.length; k++) {
    const a = placed[k]!;
    const ports = a.brick.ports;
    const w = portsInSite(a);
    const taken = a.taken;
    for (let i = 0; i < ports.length; i++) {
      const p = ports[i]!;
      if (p.kind === 'signal' || (taken !== undefined && taken.includes(p.id))) continue;
      const x = w[i * 4]!;
      const y = w[i * 4 + 1]!;
      const z = w[i * 4 + 2]!;
      for (let j = 0; j < n; j++) {
        const q = cand[j]!;
        if (!portsFit(p, q)) continue;
        const dx = scratch[j * 3]! - x;
        const dy = scratch[j * 3 + 1]! - y;
        const dz = scratch[j * 3 + 2]! - z;
        const d = dx * dx + dy * dy + dz * dz;
        // "<" keeps the first of two equally near; the first pair found may be exactly at the reach.
        if (!(d < best || (bestA < 0 && d === best))) continue;
        if (maxAngle !== undefined && between(w[i * 4 + 3]! + (p.kind === 'mount' ? 180 : 0) - q.heading, placement.rotate) > maxAngle) continue;
        best = d;
        bestA = k;
        bestP = i;
        bestQ = j;
      }
    }
  }
  if (bestA < 0) return null;
  const a = placed[bestA]!;
  const p = a.brick.ports[bestP]!;
  const q = cand[bestQ]!;
  const w = portsInSite(a);
  return { a, portA: p.id, portB: q.id, distance: Math.sqrt(best), transform: meet(w[bestP * 4]!, w[bestP * 4 + 1]!, w[bestP * 4 + 2]!, w[bestP * 4 + 3]!, p.kind === 'mount', q) };
}

/**
 * The ports of a placed brick that already meet a port of another: every
 * pair that fits and is within both ports' tolerances, in distance and in
 * angle (flow: the same heading; mount: opposed headings). Signal ports and
 * `taken` ports are left out, and each port is in one pair at most. Use it
 * after a snap to join every port the brick landed on (a straight dropped
 * between two others), with `joinPorts` for the `connect` entries.
 */
export function meetingPorts(placed: readonly PlacedBrick[], candidate: PlacedBrick): { a: PlacedBrick; portA: string; portB: string }[] {
  const out: { a: PlacedBrick; portA: string; portB: string }[] = [];
  const cw = portsInSite(candidate);
  const used = new Set<number>();
  for (const a of placed) {
    if (a === candidate || a.instance === candidate.instance) continue;
    const w = portsInSite(a);
    a.brick.ports.forEach((p, i) => {
      if (p.kind === 'signal' || a.taken?.includes(p.id)) return;
      for (let j = 0; j < candidate.brick.ports.length; j++) {
        const q = candidate.brick.ports[j]!;
        if (used.has(j) || candidate.taken?.includes(q.id) || !portsFit(p, q)) continue;
        const d = Math.hypot(cw[j * 4]! - w[i * 4]!, cw[j * 4 + 1]! - w[i * 4 + 1]!, cw[j * 4 + 2]! - w[i * 4 + 2]!);
        if (d > Math.min(p.tolerance.distance, q.tolerance.distance)) continue;
        if (between(w[i * 4 + 3]! + (p.kind === 'mount' ? 180 : 0), cw[j * 4 + 3]!) > Math.min(p.tolerance.angle, q.tolerance.angle)) continue;
        used.add(j);
        out.push({ a, portA: p.id, portB: q.id });
        return;
      }
    });
  }
  return out;
}

function asSite(site: unknown, what: string): SiteSpec {
  if (!isObj(site) || site.compose !== 1 || site.kind !== 'site') fail('site', 'must be a compose site: { "compose": 1, "kind": "site" }', what);
  for (const k of ['use', 'connect'] as const) if ((site as Obj)[k] !== undefined && !Array.isArray((site as Obj)[k])) fail(`site.${k}`, 'must be a list', what);
  if ((site as Obj).fragments !== undefined && !isObj((site as Obj).fragments)) fail('site.fragments', 'must be an object of fragments by name', what);
  return site as unknown as SiteSpec;
}

/**
 * A new site with a placement added: the fragment in `fragments` (once,
 * however many bricks use it), the brick in `use`, and its joins in
 * `connect`. The site given is not changed, and the new one shares what did
 * not change with it. `composeScenario` turns the result into a scenario.
 *
 * Throws a `LibraryError` when the site is not a compose site, the id is
 * already a placed fragment's or a node's, the site has another fragment
 * under the same name, or the site would pass `COMPOSE_LIMITS`.
 */
export function applyPlacement(site: SiteSpec, placement: Placement): SiteSpec {
  const what = 'Cannot apply the placement';
  const s = asSite(site, what);
  const e = isObj(placement) ? placement.edits : undefined;
  if (!isObj(e) || !isObj(e.use) || !isObj(e.fragment) || !Array.isArray(e.connect)) fail('placement', 'must be what place or placeAt gave: { transform, edits: { fragment, use, connect } }', what);
  const { use, fragment, connect } = placement.edits;
  const uses = s.use ?? [];
  if (typeof use.id !== 'string' || !NAME.test(use.id)) fail('placement.edits.use.id', 'must be letters, digits, "_" and "-"', what);
  if (uses.some((u) => u.id === use.id)) fail('placement.edits.use.id', `"${use.id}" is already placed in the site: each placed brick needs its own id`, what);
  if ((s.nodes ?? []).some((n) => (n as { id?: unknown }).id === use.id)) fail('placement.edits.use.id', `"${use.id}" is also the id of one of the site's own nodes`, what);
  if (uses.length + 1 > COMPOSE_LIMITS.maxInstances) fail('site.use', `would place more than ${COMPOSE_LIMITS.maxInstances} fragments (COMPOSE_LIMITS.maxInstances)`, what);
  if (typeof fragment.name !== 'string' || !NAME.test(fragment.name) || use.fragment !== fragment.name) fail('placement.edits.fragment.name', 'must be letters, digits, "_" and "-", and the name the "use" entry gives', what);
  const fragments = s.fragments ?? {};
  const have = Object.hasOwn(fragments, fragment.name) ? fragments[fragment.name] : undefined;
  if (have !== undefined && have !== fragment.fragment && (typeof have === 'string' || canonicalJson(have) !== canonicalJson(fragment.fragment)))
    fail('placement.edits.fragment.name', `the site already has another fragment named "${fragment.name}"`, what);
  if (have === undefined && Object.keys(fragments).length + 1 > COMPOSE_LIMITS.maxFragments) fail('site.fragments', `would hold more than ${COMPOSE_LIMITS.maxFragments} fragments (COMPOSE_LIMITS.maxFragments)`, what);
  const joins = s.connect ?? [];
  const added = connect.filter((c, i) => !joins.some((j) => j.from === c.from && j.to === c.to) && connect.findIndex((d) => d.from === c.from && d.to === c.to) === i);
  const out: SiteSpec = { ...s, fragments: have === undefined ? { ...fragments, [fragment.name]: fragment.fragment } : fragments, use: [...uses, use] };
  if (added.length || s.connect !== undefined) out.connect = [...joins, ...added];
  return out;
}

/**
 * A new site without a placed brick: its `use` entry, every `connect` entry
 * to or from it, and its fragment when nothing else in the site uses it. The
 * site given is not changed. The site's own nodes and KPIs are left as they
 * are: one that names the brick's nodes (`"belt-1:belt"`) is reported by
 * `composeScenario`. Throws a `LibraryError` when no such brick is placed.
 */
export function removeInstance(site: SiteSpec, instance: string): SiteSpec {
  const what = 'Cannot remove the brick';
  const s = asSite(site, what);
  const uses = s.use ?? [];
  const gone = uses.find((u) => u.id === instance);
  if (!gone) return fail('instance', `no placed fragment ${JSON.stringify(String(instance).slice(0, 40))} in the site; "use" has ${uses.length > 12 ? `${uses.length} entries` : uses.map((u) => `"${u.id}"`).join(', ') || 'none'}`, what);
  const out: SiteSpec = { ...s, use: uses.filter((u) => u !== gone) };
  const prefix = `${instance}.`;
  if (s.connect !== undefined) out.connect = s.connect.filter((c) => !c.from.startsWith(prefix) && !c.to.startsWith(prefix));
  const fragments = s.fragments ?? {};
  const stillUsed = out.use!.some((u) => u.fragment === gone.fragment) || Object.values(fragments).some((f) => isObj(f) && Array.isArray(f.use) && f.use.some((u) => isObj(u) && u.fragment === gone.fragment));
  if (!stillUsed && Object.hasOwn(fragments, gone.fragment)) {
    const { [gone.fragment]: _dropped, ...rest } = fragments;
    out.fragments = rest;
  }
  return out;
}

/**
 * The bricks placed in a site, for `nearestSnap` and `place`: each `use`
 * entry whose fragment is one of `bricks` (by `fragmentName`), with where it
 * is and the ports already joined (`taken`, from the site's `connect`).
 * Entries that are no brick of the list are left out.
 */
export function placedBricks(site: SiteSpec, bricks: Iterable<InstantiatedBrick>): PlacedBrick[] {
  const s = asSite(site, 'Cannot list the placed bricks');
  const byName = new Map<string, InstantiatedBrick>();
  for (const b of bricks) byName.set(b.fragmentName, b);
  const joined = new Map<string, Set<string>>();
  for (const c of s.connect ?? []) {
    for (const ref of [c.from, c.to]) {
      const dot = typeof ref === 'string' ? ref.indexOf('.') : -1;
      if (dot < 0) continue;
      const inst = ref.slice(0, dot);
      if (!joined.has(inst)) joined.set(inst, new Set());
      joined.get(inst)!.add(ref.slice(dot + 1));
    }
  }
  const out: PlacedBrick[] = [];
  for (const u of s.use ?? []) {
    const brick = byName.get(u.fragment);
    if (!brick) continue;
    const ports = joined.get(u.id);
    const taken = ports ? brick.ports.filter((p) => p.port !== undefined && ports.has(p.port)).map((p) => p.id) : [];
    out.push({ instance: u.id, brick, at: u.at ?? [0, 0, 0], rotate: u.rotate ?? 0, taken });
  }
  return out;
}
