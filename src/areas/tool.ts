// The area_status tool, shared by the MCP server (bin/mcp-tools.mjs) and an
// in-page assistant: an areas file (openflow3d/areas) and the figure messages
// a feed sent, in; each area's status and figures at a time, out: value,
// status against the thresholds, how old, and out of date or not. No DOM.
import { type AreasFile, validateAreas } from './areas.js';
import { LiveAreas } from './live.js';

export interface AreaStatusArgs {
  /** Site time to report at. Default the latest value's time. */
  now?: number;
  /** Only this area. */
  area?: string;
}

export const AREA_STATUS_TOOL = {
  name: 'area_status',
  description:
    "How each area of the site is doing, from an areas file (polygons with figures such as OEE, scrap, yield or counts, each with good and bad thresholds; openflow3d/areas) and the figure messages a feed sent ({ areaFigures: 1, source, values: [{ area, figure, t, value }] }): per area, its worst status (good, warning, bad, or none) and each figure's latest value, status, how many seconds old it is, and whether it is out of date. Messages that are refused (duplicates, out of order, malformed) are counted with their reasons. `now` is the site time to report at (default the latest value's); `area` asks about one area. The figures come only from the messages given.",
  parameters: {
    type: 'object' as const,
    properties: {
      now: { type: 'number', description: "Site time (seconds) to report at. Default the latest value's time." },
      area: { type: 'string', description: 'Id of one area to report on. Default all.' },
    },
  },
};

const KEYS = ['now', 'area'];

export function checkAreaStatusArgs(args: unknown): AreaStatusArgs {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new TypeError('area_status: arguments must be an object');
  const a = args as Record<string, unknown>;
  for (const k of Object.keys(a)) if (!KEYS.includes(k)) throw new RangeError(`area_status: unknown argument "${k}" (it takes ${KEYS.join(', ')})`);
  if (a.now !== undefined && !(typeof a.now === 'number' && Number.isFinite(a.now))) throw new TypeError('area_status: now must be a number of seconds');
  if (a.area !== undefined && (typeof a.area !== 'string' || !a.area)) throw new TypeError('area_status: area must be an area id');
  return a as AreaStatusArgs;
}

/** The answer. `messages` is the feed's messages in the order they came (at most 1000). */
export function areaStatusAnswer(args: unknown, files: { areas: unknown; messages?: readonly unknown[] }) {
  const a = checkAreaStatusArgs(args);
  const problems = validateAreas(files.areas);
  if (problems.length) throw new Error(`The areas file has problems:\n${problems.slice(0, 20).map((p) => `${p.path}: ${p.message}`).join('\n')}`);
  const file = files.areas as AreasFile;
  if (a.area !== undefined && !file.list.some((x) => x.id === a.area)) throw new RangeError(`area_status: no area "${a.area}" (the file has ${file.list.map((x) => x.id).join(', ')})`);
  const messages = files.messages ?? [];
  if (messages.length > 1000) throw new RangeError('area_status: at most 1000 messages');
  const live = new LiveAreas(file);
  const refused = new Map<string, number>();
  let applied = 0;
  for (const m of messages) {
    const r = live.apply(m);
    if (r.result === 'applied') applied += r.applied;
    else refused.set(`${r.result}${r.reason ? `: ${r.reason}` : ''}`, (refused.get(`${r.result}${r.reason ? `: ${r.reason}` : ''}`) ?? 0) + 1);
  }
  const now = a.now ?? live.now;
  const figs = live.figures(now);
  return {
    // null with no values and no `now` given.
    now: Number.isFinite(now) ? now : null,
    valuesApplied: applied,
    ...(refused.size && { refused: [...refused].map(([reason, count]) => ({ reason, count })) }),
    areas: file.list
      .filter((x) => a.area === undefined || x.id === a.area)
      .map((x) => ({
        area: x.id,
        ...(x.name && { name: x.name }),
        status: live.areaStatus(x.id, now),
        figures: figs
          .filter((f) => f.area === x.id)
          .map((f) => ({ figure: f.figure, label: f.label, ...(f.unit && { unit: f.unit }), value: f.value ?? null, status: f.stale ? 'out of date' : f.status, ...(f.age !== undefined && { ageSeconds: Math.round(f.age) }) })),
      })),
  };
}
