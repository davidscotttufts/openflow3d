// A proof made by openflow3d 1.2.0 (written by the published 1.2.0 package, seeds 1-3) of a scenario
// with docks, forklifts and a tilt-tray sorter still verifies in full: reading equipment pose state
// (equipmentPose) is read-only and changes no figure.
import { expect, it } from 'vitest';
import { verifyProof, type Proof } from '../src/ai/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const SCENARIO = read('examples/scenarios/distribution-centre.json');
const PROOF: Proof = read('test/fixtures/proof-1.2.0/distribution-centre.proof.json');

it('verifies a 1.2.0 proof of a scenario with docks, forklifts and a sorter, re-proving it in full', () => {
  expect(PROOF.engine).toBe('1.2.0');
  const v = verifyProof(SCENARIO, PROOF, { full: true });
  expect(v.problems).toEqual([]);
  expect(v.ok).toBe(true);
}, 120_000); // a full re-proof: three seeds and the reference run
