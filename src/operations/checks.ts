import type { LoadSpec, ScenarioSpec } from '../scenario/spec.js';
import { type StaticCheck, reachableCheck, staticChecks } from '../scenario/static-checks.js';
import type { AppointmentSpec } from './spec.js';
import { assertOperations } from './validate.js';

/**
 * The checks of `staticChecks`, with the operations taken into account: that
 * what booked trucks bring and what becomes of picked orders can get to where
 * it is sent. Nothing is run. Throws a ScenarioError if either file is invalid.
 */
export function operationsChecks(scenario: unknown, operations: unknown): StaticCheck[] {
  const ops = assertOperations(operations, scenario);
  const spec = scenario as ScenarioSpec;
  const more: { owner: string; entry: string; load: LoadSpec }[] = [];
  const docks = new Map(spec.nodes.flatMap((n) => (n.type === 'dock' ? [[n.id, n] as const] : [])));
  const trucks = (at: string, list: readonly AppointmentSpec[] | undefined, doors: readonly string[]) =>
    (list ?? []).forEach((a, i) => {
      if (!a.load?.dest || a.direction === 'outbound') return;
      for (const id of a.doors ?? doors) {
        const entry = docks.get(id)?.output;
        if (entry !== undefined) more.push({ owner: `${a.id ?? `${at}/${i + 1}`}${doors.length > 1 ? ` at ${id}` : ''}`, entry, load: a.load });
      }
    });
  for (const [id, d] of Object.entries(ops.docks ?? {})) trucks(id, d.appointments, [id]);
  for (const y of ops.yards ?? []) trucks(y.id, y.appointments, y.doors);
  for (const a of ops.pickAreas ?? []) if (a.load?.dest && a.output !== undefined) more.push({ owner: a.id, entry: a.output, load: a.load });
  return staticChecks(spec).map((c) => (c.name === 'reachable' ? reachableCheck(spec, more) : c));
}
