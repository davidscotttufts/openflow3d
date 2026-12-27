// A site of bricks as a whole: the nodes its bricks name through `node`
// parameters, checked against the site, and composing it.
import { closest } from '../assets/slots.js';
import { SEPARATOR, composeScenario, type ComposeOptions } from '../compose/compose.js';
import type { SiteSpec } from '../compose/spec.js';
import { ComposeError } from '../compose/error.js';
import { composedIds } from '../compose/transform.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { LibraryError, show } from './brick.js';
import type { InstantiatedBrick, LibraryIssue } from './spec.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Every id a part's own nodes bring, and those of the fragments it places, as composing names them. */
function idsOf(part: Obj, fragments: Obj, prefix: string, out: Set<string>, depth: number): void {
  for (const id of composedIds((Array.isArray(part.nodes) ? part.nodes : []) as Obj[])) out.add(prefix + id);
  if (depth > 16) return; // composing refuses a site nested this deep
  for (const u of Array.isArray(part.use) ? part.use : []) {
    if (!isObj(u) || typeof u.id !== 'string' || typeof u.fragment !== 'string') continue;
    const frag = Object.hasOwn(fragments, u.fragment) ? fragments[u.fragment] : undefined;
    if (isObj(frag)) idsOf(frag, fragments, `${prefix}${u.id}${SEPARATOR}`, out, depth + 1);
  }
}

/**
 * Every node a placed brick names through a `node` parameter that the site
 * does not have, each with the path of the brick's `use` entry. An empty
 * list means every one is there. The message names the brick, its id in the
 * site, the parameter and the id it gave.
 *
 * `bricks` are the instantiated bricks the site was built from (found by
 * `fragmentName`, as `placedBricks` does). A value is the node's id in the
 * composed site, `"<brick's id in the site>:<node>"` for a node of another
 * brick. A value that is a placed brick's id, not a node's, is refused too:
 * it does not say which of the brick's nodes is meant, even when it has one.
 * Nothing is composed and no file is opened; a fragment the site names by
 * file is not looked into.
 */
export function nodeRefIssues(site: SiteSpec, bricks: Iterable<InstantiatedBrick>): LibraryIssue[] {
  return missingNodes(site, brickList(bricks, 'Cannot check the site'), 'Cannot check the site').map((m) => m.issue);
}

/** The bricks given, each checked for what is read of it; a `LibraryError` with the path of a bad one. */
function brickList(bricks: Iterable<InstantiatedBrick>, what: string): InstantiatedBrick[] {
  if (bricks === null || typeof bricks !== 'object' || typeof (bricks as Partial<Iterable<unknown>>)[Symbol.iterator] !== 'function')
    throw new LibraryError([{ path: 'bricks', message: `must be a list of bricks from instantiateBrick, got ${bricks === null ? 'null' : typeof bricks}` }], what);
  const out = [...bricks];
  out.forEach((b, i) => {
    const refs = isObj(b) ? b.nodeRefs : undefined;
    if (!isObj(b) || typeof b.fragmentName !== 'string' || typeof b.id !== 'string' || !(refs === undefined || (Array.isArray(refs) && refs.every((r) => isObj(r) && typeof r.node === 'string' && typeof r.param === 'string'))))
      throw new LibraryError([{ path: `bricks[${i}]`, message: `must be a brick from instantiateBrick, got ${b === null ? 'null' : Array.isArray(b) ? 'a list' : typeof b === 'object' ? 'an object without its fragmentName, id or nodeRefs' : typeof b}` }], what);
  });
  return out;
}

/** `nodeRefIssues`, each with the id it names. */
function missingNodes(site: SiteSpec, bricks: InstantiatedBrick[], what: string): { issue: LibraryIssue; node: string }[] {
  if (!isObj(site) || site.compose !== 1 || site.kind !== 'site') throw new LibraryError([{ path: 'site', message: 'must be a compose site: { "compose": 1, "kind": "site" }' }], what);
  const s = site as unknown as Obj;
  const fragments = isObj(s.fragments) ? s.fragments : {};
  const byName = new Map<string, InstantiatedBrick>();
  for (const b of bricks) byName.set(b.fragmentName, b);
  const ids = new Set<string>();
  idsOf(s, fragments, '', ids, 0);
  const uses = (Array.isArray(s.use) ? s.use : []) as unknown[];
  const out: { issue: LibraryIssue; node: string }[] = [];
  uses.forEach((u, i) => {
    if (!isObj(u) || typeof u.fragment !== 'string') return;
    const brick = byName.get(u.fragment);
    if (!brick) return;
    for (const ref of brick.nodeRefs ?? []) {
      if (ids.has(ref.node)) continue;
      const who = `brick "${brick.id}", placed as ${show(u.id)}: parameter "${ref.param}"`;
      const placed = uses.find((x) => isObj(x) && x.id === ref.node);
      if (isObj(placed)) {
        const inside = [...ids].filter((id) => id.startsWith(`${ref.node}${SEPARATOR}`));
        out.push({
          node: ref.node,
          issue: {
            path: `use[${i}]`,
            message: `${who} names ${show(ref.node)}, which is a placed brick, not a node: say which of its nodes${inside.length ? ` (${inside.slice(0, 8).map((x) => `"${x}"`).join(', ')}${inside.length > 8 ? ', …' : ''})` : ''}`,
          },
        });
        continue;
      }
      const near = ref.node.length <= 60 ? closest(ref.node, [...ids]) : undefined;
      out.push({ node: ref.node, issue: { path: `use[${i}]`, message: `${who} names the node ${show(ref.node)}, which the site does not have${near ? ` (did you mean "${near}"?)` : ''}` } });
    }
  });
  return out;
}

/**
 * The scenario of a site built from bricks: `composeScenario`, with a
 * missing node reported as the brick's. When the site does not compose and
 * `nodeRefIssues` finds a node its bricks name that is not there, it throws
 * a `LibraryError` listing each one with its brick, parameter and id, then
 * every other problem composing found, with compose's paths; anything else
 * wrong with the site is `composeScenario`'s `ComposeError`. `bricks` that
 * is not a list of bricks from `instantiateBrick` is a `LibraryError` with
 * the path of the bad entry (`bricks[0]`).
 * The scenario's own checks decide: a site that composes is never refused
 * here.
 *
 * A site of bricks is a plain compose site, so `composeScenario` alone, the
 * CLI and the MCP tool compose it too: a missing node is then reported as an
 * unknown node of the scenario, with the fragment it came from in place of
 * the brick and the parameter.
 */
export function composeBricks(site: SiteSpec, bricks: Iterable<InstantiatedBrick>, options: ComposeOptions = {}): ScenarioSpec {
  const list = brickList(bricks, 'Cannot compose the site');
  try {
    return composeScenario(site, options);
  } catch (e) {
    if (!(e instanceof ComposeError)) throw e;
    const missing = missingNodes(site, list, 'Cannot compose the site');
    if (!missing.length) throw e;
    // Every other problem too: only compose's own line for a missing node gives way to the brick's.
    const gone = new Set(missing.map((m) => `"/${m.node}" names a node the composed site does not have`));
    const rest = e.issues.filter((i) => ![...gone].some((g) => i.message.startsWith(g)));
    throw new LibraryError([...missing.map((m) => m.issue), ...rest], 'Cannot compose the site');
  }
}
