// Record one run with a real language model dispatching the forklifts, for exact replay in CI.
//
//   npm run build
//   ANTHROPIC_API_KEY=... node examples/ai/llm-recorded/record.mjs
//
// Options:
//   --model <id>       model id (default claude-haiku-5-5); part of every cache key
//   --max-calls <n>    cap on model calls for the whole run, retries included (default 120)
//   --price <in,out>   US$ per million input and output tokens, for a model not listed below
//   --fake             use a deterministic local model instead (no network, no key, no cost)
//   --force            overwrite an existing cache.json and run.json
//
// It prints the most the run can cost before it starts and refuses to start above US$1.
// It writes cache.json (every completion, by prompt) and run.json (KPIs, decider stats,
// model id, engine version and commit, date) next to this file, then replays the run
// offline from cache.json and checks that it repeats exactly.
//
// If the API refuses a request for good (401 bad key, 403 no permission, 400 credit balance
// too low, any other 4xx but 408, 409 and 429), it stops at that first call and exits 1 with a
// hint (check ANTHROPIC_API_KEY; add credits under Billing in the Claude Console). Rate limits
// and server errors (429, 5xx, overloaded) are retried a few times. If any call still failed,
// nothing is written either: a recording holds only real answers. Existing files are left as they are.
//
// The key is read from the ANTHROPIC_API_KEY environment variable only. It is passed to the
// SDK client and nothing else: never printed, logged or written to a file.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CACHE_FILE, DEFAULT_MAX_CALLS, RUN_FILE, SETTINGS, fakeModel, noModel, runExample, sameRun } from './setup.mjs';

/** US$ per million tokens (assumption: list prices when this was written; check before you record). */
const PRICES = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-opus-5-5': { input: 4, output: 20 },
};
/** Most output tokens one call may use (thinking included). */
const MAX_OUTPUT_TOKENS = 1024;
/** Longest prompt sent, in characters; a longer one is not sent (the decision falls back to the built-in rule). */
const MAX_PROMPT_CHARS = 6000;
/** Input tokens one call may use at most: no tokenizer makes fewer than 1 token per 2 characters of this text. */
const MAX_INPUT_TOKENS = MAX_PROMPT_CHARS / 2;
const LIMIT_USD = 1;
/** Retries of a rate-limited (429) or server-error (5xx, overloaded) response, which is not billed. Timeouts and lost connections are not retried here (a timed-out request may still be billed). */
const TRANSIENT_RETRIES = 3;
/** Statuses the SDK counts as retryable: not a refusal, even though 4xx. */
const RETRIED = new Set([408, 409, 429]);

function parseArgs(argv) {
  const out = { model: 'claude-haiku-5-5', maxCalls: DEFAULT_MAX_CALLS, fake: false, force: false, price: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--model') out.model = value();
    else if (a === '--max-calls') {
      const v = value();
      if (!/^[1-9][0-9]*$/.test(v)) throw new Error(`--max-calls must be a whole number ≥ 1 (got ${JSON.stringify(v)})`);
      out.maxCalls = Number(v);
    } else if (a === '--price') {
      const v = value();
      const m = /^([0-9]+(?:\.[0-9]+)?),([0-9]+(?:\.[0-9]+)?)$/.exec(v);
      if (!m) throw new Error(`--price must be "input,output" in US$ per million tokens, e.g. 0.1,0.5 (got ${JSON.stringify(v)})`);
      out.price = { input: Number(m[1]), output: Number(m[2]) };
    } else if (a === '--fake') out.fake = true;
    else if (a === '--force') out.force = true;
    else throw new Error(`unknown option ${JSON.stringify(a)}; options: --model, --max-calls, --price, --fake, --force`);
  }
  return out;
}

/** The most a run can cost: every allowed call at the longest prompt and the most output. */
export function maxCostUSD(price, maxCalls) {
  return (maxCalls * (MAX_INPUT_TOKENS * price.input + MAX_OUTPUT_TOKENS * price.output)) / 1e6;
}

function engine() {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const version = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version;
  const git = (...args) => {
    try {
      return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return null;
    }
  };
  const status = git('status', '--porcelain', '--', 'src', 'examples/scenarios');
  return { version, commit: git('rev-parse', 'HEAD'), uncommittedEngineChanges: status === null ? null : status.length > 0 };
}

/**
 * The one-line reason a request failed for good, or null when it is not a refusal (429, 5xx,
 * overloaded, a lost connection, a timeout). By the SDK's error classes and status codes; the
 * API's own message only tailors the hint. The key is never part of it.
 */
export function apiRefusal(Anthropic, e, apiKey) {
  if (!(e instanceof Anthropic.APIError) || typeof e.status !== 'number' || e.status < 400 || e.status >= 500 || RETRIED.has(e.status)) return null;
  const body = e.error?.error;
  const type = typeof body?.type === 'string' ? body.type : 'error';
  let said = typeof body?.message === 'string' ? body.message : e.message;
  if (apiKey) said = said.split(apiKey).join('[key]');
  said = said.replace(/\s+/g, ' ').trim().slice(0, 200);
  const what = `The Claude API rejected the request (${e.status} ${type}: ${said})`;
  if (e instanceof Anthropic.AuthenticationError) return `${what}: check ANTHROPIC_API_KEY, the API does not accept that key (wrong, revoked or deleted).`;
  if (e instanceof Anthropic.PermissionDeniedError) return `${what}: the key has no access to this model or workspace; check it in the Claude Console.`;
  if (e instanceof Anthropic.PaymentRequiredError || (e instanceof Anthropic.BadRequestError && /credit|billing/i.test(said))) return `${what}: add credits under Billing in the Claude Console, then run again.`;
  if (e instanceof Anthropic.NotFoundError) return `${what}: check the model id (--model).`;
  return `${what}; retrying would not help.`;
}

/** How long to wait before retrying a 429 or 5xx: the response's retry-after, else 1, 2, 4 s. */
function retryDelayMs(e, attempt) {
  const ms = Number(e.headers?.get?.('retry-after-ms'));
  if (ms >= 0 && ms < 60_000) return ms;
  const s = Number(e.headers?.get?.('retry-after'));
  if (s >= 0 && s < 60) return s * 1000;
  return 1000 * 2 ** attempt;
}

/**
 * complete(prompt) on the Anthropic SDK (a devDependency), with token usage counted. `refused`
 * holds the first refusal (see apiRefusal); every call after it throws that without a request.
 * `failure` holds the last failed call's message. `fetch` is for tests: no request leaves the machine.
 */
async function anthropicModel(model, usage, { apiKey = process.env.ANTHROPIC_API_KEY, fetch } = {}) {
  if (!apiKey) throw new Error('Set ANTHROPIC_API_KEY in the environment (or use --fake for a local model).');
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  // No SDK retries: it retries timeouts too, and a timed-out request could be billed twice outside the call cap.
  // 429s and 5xx (error responses, not billed) are retried below; anything else is retried once by the decider, and that retry counts as a call.
  const client = new Anthropic({ apiKey, authToken: null, maxRetries: 0, timeout: 60_000, ...(fetch ? { fetch } : {}) });
  const self = {
    name: model,
    refused: null,
    failure: null,
    async complete(prompt) {
      if (self.refused) throw self.refused;
      if (prompt.length > MAX_PROMPT_CHARS) {
        self.failure = `prompt of ${prompt.length} characters is over ${MAX_PROMPT_CHARS}; not sent`;
        throw new Error(self.failure);
      }
      let msg;
      for (let attempt = 0; ; attempt++) {
        try {
          msg = await client.messages.create({
            model,
            max_tokens: MAX_OUTPUT_TOKENS,
            output_config: { effort: 'low' },
            messages: [{ role: 'user', content: prompt }],
          });
          break;
        } catch (e) {
          const refusal = apiRefusal(Anthropic, e, apiKey);
          if (refusal) {
            self.refused = new Error(refusal);
            self.failure = refusal;
            throw self.refused;
          }
          if (attempt < TRANSIENT_RETRIES && (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.InternalServerError)) {
            await new Promise((r) => setTimeout(r, retryDelayMs(e, attempt)));
            continue;
          }
          self.failure = String(e?.message ?? e).split(apiKey).join('[key]').replace(/\s+/g, ' ').slice(0, 200);
          throw e;
        }
      }
      usage.input += msg.usage.input_tokens + (msg.usage.cache_read_input_tokens ?? 0) + (msg.usage.cache_creation_input_tokens ?? 0);
      usage.output += msg.usage.output_tokens;
      if (msg.stop_reason === 'refusal') {
        self.failure = 'the model declined (stop_reason refusal)';
        throw new Error(self.failure);
      }
      return msg.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
    },
  };
  return self;
}

/** Keys in order, so a new recording diffs cleanly against the last. */
const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/**
 * Record (the command line). Throws, writing nothing, when the run can't be a true recording.
 * `io` is for tests: the key, a stand-in for fetch, where the files go, and where it prints.
 * @param {string[]} argv
 * @param {{ apiKey?: string, fetch?: typeof fetch, cacheFile?: string | URL, runFile?: string | URL, log?: (line: string) => void }} [io]
 */
export async function record(argv, io = {}) {
  const cacheFile = io.cacheFile ?? CACHE_FILE;
  const runFile = io.runFile ?? RUN_FILE;
  const log = io.log ?? ((l) => console.log(l));
  const args = parseArgs(argv);
  if (!args.force && (existsSync(cacheFile) || existsSync(runFile))) throw new Error('cache.json or run.json already exists; pass --force to record over it');
  const usage = { input: 0, output: 0 };
  let model;
  let price;
  if (args.fake) {
    model = fakeModel();
    price = { input: 0, output: 0 };
    log(`Recording with a local fake model (${model.name}): no network, no cost.`);
  } else {
    price = args.price ?? PRICES[args.model];
    if (!price) throw new Error(`No price known for ${args.model}: give one with --price input,output (US$ per million tokens). Known: ${Object.keys(PRICES).join(', ')}.`);
    const most = maxCostUSD(price, args.maxCalls);
    log(`Model ${args.model}, at most ${args.maxCalls} calls of at most ${MAX_INPUT_TOKENS} input and ${MAX_OUTPUT_TOKENS} output tokens each.`);
    log(`Most this run can cost: US$${most.toFixed(3)} (prices assumed: US$${price.input} in, US$${price.output} out per million tokens).`);
    if (most > LIMIT_USD) throw new Error(`that is over US$${LIMIT_USD}: lower --max-calls`);
    model = await anthropicModel(args.model, usage, { ...(io.apiKey ? { apiKey: io.apiKey } : {}), ...(io.fetch ? { fetch: io.fetch } : {}) });
  }
  log(`Running ${SETTINGS.hours} simulated hours of ${SETTINGS.scenario} (seed ${SETTINGS.seed}), the "${SETTINGS.fleet}" fleet dispatched by the model...`);
  let run;
  try {
    run = await runExample({ model, maxCalls: args.maxCalls, retries: 1, timeoutMs: 90_000, halt: () => model.refused ?? null });
  } catch (e) {
    if (e !== model.refused) throw e;
    throw new Error(`${e.message}\nStopped at the first refused call; nothing was written (cache.json and run.json are as they were).`);
  }
  if (run.stats.errors > 0) {
    throw new Error(
      `${run.stats.errors} of ${run.stats.calls} model calls failed (last: ${model.failure ?? 'unknown'}), and ${run.stats.fallbacks} decisions in all fell back to the built-in rule: ` +
        'this run is not a recording of the model, so nothing was written (cache.json and run.json are as they were). Fix the cause and record again.',
    );
  }
  const costUSD = (usage.input * price.input + usage.output * price.output) / 1e6;
  const record = {
    about: 'One run of examples/ai/llm-recorded with a language model as the decision maker. test/llm-recorded.test.ts replays it offline from cache.json and checks these figures exactly.',
    model: model.name,
    fake: args.fake,
    date: new Date().toISOString(),
    engine: engine(),
    settings: { ...SETTINGS, maxCalls: args.maxCalls, maxOutputTokens: args.fake ? null : MAX_OUTPUT_TOKENS, effort: args.fake ? null : 'low' },
    simSeconds: run.seconds,
    decisions: run.decisions,
    stats: run.stats,
    kpis: run.kpis,
    metricsDigest: run.metricsDigest,
    usage: { inputTokens: usage.input, outputTokens: usage.output, costUSD: Number(costUSD.toFixed(6)) },
  };
  writeFileSync(cacheFile, `${JSON.stringify(sorted(run.cache), null, 1)}\n`);
  writeFileSync(runFile, `${JSON.stringify(record, null, 1)}\n`);
  log(`${run.decisions} decisions: ${run.stats.calls} model calls, ${run.stats.cacheHits} from the cache, ${run.stats.fallbacks} given the built-in rule (${run.stats.invalid} unusable answers, ${run.stats.errors} failed calls).`);
  for (const [k, v] of Object.entries(run.kpis)) log(`  ${k}: ${Number.isInteger(v) ? v : v.toFixed(3)}`);
  if (!args.fake) log(`Tokens used: ${usage.input} in, ${usage.output} out, about US$${costUSD.toFixed(4)}.`);
  log('Wrote cache.json and run.json. Replaying offline...');
  const replayed = await runExample({ model: noModel(model.name), cache: JSON.parse(readFileSync(cacheFile, 'utf8')), offline: true, maxCalls: args.maxCalls });
  const problems = sameRun(record, replayed);
  if (problems.length) throw new Error(`the offline replay did not repeat the run:\n  ${problems.join('\n  ')}`);
  log('The offline replay repeats the run exactly, with no model calls.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  record(process.argv.slice(2)).catch((e) => {
    console.error(`record: ${e.message}`);
    process.exit(1);
  });
}
