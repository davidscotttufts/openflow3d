// Digests that tie a result to the exact scenario and run that produced it:
// canonical JSON, SHA-256, a scenario digest and a run fingerprint. Headless and
// dependency-free, so the CLI, the MCP server and a page in a browser tab all
// compute the same values.
import type { Simulation } from '../core/simulation.js';

const K = /* @__PURE__ */ new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 of a string's UTF-8 bytes, as 64 lower-case hex digits. Synchronous, so it works the same in Node and in a page. */
export function sha256Hex(text: string): string {
  const data = new TextEncoder().encode(text);
  const bits = data.length * 8;
  const padded = new Uint8Array((((data.length + 9 + 63) >> 6) << 6));
  padded.set(data);
  padded[data.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor(bits / 0x100000000));
  dv.setUint32(padded.length - 4, bits >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < padded.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!;
      const b = w[i - 2]!;
      w[i] = (w[i - 16]! + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + w[i - 7]! + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10))) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as unknown as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0;
    h[1] = (h[1]! + b) >>> 0;
    h[2] = (h[2]! + c) >>> 0;
    h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0;
    h[5] = (h[5]! + f) >>> 0;
    h[6] = (h[6]! + g) >>> 0;
    h[7] = (h[7]! + hh) >>> 0;
  }
  let out = '';
  for (const x of h) out += x.toString(16).padStart(8, '0');
  return out;
}

/**
 * JSON with object keys in sorted order at every depth and no white space, so
 * two objects with the same content give the same text whatever order their
 * keys were written in. `undefined` members are left out; a number that is not
 * finite becomes `null`, as in `JSON.stringify`.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const o = value as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined && typeof o[k] !== 'function')
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

/**
 * The SHA-256 digest of a scenario's content: its canonical JSON without
 * `$schema` (an editor hint, not part of the model). Two files that describe
 * the same model give the same digest; any change to a node, rate, seed or
 * KPI changes it.
 */
export function scenarioDigest(scenario: unknown): string {
  if (!scenario || typeof scenario !== 'object' || Array.isArray(scenario)) throw new TypeError('scenarioDigest: the scenario must be an object');
  const { $schema: _schema, ...rest } = scenario as Record<string, unknown>;
  return sha256Hex(canonicalJson(rest));
}

/** A number as the fingerprint writes it: 9 significant digits, so the text does not depend on how a last digit is printed. */
const sig = (v: number): number | null => (Number.isFinite(v) ? Number(v.toPrecision(9)) : null);

/** What `runFingerprint` hashes. */
export interface RunState {
  time: number;
  created: number;
  removed: number;
  inSystem: number;
  counters: Record<string, number>;
  kpis: Record<string, number | null>;
}

/** The state `runFingerprint` hashes: the clock, load counts, every counter and the given KPI values. */
// Counters added after 1.0 that only watch a run (they change nothing in it), left out
// so that a proof made by 1.0 of the same run still verifies.
const WATCH_ONLY = /\.divertBlocked$/;

export function runState(sim: Simulation, kpis: Record<string, number> = {}): RunState {
  const counters: Record<string, number> = {};
  for (const [k, v] of Object.entries(sim.metrics.snapshot())) if (!WATCH_ONLY.test(k)) counters[k] = sig(v) ?? 0;
  return {
    time: sig(sim.time) ?? 0,
    created: sim.loadsCreated,
    removed: sim.loadsRemoved,
    inSystem: sim.loadCount,
    counters,
    kpis: Object.fromEntries(Object.entries(kpis).map(([k, v]) => [k, sig(v)])),
  };
}

/**
 * A fingerprint of where a run ended: the SHA-256 of its clock, load counts,
 * every counter and the given KPI values. The same scenario, seed and duration
 * give the same fingerprint on every machine, so anyone can run the scenario
 * again and compare. A different fingerprint means a different run.
 */
export function runFingerprint(sim: Simulation, kpis: Record<string, number> = {}): string {
  return sha256Hex(canonicalJson(runState(sim, kpis)));
}
