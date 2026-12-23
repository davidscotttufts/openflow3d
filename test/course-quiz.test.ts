// The training course (docs/course/) and its certification quiz: every answer
// in the key is worked out again here, from the engine for the figures and
// from the docs for the rest, so a change to the library that moves a figure
// fails this test instead of leaving a wrong key behind.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { replicateScenario, staticChecks, validateScenario } from '../src/scenario/index.js';
import { conservation } from '../src/ai/conservation.js';
import { proveScenario } from '../src/ai/proof.js';
import { sizeLine } from '../src/ai/sizing.js';
import { runSimulationTool } from '../src/assistant/tools.js';
import { breathe, runScenarioYielding } from './helpers/yielding.js';

const root: string = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const course = 'docs/course';

interface Edit {
  node: string;
  field: string;
  value: unknown;
}
interface Check {
  run?: string;
  validate?: string;
  reachable?: string;
  conservation?: string;
  replicate?: string;
  prove?: string;
  bottleneck?: string;
  size?: { demandPerHour: number; processTime: number };
  set?: Edit[];
  seed?: number;
  seeds?: number[];
  kpi?: string;
  counter?: string;
  read?: string;
}
interface Question {
  id: string;
  lesson: string;
  type: 'choice' | 'number';
  text: string;
  options?: string[];
  values?: string[];
  answer: number;
  tolerance?: number;
  why: string;
  check?: Check;
  evidence?: { file: string; text: string };
}
interface Quiz {
  quiz: 1;
  title: string;
  pass: number;
  about: string;
  questions: Question[];
}

const loadQuiz = (): Quiz => JSON.parse(read(`${course}/quiz.json`)) as Quiz;

/** A cookbook scenario with the question's edits applied. */
function scenario(name: string, set: Edit[] = []): any {
  const spec = JSON.parse(read(`docs/cookbook/${name}.json`));
  for (const e of set) {
    const node = spec.nodes.find((n: { id: string }) => n.id === e.node);
    if (!node) throw new Error(`no node "${e.node}" in ${name}.json`);
    node[e.field] = e.value;
  }
  return spec;
}

/** What the engine says the answer is: a number, or a string to match against the right option. */
async function computeAnswer(c: Check): Promise<number | string> {
  if (c.run) {
    const { sim, built } = await runScenarioYielding(scenario(c.run, c.set), c.seed !== undefined ? { seed: c.seed } : {});
    if (c.counter) return sim.metrics.count(c.counter);
    const k = built.kpis.find((x) => x.name === c.kpi);
    if (!k) throw new Error(`no KPI "${c.kpi}" in ${c.run}.json`);
    return k.value(sim);
  }
  if (c.validate) return validateScenario(scenario(c.validate, c.set))[0]?.message ?? 'Nothing: the file is valid';
  if (c.reachable) return staticChecks(scenario(c.reachable, c.set)).find((x) => x.name === 'reachable')!.status;
  if (c.conservation) {
    const { sim } = await runScenarioYielding(scenario(c.conservation, c.set));
    return conservation(sim)[c.read as 'created' | 'left' | 'inSystem'];
  }
  await breathe();
  if (c.replicate) {
    const r = replicateScenario(scenario(c.replicate, c.set), { seeds: c.seeds });
    return r.summary[r.kpis.indexOf(c.kpi!)]!.mean;
  }
  if (c.size) return sizeLine(c.size)[c.read as 'stations' | 'arithmetic'] ?? NaN;
  if (c.prove) {
    const p = proveScenario(scenario(c.prove, c.set), { seeds: c.seeds });
    return c.read === 'warned' ? p.checks.filter((x) => x.status !== 'pass').map((x) => x.name).join(', ') : p.verdict;
  }
  if (c.bottleneck) {
    const r = runSimulationTool('explain_bottleneck', { scenario: scenario(c.bottleneck, c.set), ...(c.seed !== undefined ? { seed: c.seed } : {}) }, { maxDuration: 86_400, maxRunMs: 60_000 }) as { busiest: { id: string }[] };
    return r.busiest[0]!.id;
  }
  throw new Error(`unknown check ${JSON.stringify(c)}`);
}

/** Whether the key's answer is what the engine computed. */
function keyMatches(q: Question, got: number | string): boolean {
  if (q.type === 'number') return typeof got === 'number' && Math.abs(got - q.answer) <= (q.tolerance ?? 0);
  return String(got) === (q.values ?? q.options!)[q.answer];
}

const squash = (s: string) => s.replace(/\s+/g, ' ');
const lessons = readdirSync(join(root, course)).filter((f) => /^\d\d-.*\.md$/.test(f)).sort();

describe('training course', () => {
  it('has 8 to 10 lessons, each with a goal, runnable code, an exercise and its answer', () => {
    expect(lessons.length).toBeGreaterThanOrEqual(8);
    expect(lessons.length).toBeLessThanOrEqual(10);
    const index = read(`${course}/README.md`);
    for (const f of lessons) {
      const text = read(`${course}/${f}`);
      const blocks = text.match(/^```ts run\s*$/gm) ?? [];
      expect(text, f).toMatch(/^\*\*Goal:\*\*/m);
      expect(blocks.length, `${f}: 1–3 runnable blocks before the answer`).toBeGreaterThanOrEqual(2); // at least one, plus the answer's check
      expect(blocks.length, f).toBeLessThanOrEqual(4);
      expect(text, f).toContain('## Exercise');
      expect(text, f).toContain('<summary>Answer</summary>');
      expect(index, `the course index links ${f}`).toContain(`(${f})`);
    }
  });

  it('links only to pages that exist', () => {
    for (const f of [...lessons, 'README.md', 'quiz.md']) {
      for (const [, href] of read(`${course}/${f}`).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
        if (/^[a-z]+:/.test(href!)) continue;
        expect(existsSync(join(root, course, href!)), `${f} → ${href}`).toBe(true);
      }
    }
  });

  it('is on the docs site, checked by check:docs, and in the README', () => {
    const site = read('scripts/build-docs.mjs');
    expect(site).toContain("'docs/course/README.md'");
    expect(site).toContain("'docs/course/quiz.md'");
    for (const f of lessons) expect(site, f).toContain(`'docs/course/${f}'`);
    expect(read('scripts/check-doc-snippets.mjs')).toContain("'docs/course'");
    expect(read('README.md')).toContain('docs/course/README.md');
  });
});

describe('certification quiz', () => {
  const quiz = loadQuiz();

  it('is well formed', () => {
    expect(quiz.quiz).toBe(1);
    expect(quiz.questions.length).toBeGreaterThanOrEqual(18);
    expect(quiz.pass).toBeLessThanOrEqual(quiz.questions.length);
    expect(new Set(quiz.questions.map((q) => q.id)).size).toBe(quiz.questions.length);
    for (const q of quiz.questions) {
      expect(lessons, q.id).toContain(q.lesson);
      expect(q.why.length, q.id).toBeGreaterThan(10);
      if (q.type === 'choice') {
        expect(Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.options!.length, q.id).toBe(true);
        if (q.values) expect(q.values.length, q.id).toBe(q.options!.length);
      } else expect(Number.isFinite(q.answer), q.id).toBe(true);
      // Every answer is checked: by the engine, or against the docs it comes from.
      expect(!!q.check || !!q.evidence, `${q.id} has a check or evidence`).toBe(true);
      if (q.type === 'number') expect(q.check, `${q.id}: a figure is computed`).toBeDefined();
    }
    // Every lesson is asked about.
    for (const f of lessons) expect(quiz.questions.some((q) => q.lesson === f), f).toBe(true);
  });

  it('collects nothing: no form posts, no network, no names', () => {
    const page = read('scripts/build-docs.mjs');
    const quizPart = page.slice(page.indexOf('// The certification quiz'));
    expect(quizPart).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon|localStorage|<form[^>]*action=|WebSocket/);
  });

  for (const q of loadQuiz().questions.filter((x) => x.evidence)) {
    it(`${q.id}: the answer is what the docs say`, () => {
      expect(squash(read(q.evidence!.file))).toContain(squash(q.evidence!.text));
    });
  }

  for (const q of loadQuiz().questions.filter((x) => x.check)) {
    it(`${q.id}: the key matches the engine`, async () => {
      const got = await computeAnswer(q.check!);
      expect(keyMatches(q, got), `${q.id}: the engine gives ${JSON.stringify(got)}, the key says ${q.type === 'number' ? q.answer : JSON.stringify((q.values ?? q.options!)[q.answer])}`).toBe(true);
    }, 120_000);
  }
});
