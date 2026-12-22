// Regrade saved scenarios under the current tasks and sanity checks, offline
// (no model, no key):
//
//   npx tsx bench/agents/regrade.ts test/fixtures/agents-bench/round1
//   npx tsx bench/agents/regrade.ts some/S-two-pickers-2.json --was test/fixtures/agents-bench/round1/outcomes.json
//
// Each file is a submitted scenario named `<model>-<task id>-<try>.json` (for
// example `S-mm1-time-in-system-2.json`); a folder means every such file in it.
// Prints a markdown table: the outcome now and why, with the outcome it had
// before when `--was` names a JSON file of { "<file name>": "<outcome>" }.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { grade, type Grade } from './grade.js';
import { TASKS } from './tasks.js';
import type { Task } from './types.js';

/** The task a saved scenario's file name names, and its try: `<model>-<task id>-<try>.json`. */
export function taskOfFile(file: string): { model: string; task: Task; attempt: number } | null {
  const m = /^([A-Za-z0-9]+)-(.+)-(\d+)\.json$/.exec(basename(file));
  if (!m) return null;
  const task = TASKS.find((t) => t.id === m[2]);
  return task ? { model: m[1]!, task, attempt: Number(m[3]) } : null;
}

/** Grade one saved scenario under its task. */
export function regradeFile(file: string): { file: string; task: string; grade: Grade } {
  const named = taskOfFile(file);
  if (!named) throw new Error(`${file}: name it <model>-<task id>-<try>.json with a known task id`);
  const spec: unknown = JSON.parse(readFileSync(file, 'utf8'));
  return { file: basename(file), task: named.task.id, grade: grade(named.task, spec, null) };
}

function main(argv: string[]): void {
  let was: Record<string, string> = {};
  const files: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--was') was = JSON.parse(readFileSync(argv[++i]!, 'utf8')) as Record<string, string>;
    else if (statSync(a).isDirectory()) files.push(...readdirSync(a).filter((f) => taskOfFile(f)).sort().map((f) => join(a, f)));
    else files.push(a);
  }
  if (!files.length) throw new Error('usage: regrade.ts <file.json|folder>… [--was outcomes.json]');
  const rows: string[] = ['| Scenario | Task | Before | Now | Why |', '|---|---|---|---|---|'];
  const tally: Record<string, number> = {};
  for (const f of files) {
    const r = regradeFile(f);
    tally[r.grade.outcome] = (tally[r.grade.outcome] ?? 0) + 1;
    const why = r.grade.reason.replace(/\|/g, '/').slice(0, 220);
    rows.push(`| ${r.file} | ${r.task} | ${was[r.file] ?? '–'} | ${r.grade.outcome} | ${why} |`);
  }
  console.log(rows.join('\n'));
  console.log(`\n${Object.entries(tally).map(([k, v]) => `${k} ${v}`).join(', ')}`);
}

if (process.argv[1] && basename(process.argv[1]).startsWith('regrade')) main(process.argv.slice(2));
