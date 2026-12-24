// The tracks_summary tool, shared by the MCP server (bin/mcp-tools.mjs) and an
// in-page assistant: one definition and one answer. A recorded tracks file
// (openflow3d/tracks) in; distance, moving and still time per tag and kind,
// the recording's gaps, jumps and silent tags, and optionally the time spent
// in each area of an areas file. No DOM and no three.js.
import { timeInAreas } from '../areas/time.js';
import { type AreasFile, validateAreas } from '../areas/areas.js';
import { trackMovement, type TagMovement } from './analysis.js';
import { recordingSpan, trackIssues, type TracksRecording, validateRecording } from './recording.js';
import { TAG_KINDS, type TagKind } from './tags.js';

export interface TracksSummaryArgs {
  from?: number;
  to?: number;
  kind?: TagKind;
  team?: string;
  /** Most tags, issues and areas listed. Default 20. */
  top?: number;
}

export const TRACKS_SUMMARY_TOOL = {
  name: 'tracks_summary',
  description:
    "What really happened on the floor, from a recorded tracks file (people, forklifts, vehicles and robots as a location system reported them, openflow3d/tracks): per tag and per kind, the metres moved and the minutes moving, still and unseen in a window (`from`, `to` in the recording's seconds); the recording's problems (gaps longer than 10 s, jumps faster than the kind can move, tags that went silent); and, with an areas file, the tag-minutes and entries in each area. Filter with `kind` (person, forklift, vehicle, robot, asset) or `team`. The figures come only from the recording given, not from a real site.",
  parameters: {
    type: 'object' as const,
    properties: {
      from: { type: 'number', description: "Start of the window, in the recording's seconds. Default its first position." },
      to: { type: 'number', description: "End of the window, in the recording's seconds. Default its last position." },
      kind: { type: 'string', enum: [...TAG_KINDS], description: 'Only tags of this kind (from the tag map).' },
      team: { type: 'string', description: 'Only tags of this team (from the tag map).' },
      top: { type: 'integer', minimum: 1, maximum: 200, description: 'Most tags, issues and areas listed. Default 20.' },
    },
  },
};

const KEYS = ['from', 'to', 'kind', 'team', 'top'];

/** Check the tool's arguments; throws an Error naming the argument. */
export function checkTracksSummaryArgs(args: unknown): TracksSummaryArgs {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new TypeError('tracks_summary: arguments must be an object');
  const a = args as Record<string, unknown>;
  for (const k of Object.keys(a)) if (!KEYS.includes(k)) throw new RangeError(`tracks_summary: unknown argument "${k}" (it takes ${KEYS.join(', ')})`);
  for (const k of ['from', 'to']) if (a[k] !== undefined && !(typeof a[k] === 'number' && Number.isFinite(a[k]))) throw new TypeError(`tracks_summary: ${k} must be a number of seconds`);
  if (a.from !== undefined && a.to !== undefined && (a.to as number) <= (a.from as number)) throw new RangeError('tracks_summary: to must be after from');
  if (a.kind !== undefined && !TAG_KINDS.includes(a.kind as TagKind)) throw new RangeError(`tracks_summary: kind must be one of ${TAG_KINDS.join(', ')}`);
  if (a.team !== undefined && (typeof a.team !== 'string' || !a.team)) throw new TypeError('tracks_summary: team must be a team name');
  if (a.top !== undefined && !(Number.isInteger(a.top) && (a.top as number) >= 1 && (a.top as number) <= 200)) throw new RangeError('tracks_summary: top must be a whole number from 1 to 200');
  return a as TracksSummaryArgs;
}

const r1 = (x: number) => Math.round(x * 10) / 10;
const min = (s: number) => r1(s / 60);

/** The answer: an object a model can read. Throws an Error listing the recording's or areas file's problems. */
export function tracksSummaryAnswer(args: unknown, files: { recording: unknown; areas?: unknown }) {
  const a = checkTracksSummaryArgs(args);
  const problems = validateRecording(files.recording);
  if (problems.length) throw new Error(`The tracks recording has problems:\n${problems.slice(0, 20).map((p) => `${p.path}: ${p.message}`).join('\n')}`);
  const rec = files.recording as TracksRecording;
  if (files.areas !== undefined) {
    const ap = validateAreas(files.areas);
    if (ap.length) throw new Error(`The areas file has problems:\n${ap.slice(0, 20).map((p) => `${p.path}: ${p.message}`).join('\n')}`);
  }
  const [first, last] = recordingSpan(rec);
  const from = a.from ?? first;
  const to = a.to ?? last;
  if (from > last || to < first) throw new RangeError(`tracks_summary: the window ${from}–${to} s is outside the recording (${first}–${last} s)`);
  const top = a.top ?? 20;
  const f = { from, to, ...(a.kind && { kind: a.kind }), ...(a.team && { team: a.team }) };
  const moves = trackMovement(rec, f);
  const row = (m: TagMovement) => ({ tag: m.tag, ...(rec.tagMap?.tags[m.tag]?.name && { name: rec.tagMap.tags[m.tag]!.name }), ...(m.kind && { kind: m.kind }), ...(m.team && { team: m.team }), metres: Math.round(m.metres), movingMin: min(m.moving), stillMin: min(m.still), unseenMin: min(m.unseen), movingShare: Math.round(m.movingShare * 100) / 100 });
  const byKind = new Map<string, { tags: number; metres: number; moving: number; still: number }>();
  for (const m of moves) {
    const k = m.kind ?? 'unknown';
    const s = byKind.get(k) ?? { tags: 0, metres: 0, moving: 0, still: 0 };
    s.tags++;
    s.metres += m.metres;
    s.moving += m.moving;
    s.still += m.still;
    byKind.set(k, s);
  }
  const wanted = new Set(moves.map((m) => m.tag));
  const issues = trackIssues(rec).filter((i) => wanted.has(i.tag) && i.t <= to && i.t + (i.kind === 'jump' ? 0 : i.value) >= from);
  const areas = files.areas === undefined ? undefined : timeInAreas(rec, files.areas as AreasFile, f);
  const names = new Map((files.areas as AreasFile | undefined)?.list.map((x) => [x.id, x.name ?? x.id]) ?? []);
  return {
    window: { from, to, recording: { from: first, to: last } },
    tags: moves.length,
    byKind: [...byKind].map(([kind, s]) => ({ kind, tags: s.tags, metres: Math.round(s.metres), metresPerTag: Math.round(s.metres / s.tags), movingShare: s.moving + s.still > 0 ? Math.round((s.moving / (s.moving + s.still)) * 100) / 100 : null })),
    mostMoved: [...moves].sort((x, y) => y.metres - x.metres).slice(0, top).map(row),
    ...(moves.length > top && { tagsLeftOut: moves.length - top }),
    issues: issues.slice(0, top).map((i) => ({ kind: i.kind, tag: i.tag, t: r1(i.t), text: i.text })),
    issueCount: issues.length,
    ...(areas && { areas: areas.slice(0, top).map((x) => ({ area: x.area, name: names.get(x.area), tagMinutes: min(x.seconds), entries: x.entries, tags: Object.keys(x.byTag).length })) }),
  };
}
