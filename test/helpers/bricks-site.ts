// A compose site built from two invented bricks with openflow3d/library: an infeed whose
// loads are bound for a node of the other brick. For the tests that compose it without the
// library: plain composeScenario, the CLI and the MCP tool.
import type { SiteSpec } from '../../src/compose/index.js';
import { applyPlacement, instantiateBrick, place, placeAt, type Brick, type BrickParam, type PlacedBrick } from '../../src/library/index.js';

const tolerance = { distance: 0.01, angle: 1 };
const belt = (extra: Record<string, unknown> = {}) => ({ type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 2 }] }, speed: 1, ...extra });

const feed: Brick = {
  id: 'feed',
  version: '1.0.0',
  title: 'Infeed',
  params: { type: 'object', properties: { dest: { type: 'node' as BrickParam['type'] } }, required: ['dest'] },
  fragment: { compose: 1, kind: 'fragment', nodes: [{ type: 'source', id: 'arrivals', output: 'belt', rate: 120, load: { dest: 'a-node' } }, belt()] } as never,
  bind: [{ node: 'arrivals', pointer: '/load/dest', param: 'dest' }],
  ports: [{ id: 'out', kind: 'flow-out', key: 'belt', position: [2, 0.8, 0], heading: 0, tolerance, track: 'belt' }],
  models: [],
};
const end: Brick = {
  id: 'end',
  version: '1.0.0',
  title: 'Outfeed',
  params: { type: 'object', properties: {} },
  fragment: { compose: 1, kind: 'fragment', nodes: [belt({ exits: ['done'] }), { type: 'sink', id: 'done', position: [2.6, 0.8, 0] }] } as never,
  ports: [{ id: 'in', kind: 'flow-in', key: 'belt', position: [0, 0.8, 0], heading: 0, tolerance, track: 'belt' }],
  models: [],
};

/** The site: the infeed placed as "feed", the outfeed as "end", joined; the infeed's loads bound for `dest`. */
export function bricksSite(dest: string): SiteSpec {
  const first: PlacedBrick = { instance: 'feed', brick: instantiateBrick(feed, { dest }), at: [0, 0, 0], rotate: 0 };
  const site = applyPlacement({ compose: 1, kind: 'site', name: 'Two bricks', seed: 3 }, placeAt(first, first));
  return applyPlacement(site, place(first, 'out', { instance: 'end', brick: instantiateBrick(end) }, 'in'));
}
