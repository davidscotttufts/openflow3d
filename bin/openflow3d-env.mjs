#!/usr/bin/env node
// openflow3d-env: scenarios as reinforcement-learning environments, over stdio.
//
// One JSON request per line in, one JSON reply per line out:
//   {"id": 1, "method": "create", "params": {"scenario": {...} | "path.json", "drive": ["amr"], "reward": {...}, "horizon": 3600, "maxChoices": 16}}
//   -> {"id": 1, "result": {"env": 1, "features": ["distance", ...], "maxChoices": 16, "featureCount": 4}}
//   {"id": 2, "method": "reset", "params": {"env": 1, "seed": 7}}       -> {"id": 2, "result": EnvStep}
//   {"id": 3, "method": "step",  "params": {"env": 1, "actions": {"12": 0}}} -> {"id": 3, "result": EnvStep}
//   {"id": 4, "method": "kpis",  "params": {"env": 1}}
//   {"id": 5, "method": "close", "params": {"env": 1}}
//   {"id": 6, "method": "policies"}  (registered policy names)
//   {"id": 7, "method": "evaluate", "params": {"scenario": ..., "variables": [{"name", "path", "type", "min", "max"}],
//      "candidates": [[...], ...], "seeds": [1, 2, 3], "duration": 3600, "objective": "<KPI name>", "maximize": false}}
//   -> one { values, objective, perSeed, kpis } per candidate (same seeds for all: common random numbers)
// Errors: {"id": n, "error": {"message": "..."}}. Many environments per process.
// The protocol is experimental and may change in a minor release.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { ScenarioEnv, ENV_FEATURES, evaluateBatch } from '../dist/ai/index.js';
import { CHOICE_FEATURES, policyNames } from '../dist/core/index.js';

const envs = new Map();
let next = 0;

/** A scenario object, or one read from a JSON file. Errors name the file but never quote its text. */
function scenarioOf(s) {
  if (typeof s !== 'string') return s;
  let text;
  try {
    text = readFileSync(resolve(s), 'utf8');
  } catch (e) {
    throw new Error(`scenario "${s}": the file could not be read (${e && e.code ? e.code : 'error'})`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`scenario "${s}": the file is not valid JSON`);
  }
}

const methods = {
  create(p) {
    const env = new ScenarioEnv(scenarioOf(p.scenario), { drive: p.drive ?? [], reward: p.reward, horizon: p.horizon, maxChoices: p.maxChoices, invalidAction: p.invalidAction });
    const id = ++next;
    envs.set(id, env);
    return { env: id, maxChoices: env.maxChoices, featureCount: ENV_FEATURES, features: CHOICE_FEATURES };
  },
  reset: (p) => get(p.env).reset(p.seed),
  step: (p) => get(p.env).step(p.actions ?? {}),
  kpis: (p) => get(p.env).kpis(),
  close(p) {
    envs.delete(p.env);
    return true;
  },
  policies: () => policyNames(),
  evaluate: (p) => evaluateBatch(scenarioOf(p.scenario), p.variables ?? [], p.candidates ?? [], { seeds: p.seeds, duration: p.duration, objective: p.objective, maximize: p.maximize }),
};

function get(id) {
  const e = envs.get(id);
  if (!e) throw new Error(`No environment ${id}`);
  return e;
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    process.stdout.write(`${JSON.stringify({ id: null, error: { message: 'not JSON' } })}\n`);
    return;
  }
  try {
    const fn = typeof msg.method === 'string' && Object.hasOwn(methods, msg.method) ? methods[msg.method] : undefined;
    if (!fn) throw new Error(`Unknown method "${msg.method}"`);
    process.stdout.write(`${JSON.stringify({ id: msg.id ?? null, result: fn(msg.params ?? {}) })}\n`);
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ id: msg.id ?? null, error: { message: e instanceof Error ? e.message : String(e) } })}\n`);
  }
});
