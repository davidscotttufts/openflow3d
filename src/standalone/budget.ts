// The work budget of a scene a page did not choose: a scene link (view.html)
// or a tool result (the MCP App view). Estimated from the scenario alone,
// before anything is built. Kept apart from link.ts so pages that only need
// the estimate (mount.ts paces its frames by it) don't carry the link codec.
import { mean } from '../core/dist.js';

/**
 * The most work a scene from a link may ask of the page that opens it. A link
 * is a few kilobytes anyone can send, and a valid scenario that size can ask
 * for gigabytes or hours (200 aisles of 200 × 5000, a 30-day warm-up at
 * dt 0.001), so the viewer refuses scenes over these caps before building
 * anything, and `encodeSceneLink` refuses to make such links. Bigger scenes
 * belong in a page of their own (`openflow3d build`, or the MCP tool
 * build_scene_page), opened by someone who chose to.
 */
export const LINK_BUDGET = {
  /** Storage slots over every aisle (levels × 2 sides × bays × depth). */
  maxSlots: 1_000_000,
  /** Loads in the system at the start (aisle `fill`). */
  maxLoads: 50_000,
  /** Things that move or work: vehicles, people, sorter carriers, shuttles, lifts, and the nodes themselves. */
  maxEntities: 5_000,
  /** Simulation steps before the first frame (warmup ÷ dt). */
  maxWarmupSteps: 1_000_000,
  /**
   * Work of the warm-up: steps × entities. A step costs about 0.03 to 0.7 µs
   * per entity (measured), so this is at most about 20 s, done in slices with
   * a progress line while the page stays live.
   */
  maxWarmupWork: 30_000_000,
  /** Work of one simulated second: entities ÷ dt. At 10× (the default speed) a frame stays under about 0.15 s. */
  maxWorkPerSecond: 200_000,
  /** Loads made per simulated hour by sources, docks and orders. */
  maxArrivalsPerHour: 200_000,
};

/** What a scenario asks of the page that shows it, by the measures of LINK_BUDGET. */
export interface SceneWork {
  slots: number;
  loads: number;
  entities: number;
  warmupSteps: number;
  warmupWork: number;
  workPerSecond: number;
  arrivalsPerHour: number;
}

const num = (v: unknown, dflt: number): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : dflt);
const perHour = (rate: unknown): number => (Array.isArray(rate) ? rate.reduce((m: number, r) => Math.max(m, num(Array.isArray(r) ? r[1] : 0, 0)), 0) : num(rate, 0));
const fromInterval = (d: unknown): number => {
  let m = NaN;
  try {
    m = mean(d as never);
  } catch {
    // not a distribution: the validator says so
  }
  return Number.isFinite(m) && m > 0 ? 3600 / m : 0;
};
/** A sorter path's length, roughly (straights, arcs, climbs; `to` segments as the straight line). */
function pathLength(path: unknown): number {
  const p = path as { start?: unknown; segments?: unknown } | null;
  let len = 0;
  let at = Array.isArray(p?.start) ? (p.start as number[]) : [0, 0, 0];
  for (const s of Array.isArray(p?.segments) ? (p.segments as Record<string, unknown>[]) : []) {
    if (!s || typeof s !== 'object') continue;
    if ('straight' in s) len += num(s.straight, 0);
    else if ('arc' in s && Array.isArray(s.arc)) len += (num(s.arc[0], 0) * Math.abs(Number(s.arc[1]) || 0) * Math.PI) / 180;
    else if ('climb' in s && Array.isArray(s.climb)) len += num(s.climb[0], 0);
    else if ('to' in s && Array.isArray(s.to)) {
      const to = s.to as number[];
      len += Math.hypot(...to.map((v, i) => (Number(v) || 0) - (Number(at[i]) || 0)));
      at = to;
    }
  }
  return len;
}

/** The objects in a list of a file that may not have been checked. */
const objects = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

/**
 * Estimate the work a scenario (and its operations file) asks of a page, from
 * the files alone (nothing is built). Meant for files that passed
 * validateScenario and validateOperations; anything else is read with its
 * defaults.
 */
export function sceneWork(scenario: object, operations?: object): SceneWork {
  const sc = scenario as Record<string, unknown>;
  const nodes = Array.isArray(sc.nodes) ? (sc.nodes as Record<string, unknown>[]) : [];
  let slots = 0;
  let loads = 0;
  let entities = nodes.length;
  let arrivalsPerHour = 0;
  for (const n of nodes) {
    if (!n || typeof n !== 'object') continue;
    switch (n.type) {
      case 'aisle': {
        const levels = num(n.levels, 8);
        const s = levels * 2 * num(n.bays, 20) * num(n.depth, 1);
        slots += s;
        entities += levels + num(n.lifts, 1);
        const fill = n.fill as { count?: unknown; share?: unknown } | undefined;
        if (fill && typeof fill === 'object') loads += Math.min(s, num(fill.count, 0) + num(fill.share, 0) * s);
        break;
      }
      case 'fleet':
        entities += num(n.vehicles, 0);
        break;
      case 'crew':
        entities += num(n.size, 1);
        break;
      case 'sorter':
        entities += n.carriers !== undefined ? num(n.carriers, 0) : Math.floor(pathLength(n.path) / Math.max(0.01, num(n.pitch, 1)));
        break;
      case 'source':
        arrivalsPerHour += n.rate !== undefined ? perHour(n.rate) : fromInterval(n.interval);
        break;
      case 'dock':
        arrivalsPerHour += fromInterval(n.interval);
        break;
    }
  }
  for (const d of Array.isArray(sc.demand) ? (sc.demand as Record<string, unknown>[]) : []) if (d && typeof d === 'object') arrivalsPerHour += perHour(d.rate);
  const ops = (operations ?? {}) as Record<string, unknown>;
  for (const a of objects(ops.pickAreas)) {
    slots += num(a.aisles, 1) * 2 * num(a.bays, 1) * num(a.levels, 1);
    entities++;
  }
  for (const o of objects(ops.orders)) arrivalsPerHour += perHour(o.rate);
  for (const d of [...objects(ops.yards), ...objects(Object.values((ops.docks as object) ?? {}))]) arrivalsPerHour += fromInterval(d.interval);
  const dt = num(sc.dt, 0.02) || 0.02;
  const warmupSteps = Math.ceil(num(sc.warmup, 0) / dt);
  return { slots, loads, entities, warmupSteps, warmupWork: warmupSteps * entities, workPerSecond: entities / dt, arrivalsPerHour };
}

/**
 * Why a scenario is too much for a link (or, with `where`, another page that
 * did not choose it): one sentence that names the measure
 * and its cap and says where bigger scenes go), or null when it is within
 * LINK_BUDGET.
 */
export function overLinkBudget(scenario: object, where = 'from a link', operations?: object): string | null {
  const w = sceneWork(scenario, operations);
  const B = LINK_BUDGET;
  const fmt = (v: number) => (v >= 1e6 ? `${+(v / 1e6).toPrecision(3)} million` : String(Math.round(v)));
  const over: string[] = [];
  if (w.slots > B.maxSlots) over.push(`${fmt(w.slots)} storage slots (at most ${fmt(B.maxSlots)})`);
  if (w.loads > B.maxLoads) over.push(`${fmt(w.loads)} loads at the start (at most ${fmt(B.maxLoads)})`);
  if (w.entities > B.maxEntities) over.push(`${fmt(w.entities)} vehicles, people, carriers and other moving parts (at most ${fmt(B.maxEntities)})`);
  if (w.warmupSteps > B.maxWarmupSteps) over.push(`a warm-up of ${fmt(w.warmupSteps)} steps (at most ${fmt(B.maxWarmupSteps)}: warmup ÷ dt)`);
  else if (w.warmupWork > B.maxWarmupWork) over.push(`a warm-up of ${fmt(w.warmupWork)} entity-steps (at most ${fmt(B.maxWarmupWork)}: warmup ÷ dt × moving parts)`);
  if (w.workPerSecond > B.maxWorkPerSecond) over.push(`${fmt(w.workPerSecond)} entity-steps per simulated second (at most ${fmt(B.maxWorkPerSecond)}: moving parts ÷ dt)`);
  if (w.arrivalsPerHour > B.maxArrivalsPerHour) over.push(`${fmt(w.arrivalsPerHour)} arrivals an hour (at most ${fmt(B.maxArrivalsPerHour)})`);
  if (!over.length) return null;
  return `This scenario is too big to open ${where}: ${over.join('; ')}. Build it as a page of its own with \`openflow3d build\` (or the MCP tool build_scene_page) and open that instead.`;
}
