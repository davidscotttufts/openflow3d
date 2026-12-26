/** The things of a scenario the fit tools compare with a model. */
import { buildPath } from '../scenario/build-path.js';
import type { PathSpec } from '../scenario/spec.js';
import { FIT_LIMITS, type FitItem, type FitVec3 } from './spec.js';

const isPoint = (v: unknown): v is FitVec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));

/**
 * A scenario's tracks, stations and storage as fit items: every `track` and
 * `sorter` with the points of its path (arcs as the short straight pieces the
 * engine uses), every `station` and `workstation` at its position, every
 * `aisle` (kind "storage") at its position, which is its foot on the floor.
 * Other nodes are left out. The scenario should have passed
 * `validateScenario`; a node without a usable path or position is skipped.
 */
export function scenarioItems(scenario: unknown): FitItem[] {
  const nodes = (scenario as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(nodes)) throw new TypeError('scenarioItems: scenario must be a scenario object with a nodes list');
  const out: FitItem[] = [];
  for (const raw of nodes) {
    const n = raw as { id?: unknown; type?: unknown; path?: unknown; position?: unknown } | null;
    if (!n || typeof n.id !== 'string' || !n.id || n.id.length > FIT_LIMITS.maxId) continue;
    if (n.type === 'track' || n.type === 'sorter') {
      let points: FitVec3[];
      try {
        points = buildPath(n.path as PathSpec).points.map((p) => [p.x, p.y, p.z] as FitVec3);
      } catch {
        continue;
      }
      if (points.length >= 2 && points.length <= FIT_LIMITS.maxPoints && points.every(isPoint)) out.push({ id: n.id, kind: 'track', points });
    } else if ((n.type === 'station' || n.type === 'workstation' || n.type === 'aisle') && isPoint(n.position)) {
      out.push({ id: n.id, kind: n.type === 'aisle' ? 'storage' : 'station', points: [[n.position[0], n.position[1], n.position[2]]] });
    }
    if (out.length >= FIT_LIMITS.maxItems) break;
  }
  return out;
}
