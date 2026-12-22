#!/usr/bin/env node
// A co-simulation participant in plain JavaScript (Node standard library only,
// no openflow3d import): what a participant in any language has to do. It
// speaks line-delimited JSON-RPC 2.0 on stdin and stdout (docs/cosim.md) and is
// the reference tank, dV/dt = gain × inflow − drain × V, exact with the inflow
// held over each step.
//
// From openflow3d: spawnParticipant({ command: process.execPath, args: ['examples/cosim/tank-participant.mjs'] }).
import { createInterface } from 'node:readline';

const model = {
  cosim: 1,
  name: 'js-tank',
  description: 'The reference tank, written in plain JavaScript.',
  capabilities: { canGetAndSetState: true, mightReturnEarly: false },
  variables: [
    { name: 'inflow', type: 'Float64', causality: 'input', start: 0 },
    { name: 'level', type: 'Float64', causality: 'output', start: 0 },
    { name: 'gain', type: 'Float64', causality: 'parameter', start: 1 },
    { name: 'drain', type: 'Float64', causality: 'parameter', variability: 'tunable', start: 0.1, unit: '1/s' },
  ],
};
const kinds = new Map(model.variables.map((v) => [v.name, v]));
const values = new Map(model.variables.map((v) => [v.name, v.start]));
const states = new Map();
let time = 0;
let phase = 'instantiated';
let nextState = 1;

const fail = (message) => {
  throw Object.assign(new Error(message), { code: -32000 });
};

const methods = {
  describe: () => model,
  enterInitializationMode: ({ startTime }) => {
    if (phase !== 'instantiated') fail('enterInitializationMode only once, first');
    time = startTime;
    phase = 'initializationMode';
    return null;
  },
  exitInitializationMode: () => {
    if (phase !== 'initializationMode') fail('exitInitializationMode only in initialisation mode');
    phase = 'stepMode';
    return null;
  },
  setValues: ({ values: v }) => {
    for (const [name, x] of Object.entries(v)) {
      const k = kinds.get(name);
      if (!k) fail(`no variable "${name}"`);
      if (k.causality === 'output') fail(`"${name}" is an output`);
      if (typeof x !== 'number' || !Number.isFinite(x)) fail(`"${name}" must be a finite number`);
    }
    for (const [name, x] of Object.entries(v)) values.set(name, x);
    return null;
  },
  getValues: ({ names }) => {
    for (const n of names) if (!kinds.has(n)) fail(`no variable "${n}"`);
    return { values: Object.fromEntries(names.map((n) => [n, values.get(n)])) };
  },
  doStep: ({ currentTime, stepSize }) => {
    if (phase !== 'stepMode') fail('doStep only in step mode');
    if (Math.abs(currentTime - time) > 1e-9 * Math.max(1, Math.abs(time))) fail(`doStep from ${currentTime} s, but it is at ${time} s`);
    const [v, u, a, b] = ['level', 'inflow', 'gain', 'drain'].map((n) => values.get(n));
    const e = Math.exp(-b * stepSize);
    values.set('level', b === 0 ? v + a * u * stepSize : v * e + ((a * u) / b) * (1 - e));
    time = currentTime + stepSize;
    return { earlyReturn: false, lastSuccessfulTime: time, eventHandlingNeeded: false, terminateSimulation: false };
  },
  getState: () => {
    const id = nextState++;
    states.set(id, [time, new Map(values)]);
    return { state: id };
  },
  setState: ({ state }) => {
    const s = states.get(state);
    if (!s) fail(`no saved state ${state}`);
    time = s[0];
    for (const [k, x] of s[1]) values.set(k, x);
    return null;
  },
  freeState: ({ state }) => {
    states.delete(state);
    return null;
  },
  terminate: () => {
    phase = 'terminated';
    return null;
  },
};

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })}\n`);
    return;
  }
  const fn = methods[msg.method];
  let reply;
  try {
    if (!fn) throw Object.assign(new Error(`unknown method ${msg.method}`), { code: -32601 });
    reply = { jsonrpc: '2.0', id: msg.id, result: fn(msg.params ?? {}) };
  } catch (e) {
    reply = { jsonrpc: '2.0', id: msg.id ?? null, error: { code: e.code ?? -32000, message: e.message } };
  }
  if (msg.id !== undefined) process.stdout.write(`${JSON.stringify(reply)}\n`);
  if (msg.method === 'terminate') lines.close();
});
