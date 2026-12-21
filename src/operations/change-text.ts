// Changes and times in words, for the CLI and the screens: no simulation here,
// so a screen that shows them doesn't take the engine with it.
import type { Change } from './try-changes.js';

/** Hours and minutes of simulated time, 13:05; past 24 for the next day. */
export const clock = (t: number): string => {
  const m = Math.round(Math.max(0, t) / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
};

/** "12 min", of a length of time in seconds. */
export const minutes = (s: number): string => `${Math.round(Math.abs(s) / 60)} min`;

/** A change in words, for the CLI and the screens. */
export function describeChange(c: Change): string {
  if ('add' in c) return `${c.count ?? 1} more in ${c.add}${c.from !== undefined ? ` from ${clock(c.from)}` : ''}${c.to !== undefined ? ` to ${clock(c.to)}` : ''}`;
  if ('out' in c) return `${c.out} out of use`;
  if ('shift' in c) return `the shifts of ${c.shift} ${minutes(c.by)} ${c.by < 0 ? "earlier" : "later"}`;
  if ('hours' in c) return `other hours for ${c.hours}`;
  const t = c as { truck: string; at?: number; leaveBy?: number; doors?: string[]; cancel?: boolean; delay?: number; arrives?: number };
  if (t.cancel) return `take ${t.truck} off the list`;
  if (t.delay !== undefined) return `${t.truck} ${minutes(t.delay)} late`;
  if (t.arrives !== undefined) return `${t.truck} comes at ${clock(t.arrives)}`;
  const parts = [t.at !== undefined && `for ${clock(t.at)}`, t.leaveBy !== undefined && `to leave by ${clock(t.leaveBy)}`, t.doors !== undefined && `at ${t.doors.join(' or ')}`].filter(Boolean);
  return `book ${t.truck} ${parts.join(', ')}`;
}
