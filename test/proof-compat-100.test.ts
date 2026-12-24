// A proof made by openflow3d 1.0.0 (written by the published 1.0.0 package, seeds 1-3) still holds after the
// "keeping up" check started naming the diverts that held loads: that evidence is left out when re-proving.
import { expect, it } from 'vitest';
import { proofDigest, verifyProof, type Proof } from '../src/ai/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const SCENARIO = read('examples/scenarios/goods-to-person.json');
const PROOF: Proof = read('test/fixtures/proof-1.0.0/goods-to-person.proof.json');

it('verifies a 1.0.0 proof of a scenario whose loads wait at a divert, re-proving it in full', () => {
  expect(PROOF.engine).toBe('1.0.0');
  const v = verifyProof(SCENARIO, PROOF, { full: true });
  expect(v.problems).toEqual([]);
  expect(v.ok).toBe(true);
}, 120_000); // a full re-proof: three seeds and the reference run

it('still finds a 1.0.0 proof whose evidence was changed', () => {
  const p = structuredClone(PROOF) as Proof;
  const c = p.checks.find((x) => x.kind === 'run' && x.status === 'warn')!;
  c.detail = c.detail.replace(/\d+/, (n) => String(Number(n) + 1));
  p.digest = proofDigest(p);
  const v = verifyProof(SCENARIO, p, { full: true });
  expect(v.ok).toBe(false);
  expect(v.problems.join(' ')).toMatch(/gives different evidence than the proof records/);
}, 120_000);
