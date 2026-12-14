// npm run bench:agents -- --provider anthropic --tasks all --tries 3 --max-usd 10
//
// Options:
//   --provider mock|anthropic   mock (default) replays scripted answers offline; anthropic calls the Claude API
//   --model <id>                default claude-sonnet-5-5
//   --effort low|medium|high|xhigh|max   default medium
//   --tasks all|<id>,<id>|<category>     default all
//   --tries <n>                 attempts per task, default 3
//   --max-usd <x>               stop before estimated spend passes this, default 10
//   --tool-cap <n>              tool calls per attempt, default 8
//   --max-tokens <n>            output tokens per request, default 16000
//   --concurrency <n>           attempts at once, default 4
//   --price in,out[,cacheRead,cacheWrite]  US$ per million tokens, for a model without a known price
//   --out <dir>                 where the JSON and markdown go, default bench/agents/results
//   --list                      list the tasks and exit
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdown, runBench, type Price, type Provider } from './runner.js';
import { mockProvider } from './providers/mock.js';
import { TASKS } from './tasks.js';

const FLAGS = ['provider', 'model', 'effort', 'tasks', 'tries', 'max-usd', 'tool-cap', 'max-tokens', 'concurrency', 'price', 'out', 'list'];

/** The flags, by name. An unknown flag is an error: a misspelt --max-usd must never run with the default budget. */
function args(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) throw new Error(`Unexpected argument "${a}"`);
    const [k, v] = a.slice(2).split('=', 2) as [string, string | undefined];
    if (!FLAGS.includes(k)) {
      const near = FLAGS.find((f) => f.replace(/-/g, '') === k.replace(/[-_]/g, '').toLowerCase());
      throw new Error(`Unknown option --${k}${near ? ` (did you mean --${near}?)` : ''}; the options are ${FLAGS.map((f) => `--${f}`).join(', ')}`);
    }
    if (v !== undefined) out[k] = v;
    else if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('--')) out[k] = argv[++i]!;
    else out[k] = 'true';
  }
  return out;
}

const positive = (name: string, v: string | undefined, d: number) => {
  const x = v === undefined ? d : Number(v);
  if (!(Number.isFinite(x) && x > 0)) throw new Error(`--${name} must be a positive number, not "${v}"`);
  return x;
};
/** A count: a whole number 1 or more ("0.4" or "2.5" is an error, not rounded). */
const count = (name: string, v: string | undefined, d: number) => {
  const x = v === undefined ? d : /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  if (!(Number.isSafeInteger(x) && x >= 1)) throw new Error(`--${name} must be a whole number 1 or more, not "${v}"`);
  return x;
};

function commit(): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** The tasks for --tasks: all, or ids and categories separated by commas. One that names no task or category is an error, not dropped. */
function selectTasks(which: string): typeof TASKS {
  if (which === 'all') return TASKS;
  const names = which.split(',').map((w) => w.trim());
  const unknown = names.filter((w) => !TASKS.some((t) => t.id === w || t.category === w));
  if (unknown.length) throw new Error(`--tasks: no task or category ${unknown.map((w) => `"${w}"`).join(', ')} (see --list)`);
  return TASKS.filter((t) => names.some((w) => w === t.id || w === t.category));
}

async function main() {
  const a = args(process.argv.slice(2));
  if (a.list) {
    for (const t of TASKS) console.log(`${t.id.padEnd(24)} ${t.category.padEnd(10)} ${t.prompt}`);
    return;
  }
  const tasks = selectTasks(a.tasks ?? 'all');
  const tries = count('tries', a.tries, 3);
  const maxUsd = positive('max-usd', a['max-usd'], 10);
  const effort = a.effort ?? 'medium';
  if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) throw new Error('--effort must be low, medium, high, xhigh or max');
  const model = a.model ?? 'claude-sonnet-5-5';
  let price: Price | undefined;
  if (a.price) {
    const p = a.price.split(',').map(Number);
    if (p.length < 2 || p.some((x) => !(x >= 0))) throw new Error('--price takes input,output[,cacheRead,cacheWrite]');
    price = { input: p[0]!, output: p[1]!, cacheRead: p[2] ?? p[0]! * 0.1, cacheWrite: p[3] ?? p[0]! * 1.25 };
  }
  const providerName = a.provider ?? 'mock';
  let provider: Provider;
  if (providerName === 'mock') provider = mockProvider();
  else if (providerName === 'anthropic') {
    // Loaded only here, so the mock and the tests need no SDK.
    const { anthropicProvider } = await import('./providers/anthropic.js');
    provider = anthropicProvider({ model, effort: effort as 'medium', price });
  } else throw new Error(`Unknown provider "${providerName}" (mock or anthropic)`);

  const settings = providerName === 'anthropic' ? { effort, thinking: 'adaptive' } : {};
  console.log(`${tasks.length} tasks × ${tries} tries with ${provider.name} ${provider.model}; budget $${maxUsd}`);
  const result = await runBench(tasks, provider, {
    tries,
    maxUsd,
    toolCap: count('tool-cap', a['tool-cap'], 8),
    maxTokens: count('max-tokens', a['max-tokens'], 16000),
    concurrency: count('concurrency', a.concurrency, 4),
    settings,
    commit: commit(),
    log: (l) => console.log(l),
  });
  const dir = a.out ?? join('bench', 'agents', 'results');
  mkdirSync(dir, { recursive: true });
  const stamp = result.provenance.startedAt.replace(/[:.]/g, '-');
  const base = join(dir, `${result.provenance.engine}-${provider.model}-${stamp}`);
  writeFileSync(`${base}.json`, `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(`${base}.md`, markdown(result));
  const s = result.summary;
  const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : '–');
  console.log(
    `\ncorrect ${pct(s.rates.correct.rate)}  caught ${pct(s.rates.caught.rate)}  flagged ${pct(s.rates.flagged.rate)}  silent ${pct(s.rates.silent.rate)}  (${s.attempts} attempts)  $${s.costUsd.toFixed(2)} ${result.provenance.provider === 'mock' ? 'nominal (mock: nothing spent)' : 'estimated'}${s.stopped ? `\n${s.stopped}` : ''}`,
  );
  console.log(`Wrote ${base}.json and ${base}.md`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
