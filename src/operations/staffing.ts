import { assertKnownKeys } from '../core/keys.js';
import type { PairedDifference } from '../scenario/replicate.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { type Change, applyChanges, tryChanges } from './try-changes.js';
import { assertOperations } from './validate.js';
import { type WorkTeam, workByHour } from './work-by-hour.js';

/** A person's working hours. Times are seconds of the day. */
export interface StaffMember {
  /** As `tryChanges` names them: "pickers/person/0". */
  id: string;
  /** [start, end]; one that ends before it starts runs past midnight. Someone always there has [[0, 86400]]. */
  shifts: [number, number][];
  /** True if they have hours of their own, and not the crew's. */
  own: boolean;
  /** Times they aren't there on top of that, in seconds of simulated time. */
  away: { from: number; to?: number; reason?: string }[];
}

export interface StaffCrew {
  id: string;
  people: StaffMember[];
}

/** Who works when, of every crew, with some changes made. */
export function staffing(scenario: unknown, operations: unknown, changes: readonly Change[] = []): StaffCrew[] {
  const { scenario: s, operations: o } = applyChanges(scenario, operations, changes);
  return s.nodes.flatMap((n) => {
    if (n.type !== 'crew') return [];
    const more = o.crews?.[n.id];
    return {
      id: n.id,
      people: Array.from({ length: n.size ?? 1 }, (_, i): StaffMember => {
        const own = more?.hours?.find((h) => h.person === i)?.shifts;
        return { id: `${n.id}/person/${i}`, shifts: own ?? n.shifts ?? [[0, 86400]], own: !!own, away: (more?.away ?? []).filter((a) => a.person === i).map(({ person: _, ...a }) => a) };
      }),
    };
  });
}

export interface StaffingResult {
  /** The site's figures as it is, with the changes, and the difference, as `tryChanges` gives them. */
  differences: PairedDifference[];
  /** Work needed and possible by the hour, as it is and with the changes, of every crew. */
  before: WorkTeam[];
  after: WorkTeam[];
}

export interface CompareStaffingOptions {
  /** Pairs of runs, one for each. Default 1 to 5. */
  seeds?: readonly number[];
}

/** What changes in who works when would do: the figures of `tryChanges`, and the work of every crew by the hour of `workByHour`. */
export function compareStaffing(scenario: unknown, operations: unknown, changes: readonly Change[], opts: CompareStaffingOptions = {}): StaffingResult {
  assertKnownKeys(opts, ['seeds'], 'compareStaffing');
  const seeds = opts.seeds ?? [1, 2, 3, 4, 5];
  assertOperations(operations, scenario);
  const crews = new Set((scenario as ScenarioSpec).nodes.flatMap((n) => (n.type === 'crew' ? [n.id] : [])));
  const teams = (s: unknown, o: unknown) => workByHour(s, o, { seeds }).teams.filter((t) => crews.has(t.id));
  const { differences } = tryChanges(scenario, operations, [{ name: 'changed', changes: [...changes] }], { seeds }).results[0]!;
  const changed = applyChanges(scenario, operations, changes);
  return { differences, before: teams(scenario, operations), after: teams(changed.scenario, changed.operations) };
}

/** What the worker script is asked and answers. */
export interface StaffingRequest {
  staffing: number;
  scenario: unknown;
  operations: unknown;
  changes: readonly Change[];
  seeds?: readonly number[];
}
export type StaffingReply = { staffing: number; result: StaffingResult } | { staffing: number; error: string };

/** Answer one request: what the worker script does. Undefined for any other message. */
export function handleStaffing(m: unknown): StaffingReply | undefined {
  const r = m as StaffingRequest;
  if (!r || typeof r !== 'object' || typeof r.staffing !== 'number') return undefined;
  try {
    return { staffing: r.staffing, result: compareStaffing(r.scenario, r.operations, r.changes, { seeds: r.seeds }) };
  } catch (e) {
    return { staffing: r.staffing, error: e instanceof Error ? e.message : String(e) };
  }
}

/** The part of a Worker that is used. */
export interface StaffingWorker {
  postMessage(m: unknown): void;
  addEventListener(type: 'message' | 'error', fn: (e: { data?: unknown; message?: string }) => void): void;
  terminate(): void;
}

/**
 * `compareStaffing` in a worker, so that the page stays free. `make` starts a
 * worker whose script imports `openflow3d/operations/worker`. A new comparison
 * ends the one under way, which then gives undefined.
 */
export function staffingInWorker(make: () => StaffingWorker, opts: CompareStaffingOptions = {}): { compare(scenario: unknown, operations: unknown, changes: readonly Change[]): Promise<StaffingResult | undefined>; dispose(): void } {
  let worker: StaffingWorker | undefined;
  let count = 0;
  /** Ends the comparison under way. */
  let drop: (() => void) | undefined;
  let waiting: { id: number; resolve: (r: StaffingResult) => void; reject: (e: Error) => void } | undefined;
  const stop = () => {
    worker?.terminate();
    worker = undefined;
    drop?.();
    drop = undefined;
  };
  return {
    compare(scenario, operations, changes) {
      // It can't be interrupted, only ended.
      if (drop) stop();
      const id = ++count;
      const fresh = !worker;
      const w = (worker ??= make());
      return new Promise((resolve, reject) => {
        drop = () => resolve(undefined);
        waiting = { id, resolve, reject };
        if (fresh) {
          w.addEventListener('message', (e) => {
            const r = e.data as StaffingReply;
            if (w !== worker || !waiting || r?.staffing !== waiting.id) return;
            drop = undefined;
            if ('error' in r) waiting.reject(new Error(r.error));
            else waiting.resolve(r.result);
          });
          w.addEventListener('error', (e) => {
            if (w !== worker) return;
            const to = waiting;
            drop = undefined;
            stop();
            to?.reject(new Error(`staffingInWorker: the worker failed: ${e.message ?? 'no reason given'}`));
          });
        }
        w.postMessage({ staffing: id, scenario, operations, changes, seeds: opts.seeds } satisfies StaffingRequest);
      });
    },
    dispose: stop,
  };
}
