// A site of bricks as a whole: the nodes its bricks name through `node`
// parameters, checked against the site, and composing it.
import { closest } from '../assets/slots.js';
import { SEPARATOR, composeScenario, type ComposeOptions } from '../compose/compose.js';
import type { SiteSpec } from '../compose/spec.js';
import { ComposeError } from '../compose/error.js';
import { ownIds } from '../compose/transform.js';
import { nodeKind } from '../scenario/kinds.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { LibraryError, show } from './brick.js';
import type { InstantiatedBrick, LibraryIssue } from './spec.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Every id a part's own nodes bring, and those of the fragments it places, as composing names them. */
function idsOf(part: Obj, fragments: Obj, prefix: string, out: Set<string>, depth: number): void {
  for (const n of Array.isArray(part.nodes) ? part.nodes : []) {
    if (!isObj(n)) continue;
    for (const { id } of ownIds(n, '')) out.add(prefix + id);
    if (n.type === 'workstation' && typeof n.id === 'string') for (const port of ['source', 'order']) out.add(`${prefix}${n.id}.${port}`);
    // The ids a registered kind of node brings (openflow3d/equipment-extra), as the scenario's checks know them.
    if (typeof n.type === 'string' && typeof n.id === 'string') {
      try {
        for (const [id] of nodeKind(n.type)?.ids?.(n as never) ?? []) out.add(prefix + id);
      } catch {
        // a node its kind cannot read: the scenario's checks say what is wrong with it
      }
    }
  }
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
  if (!isObj(site) || site.compose !== 1 || site.kind !== 'site') throw new LibraryError([{ path: 'site', message: 'must be a compose site: { "compose": 1, "kind": "site" }' }], 'Cannot check the site');
  const s = site as unknown as Obj;
  const fragments = isObj(s.fragments) ? s.fragments : {};
  const byName = new Map<string, InstantiatedBrick>();
  for (const b of bricks) byName.set(b.fragmentName, b);
  const ids = new Set<string>();
  idsOf(s, fragments, '', ids, 0);
  const uses = (Array.isArray(s.use) ? s.use : []) as unknown[];
  const out: LibraryIssue[] = [];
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
          path: `use[${i}]`,
          message: `${who} names ${show(ref.node)}, which is a placed brick, not a node: say which of its nodes${inside.length ? ` (${inside.slice(0, 8).map((x) => `"${x}"`).join(', ')}${inside.length > 8 ? ', …' : ''})` : ''}`,
        });
        continue;
      }
      const near = ref.node.length <= 60 ? closest(ref.node, [...ids]) : undefined;
      out.push({ path: `use[${i}]`, message: `${who} names the node ${show(ref.node)}, which the site does not have${near ? ` (did you mean "${near}"?)` : ''}` });
    }
  });
  return out;
}

/**
 * The scenario of a site built from bricks: `composeScenario`, with a
 * missing node reported as the brick's. When the site does not compose and
 * `nodeRefIssues` finds a node its bricks name that is not there, it throws
 * a `LibraryError` listing each one with its brick, parameter and id;
 * anything else wrong with the site is `composeScenario`'s `ComposeError`.
 * The scenario's own checks decide: a site that composes is never refused
 * here.
 *
 * A site of bricks is a plain compose site, so `composeScenario` alone, the
 * CLI and the MCP tool compose it too: a missing node is then reported as an
 * unknown node of the scenario, with the fragment it came from in place of
 * the brick and the parameter.
 */
export function composeBricks(site: SiteSpec, bricks: Iterable<InstantiatedBrick>, options: ComposeOptions = {}): ScenarioSpec {
  try {
    return composeScenario(site, options);
  } catch (e) {
    if (!(e instanceof ComposeError)) throw e;
    const issues = nodeRefIssues(site, bricks);
    if (issues.length) throw new LibraryError(issues, 'Cannot compose the site');
    throw e;
  }
}
