import { assertKnownKeys } from '../core/keys.js';
import type { AssignView, ChooseTaskView, DecisionAnswer, DecisionRequest, StationView } from './driver.js';

/**
 * A language model, as the adapter needs it: a name (part of the cache key, so
 * a new model version never reuses old answers) and a function that completes
 * a prompt. Bring any provider; openflow3d has no SDK dependency.
 */
export interface LanguageModel {
  /** Model name and version, e.g. "provider/model-2026-06". */
  name: string;
  complete(prompt: string): string | Promise<string>;
}

export interface LanguageModelDeciderOptions {
  model: LanguageModel;
  /**
   * Recorded completions by prompt key. Pass the cache of an earlier run with
   * `offline: true` to replay it exactly, without calling the model. Besides
   * completions it holds, under `<key>:fallbacks`, how many times a key fell
   * back to the built-in rule before it got a completion (a failed or
   * over-budget call), so an offline replay falls back at the same decisions.
   * Not changed: the decider works on a copy (`decider.cache`). Without
   * `offline`, the copy keeps the completions and drops the fallback counts,
   * so `decider.cache` replays this run, not the earlier one. Default: empty.
   */
  cache?: Record<string, string>;
  /**
   * Only use the cache: a prompt not in it gets the built-in rule. For exact,
   * offline replays: the decisions that fell back to the built-in rule when
   * the cache was recorded (`<key>:fallbacks`) fall back again.
   */
  offline?: boolean;
  /** Calls allowed in total, retries included. Past it, decisions use the built-in rule. Default: no limit. */
  maxCalls?: number;
  /** Calls allowed per hour of simulated time, retries included. Default: no limit. */
  maxCallsPerSimHour?: number;
  /**
   * Milliseconds to wait for one model call. A call that takes longer counts
   * as a failed call (retried, then the built-in rule), so a provider that
   * never answers can't stall a run. Default: no timeout.
   */
  timeoutMs?: number;
  /** Extra instructions placed before every question (goals, site rules). */
  instructions?: string;
  /** Times a failed model call (thrown error or rejected promise) is retried before falling back to the built-in rule. Each retry is a call: it counts against `maxCalls` and `maxCallsPerSimHour`, and isn't made past them. Default 0. */
  retries?: number;
  /** Round the time shown in the prompt to this many seconds, so the same situation a little later shares a cache entry. Default: no rounding (0.1 s). */
  timeBucket?: number;
  /**
   * The cache key for a decision, instead of the full prompt: return the same
   * string for situations that should share one completion. The model name is
   * still part of the key, and a shared answer is still checked against this
   * decision's own choices (unusable answers fall back to the built-in rule).
   */
  shareKey?(req: DecisionRequest): string;
}

const LLM_OPTIONS = ['model', 'cache', 'offline', 'maxCalls', 'maxCallsPerSimHour', 'timeoutMs', 'instructions', 'retries', 'timeBucket', 'shareKey'];

/** What a language-model decider has done. */
export interface DeciderStats {
  /** Model calls made (retries included). */
  calls: number;
  /** Decisions answered from the cache. */
  cacheHits: number;
  /** Decisions given the built-in rule: over budget, offline miss, or an unusable answer. */
  fallbacks: number;
  /** Answers that couldn't be used (not JSON, or not one of the choices). */
  invalid: number;
  /** Model calls that failed (threw or rejected), retries included. */
  errors: number;
}

export interface LanguageModelDecider {
  /** Answer one decision (a `Decider` for `runDecisions`). */
  decide(req: DecisionRequest): Promise<DecisionAnswer>;
  /** Completions by prompt key: save it with the run to replay it. */
  readonly cache: Record<string, string>;
  readonly stats: DeciderStats;
  /** Calls per hour of simulated time over `simSeconds`. */
  callsPerSimHour(simSeconds: number): number;
}

/** The prompt for a decision: plain text with the situation as JSON and the answer format. */
export function decisionPrompt(req: DecisionRequest, instructions = '', timeBucket?: number): string {
  const head = instructions ? `${instructions.trim()}\n\n` : '';
  const t = timeBucket !== undefined && timeBucket > 0 ? `Simulation time: about ${(Math.round(req.t / timeBucket) * timeBucket).toFixed(0)} s.` : `Simulation time: ${req.t.toFixed(1)} s.`;
  switch (req.point) {
    case 'assign': {
      const v = req.view as AssignView;
      return `${head}You dispatch the vehicles of "${req.owner}". ${t}
Loads are waiting at pickups and some vehicles are free. Choose one free vehicle to send to one pickup, or wait.
Pickups: ${JSON.stringify(v.pickups)}
Free vehicles (distance in metres to each pickup): ${JSON.stringify(v.vehicles)}
Answer with JSON only: {"pickup": "<pickup id>", "vehicle": <vehicle index>} or {"wait": true}.`;
    }
    case 'chooseTask': {
      const v = req.view as ChooseTaskView;
      return `${head}You plan the work of person ${v.person.index} of "${req.owner}", who is free. ${t}
Tasks waiting (seconds waited, metres away): ${JSON.stringify(v.waiting)}
Answer with JSON only: {"task": <index>} or {"wait": true}.`;
    }
    case 'station': {
      const v = req.view as StationView;
      return `${head}You release order lines to pick stations for "${req.owner}". ${t}
Next line: ${JSON.stringify(v.line)}
Stations with room (totes already assigned): ${JSON.stringify(v.stations)}
Answer with JSON only: {"station": "<station id>"} or {"wait": true}.`;
    }
  }
}

/** The members `answerOf` reads; the others are checked as JSON but not kept. */
const ANSWER_KEYS = new Set(['wait', 'pickup', 'vehicle', 'task', 'station']);
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
/** Stands for an object or a list member: never a valid answer field. */
const NESTED: Readonly<Record<string, never>> = Object.freeze({});

interface Frame {
  /** Index of the '{' or '['. */
  start: number;
  /** The answer members so far (objects only; null for a list). */
  fields: Record<string, unknown> | null;
  /** The member whose value is being read (objects only). */
  key: string;
  /** What comes next: a key or '}' / a key / a value / ',' or the closing bracket. */
  want: 'first' | 'key' | 'value' | 'next';
}

/**
 * Reads the JSON objects of a reply, in O(length) for the whole reply.
 *
 * `at(i)` gives the object that starts with the '{' at i, if the text from
 * there is one JSON object (exactly what `JSON.parse` accepts), as its answer
 * members; null if it isn't. Results are kept by start, and a nested object
 * is one too, so each object is read once whether it is reached on its own
 * or inside another. Two readings that are both still valid JSON can't share
 * text in the same state (one is inside a string where the other is outside,
 * and a backslash outside a string ends that reading), so no character is
 * read more than a few times. Reading each '{' on its own until its braces
 * balance, then `JSON.parse`, was quadratic: a reply of 40,000 '{' took 1.5 s.
 */
function replyReader(text: string): { at(i: number): Record<string, unknown> | null } {
  const n = text.length;
  const done = new Map<number, { end: number; fields: Record<string, unknown> } | null>();
  const ws = (i: number) => {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) break;
      i++;
    }
    return i;
  };
  /** The index after the JSON string that starts at i (text[i] is '"'), or -1. */
  const stringEnd = (i: number): number => {
    for (i++; i < n; i++) {
      const c = text.charCodeAt(i);
      if (c === 0x22) return i + 1;
      if (c < 0x20) return -1;
      if (c === 0x5c) {
        const e = text[++i];
        if (e === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 1, i + 5))) return -1;
          i += 4;
        } else if (e === undefined || !'"\\/bfnrt'.includes(e)) return -1;
      }
    }
    return -1;
  };
  const stringValue = (from: number, to: number): string => {
    const raw = text.slice(from + 1, to - 1);
    return raw.includes('\\') ? (JSON.parse(text.slice(from, to)) as string) : raw;
  };
  const read = (s: number): { end: number; fields: Record<string, unknown> } | null => {
    const stack: Frame[] = [{ start: s, fields: {}, key: '', want: 'first' }];
    let i = s + 1;
    const fail = () => {
      // A nested object still open fails on its own at the same character: the text from its '{' is the same.
      for (const f of stack) if (f.fields) done.set(f.start, null);
      return null;
    };
    /** A value was read: keep it if it is an answer member, then expect ',' or the close. */
    const got = (v: unknown) => {
      const f = stack[stack.length - 1]!;
      if (f.fields && ANSWER_KEYS.has(f.key)) f.fields[f.key] = v;
      f.want = 'next';
    };
    for (;;) {
      i = ws(i);
      if (i >= n) return fail();
      const f = stack[stack.length - 1]!;
      const c = text[i];
      const close = f.fields ? '}' : ']';
      if (c === close && (f.want === 'first' || f.want === 'next')) {
        stack.pop();
        if (f.fields) done.set(f.start, { end: i, fields: f.fields });
        i++;
        if (!stack.length) return done.get(s)!;
        got(NESTED);
        continue;
      }
      if (f.want === 'next') {
        if (c !== ',') return fail();
        f.want = f.fields ? 'key' : 'value';
        i++;
        continue;
      }
      if (f.fields && f.want !== 'value') {
        // A key, then ':'.
        if (c !== '"') return fail();
        const e = stringEnd(i);
        if (e < 0) return fail();
        f.key = stringValue(i, e);
        i = ws(e);
        if (text[i] !== ':') return fail();
        f.want = 'value';
        i++;
        continue;
      }
      // A value.
      if (c === '{') {
        const known = done.get(i);
        if (known === null) return fail();
        if (known) {
          i = known.end + 1;
          got(NESTED);
        } else {
          stack.push({ start: i, fields: {}, key: '', want: 'first' });
          i++;
        }
      } else if (c === '[') {
        stack.push({ start: i, fields: null, key: '', want: 'first' });
        i++;
      } else if (c === '"') {
        const e = stringEnd(i);
        if (e < 0) return fail();
        got(ANSWER_KEYS.has(f.key) && f.fields ? stringValue(i, e) : '');
        i = e;
      } else if (text.startsWith('true', i)) {
        got(true);
        i += 4;
      } else if (text.startsWith('false', i)) {
        got(false);
        i += 5;
      } else if (text.startsWith('null', i)) {
        got(null);
        i += 4;
      } else {
        NUMBER.lastIndex = i;
        const m = NUMBER.exec(text);
        if (!m) return fail();
        got(Number(m[0]));
        i += m[0].length;
      }
    }
  };
  return {
    at(i) {
      if (!done.has(i)) read(i);
      return done.get(i)?.fields ?? null;
    },
  };
}

function answerOf(req: DecisionRequest, j: Record<string, unknown>): DecisionAnswer | 'invalid' {
  if (j.wait === true) return null;
  switch (req.point) {
    case 'assign': {
      const v = req.view as AssignView;
      if (typeof j.pickup === 'string' && typeof j.vehicle === 'number' && v.pickups.some((p) => p.id === j.pickup) && v.vehicles.some((x) => x.index === j.vehicle)) return { pickup: j.pickup, vehicle: j.vehicle };
      return 'invalid';
    }
    case 'chooseTask': {
      const v = req.view as ChooseTaskView;
      return typeof j.task === 'number' && Number.isInteger(j.task) && j.task >= 0 && j.task < v.waiting.length ? j.task : 'invalid';
    }
    case 'station': {
      const v = req.view as StationView;
      return typeof j.station === 'string' && v.stations.some((s) => s.id === j.station) ? j.station : 'invalid';
    }
  }
  return 'invalid';
}

/**
 * Read a model's reply as an answer to `req`: the first JSON object in the
 * text (each '{' in order, braces inside strings ignored) that is a valid
 * answer; other text and other braces, such as an example or an object that
 * doesn't fit, are skipped; 'invalid' if none is. Linear in the reply's
 * length, so a runaway reply can't stall a run.
 */
export function parseDecision(req: DecisionRequest, text: string): DecisionAnswer | 'invalid' {
  const reply = replyReader(text);
  for (let start = text.indexOf('{'); start >= 0; start = text.indexOf('{', start + 1)) {
    const j = reply.at(start);
    if (!j) continue;
    const a = answerOf(req, j);
    if (a !== 'invalid') return a;
  }
  return 'invalid';
}

/** Suffix of the cache entry counting a key's fallbacks before its completion. */
const FALLBACKS = ':fallbacks';

function key(model: string, prompt: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const s = `${model}\n${prompt}`;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

/**
 * Let a language model make decisions handed out by a `DecisionDriver`.
 *
 * Every completion is cached by model and prompt (or by `shareKey`), so a
 * repeated prompt reuses its completion and identical prompts in flight share
 * one call; a saved cache replays a run exactly with no model at all
 * (`offline: true`). Budget caps, provider errors (after `retries`) and
 * unusable answers fall back to the built-in rule, which `stats` counts.
 *
 * A "wait" answer is asked again on the next step, which is one more call
 * each step while the model keeps waiting. Create the driver with a re-ask
 * interval, `new DecisionDriver(sim, { reaskAfter: 30 })`: 10 to 60 s of
 * simulated time suits most sites (a fleet with loads waiting moves on in
 * that time), and caps calls per waiting decision at 3600 / reaskAfter per
 * simulated hour.
 */
export function languageModelDecider(opts: LanguageModelDeciderOptions): LanguageModelDecider {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new Error('languageModelDecider: options must be { model, … }');
  // A misspelt option must never pass silently: "maxCals" for "maxCalls" would mean no call budget at all.
  assertKnownKeys(opts, LLM_OPTIONS, 'languageModelDecider');
  if (opts.cache !== undefined && (!opts.cache || typeof opts.cache !== 'object' || Array.isArray(opts.cache))) throw new Error('languageModelDecider: cache must be an object of prompt key → completion (a cache from an earlier run)');
  // Every entry is a completion (text): a number or object would be read as the model's answer on replay.
  if (opts.cache)
    for (const [k, v] of Object.entries(opts.cache)) {
      if (typeof v !== 'string') throw new Error(`languageModelDecider: cache[${JSON.stringify(k)}] must be a completion (a string), got ${v === null ? 'null' : Array.isArray(v) ? 'a list' : typeof v}`);
      if (k.endsWith(FALLBACKS) && !/^[1-9][0-9]*$/.test(v)) throw new Error(`languageModelDecider: cache[${JSON.stringify(k)}] must be a count of fallbacks (a whole number > 0 as a string), got ${JSON.stringify(v.slice(0, 40))}`);
    }
  if (opts.offline !== undefined && typeof opts.offline !== 'boolean') throw new Error(`languageModelDecider: offline must be true or false (got ${JSON.stringify(opts.offline)})`);
  if (opts.instructions !== undefined && typeof opts.instructions !== 'string') throw new Error('languageModelDecider: instructions must be a string');
  if (opts.shareKey !== undefined && typeof opts.shareKey !== 'function') throw new Error('languageModelDecider: shareKey must be a function (decision) => string');
  // A copy, so the caller's saved cache is never changed. A live run starts its
  // fallback counts afresh: an earlier run's counts would stay in the cache it
  // returns, and an offline replay of this run would fall back where it didn't.
  const cache: Record<string, string> = {};
  for (const [k, v] of Object.entries(opts.cache ?? {})) if (opts.offline || !k.endsWith(FALLBACKS)) cache[k] = v;
  const stats: DeciderStats = { calls: 0, cacheHits: 0, fallbacks: 0, invalid: 0, errors: 0 };
  const retries = opts.retries ?? 0;
  const m = opts?.model as Partial<LanguageModel> | undefined;
  if (!m || typeof m !== 'object' || typeof m.complete !== 'function') throw new Error('languageModelDecider: model must be { name, complete(prompt) }');
  if (typeof m.name !== 'string' || !m.name) throw new Error('languageModelDecider: model.name must be a non-empty string (it is part of the cache key)');
  for (const k of ['maxCalls', 'maxCallsPerSimHour'] as const) {
    const v = opts[k];
    if (v !== undefined && !(Number.isInteger(v) && v >= 0)) throw new Error(`languageModelDecider: ${k} must be a whole number ≥ 0 (got ${v})`);
  }
  const timeoutMs = opts.timeoutMs;
  if (timeoutMs !== undefined && !(timeoutMs > 0 && Number.isFinite(timeoutMs))) throw new Error(`languageModelDecider: timeoutMs must be a positive number of milliseconds (got ${timeoutMs})`);
  const withTimeout = <T>(p: T | Promise<T>): Promise<T> => {
    if (timeoutMs === undefined) return Promise.resolve(p);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`model call timed out after ${timeoutMs} ms`)), timeoutMs);
    });
    return Promise.race([Promise.resolve(p), late]).finally(() => clearTimeout(timer));
  };
  if (!Number.isInteger(retries) || retries < 0) throw new Error(`languageModelDecider: retries must be a whole number ≥ 0 (got ${retries})`);
  if (opts.timeBucket !== undefined && !(opts.timeBucket > 0 && Number.isFinite(opts.timeBucket))) throw new Error(`languageModelDecider: timeBucket must be a positive number of seconds (got ${opts.timeBucket})`);
  const perHour = new Map<number, number>();
  /** Whether the call budget (maxCalls, maxCallsPerSimHour) allows one more call in this simulated hour. */
  const budgetLeft = (hour: number) => (opts.maxCalls === undefined || stats.calls < opts.maxCalls) && (opts.maxCallsPerSimHour === undefined || (perHour.get(hour) ?? 0) < opts.maxCallsPerSimHour);
  const countCall = (hour: number) => {
    stats.calls++;
    perHour.set(hour, (perHour.get(hour) ?? 0) + 1);
  };
  // Retries are calls too: each one counts against maxCalls and maxCallsPerSimHour, and none is made past them.
  const complete = async (prompt: string, hour: number): Promise<string | undefined> => {
    for (let attempt = 0; ; attempt++) {
      if (attempt > 0) {
        if (!budgetLeft(hour)) return undefined;
        countCall(hour);
      }
      try {
        const text = await withTimeout(opts.model.complete(prompt));
        if (typeof text !== 'string') throw new Error(`model returned ${typeof text}, not a string`);
        return text;
      } catch {
        stats.errors++;
        if (attempt >= retries) return undefined;
      }
    }
  };
  const inFlight = new Map<string, Promise<string | undefined>>();
  const fallback = (): DecisionAnswer => {
    stats.fallbacks++;
    return undefined;
  };
  // Decisions seen per key in this run. A key falls back only before its
  // completion is cached, so its fallbacks are its first n decisions: a
  // count (cache[k + FALLBACKS]) is enough for a replay to repeat them.
  const seen = new Map<string, number>();
  /** A fallback before key k had a completion: recorded so an offline replay repeats it. */
  const uncachedFallback = (k: string, nth: number): DecisionAnswer => {
    const prev = Number(cache[k + FALLBACKS] ?? 0);
    if (nth + 1 > prev) cache[k + FALLBACKS] = String(nth + 1);
    return fallback();
  };
  return {
    cache,
    stats,
    callsPerSimHour: (s) => (s > 0 ? stats.calls / (s / 3600) : 0),
    async decide(req) {
      const prompt = decisionPrompt(req, opts.instructions, opts.timeBucket);
      let shared: unknown;
      if (opts.shareKey) {
        shared = opts.shareKey(req);
        // Anything else would turn into one text for every decision ("[object Object]") and share one answer.
        if (typeof shared !== 'string') throw new TypeError(`languageModelDecider: shareKey must return a string, but returned ${shared === null ? 'null' : Array.isArray(shared) ? 'a list' : typeof shared}`);
      }
      const k = key(opts.model.name, shared !== undefined ? `share:${shared}` : prompt);
      const nth = seen.get(k) ?? 0;
      seen.set(k, nth + 1);
      // Offline, a decision that fell back when the cache was recorded falls back again, even though the key has a completion now.
      if (opts.offline && nth < Number(cache[k + FALLBACKS] ?? 0)) return fallback();
      let text = cache[k];
      if (text !== undefined) stats.cacheHits++;
      else {
        const hour = Math.floor(req.t / 3600);
        if (opts.offline) return uncachedFallback(k, nth);
        let p = inFlight.get(k);
        if (!p) {
          if (!budgetLeft(hour)) return uncachedFallback(k, nth);
          countCall(hour);
          p = complete(prompt, hour);
          inFlight.set(k, p);
        }
        try {
          text = await p;
        } finally {
          inFlight.delete(k);
        }
        // A failed call is never cached: the next time this comes up, it is asked again.
        if (text === undefined) return uncachedFallback(k, nth);
        cache[k] = text;
      }
      const a = parseDecision(req, text);
      if (a === 'invalid') {
        stats.invalid++;
        return fallback();
      }
      return a;
    },
  };
}
