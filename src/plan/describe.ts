// describePlan: a short text of the plan at time t for screen readers. Deterministic: no locale, no clock.
import { PLAN_STATES, type PlanTrack, liveNodes, nearestSample } from './track.js';

/** 12345 → "12,345", the same everywhere (no locale). */
const count = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ',');

/** Seconds as h:mm:ss. */
const clock = (t: number): string => {
  const s = Math.max(0, Math.round(t));
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
};

const list = (ids: string[], most = 4): string => (ids.length > most ? `${ids.slice(0, most).join(', ')} and ${ids.length - most} more` : ids.join(', '));

/**
 * One or two sentences on the plan at time `t` (the nearest sample): loads in the system, which equipment is busy,
 * blocked or down, and loads that left the system since the recording began, with the hourly rate.
 */
export function describePlan(track: PlanTrack, t: number): string {
  if (!track || track.planTrack !== 1) throw new TypeError('describePlan: track must be a PlanTrack (from recordPlan or decodePlanTrack)');
  if (typeof t !== 'number' || t !== t) throw new RangeError(`describePlan: t must be a time in seconds, got ${String(t)}`);
  const k = nearestSample(track, t);
  const time = track.from + k * track.sampleEvery;
  const inSystem = track.offsets[k + 1]! - track.offsets[k]!;
  const live = liveNodes(track);
  const by: Record<string, string[]> = { idle: [], busy: [], blocked: [], down: [] };
  live.forEach((n, i) => by[PLAN_STATES[track.states[k * live.length + i]!]!]!.push(n.id));
  const parts = [`${count(inSystem)} ${inSystem === 1 ? 'load' : 'loads'} in the system`];
  if (live.length) parts.push(`${by.busy!.length} of ${live.length} equipment busy${by.busy!.length ? ` (${list(by.busy!)})` : ''}`);
  if (by.blocked!.length) parts.push(`${list(by.blocked!)} blocked`);
  if (by.down!.length) parts.push(`${list(by.down!)} down`);
  const name = track.name ? `${track.name}, ` : '';
  let text = `${name}${clock(time)}: ${parts.join('; ')}.`;
  const done = track.done[k]! - track.done[0]!;
  const span = time - track.from;
  if (span > 0) text += done ? ` ${count(done)} ${done === 1 ? 'load' : 'loads'} left the system since ${clock(track.from)}, about ${count((done * 3600) / span)} an hour.` : ` No loads left the system since ${clock(track.from)}.`;
  else text += ` ${count(track.done[k]!)} ${track.done[k] === 1 ? 'load' : 'loads'} left the system before this.`;
  return text;
}
