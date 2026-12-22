// Grades a submitted scenario for one benchmark task, for test/agents-bench.test.ts to run in a
// child process (test/helpers/child.ts): grading runs the scenario, seconds of work under load.
import { TASKS } from '../../../bench/agents/tasks.js';
import { grade } from '../../../bench/agents/grade.js';

export function gradeTask(id: string, submitted: unknown, gaveUp: string | null) {
  const t = TASKS.find((x) => x.id === id);
  if (!t) throw new Error(`no task ${id}`);
  return grade(t, submitted, gaveUp);
}

/** Grade several [task id, scenario] pairs, in order. */
export function gradeMany(list: [string, unknown][]) {
  return list.map(([id, s]) => gradeTask(id, s, null));
}
