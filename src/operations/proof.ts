import { type Proof, type ProofOptions, type ProofSite, type ProofVerification, proveWith, verifyWith } from '../ai/proof.js';
import { Simulation } from '../core/simulation.js';
import type { EquipmentRecord } from '../scenario/equipment.js';
import { canonicalJson, scenarioDigest, sha256Hex } from '../scenario/fingerprint.js';
import { buildOperations, validateOperationsKpis } from './build.js';
import { operationsChecks } from './checks.js';
import type { OperationsSpec } from './spec.js';
import { validateOperations } from './validate.js';

function siteOf(operations: unknown): ProofSite {
  const ops = operations as OperationsSpec;
  const isObject = !!operations && typeof operations === 'object' && !Array.isArray(operations);
  return {
    // As for the scenario: without its "$schema", which changes nothing in a run.
    digest: isObject ? scenarioDigest(operations) : sha256Hex(canonicalJson(operations)),
    issues: (scenario) => validateOperations(operations, scenario),
    build: (sim, spec) => {
      const built = buildOperations(sim, spec, ops);
      return { ...built, spec: { ...built.spec, kpis: [...(spec.kpis ?? []), ...(ops.kpis ?? [])] } };
    },
    kpiIssues: (spec) => {
      const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams });
      return validateOperationsKpis(sim, buildOperations(sim, spec, ops));
    },
    kpiNames: (spec) => [...(spec.kpis ?? []), ...(ops.kpis ?? [])].map((k) => k.name),
    staticChecks: (spec) => operationsChecks(spec, ops),
    creators: (isObject && Array.isArray(ops.pickAreas) ? ops.pickAreas : []).map((a) => a.id),
  };
}

/**
 * `proveScenario` (openflow3d/ai) for a scenario with its operations file: the
 * evidence for the KPIs of both. The proof names the operations file by its
 * digest, and holds only together with it.
 */
export function proveSite(scenario: unknown, operations: unknown, opts: ProofOptions = {}): Proof {
  return proveWith(scenario, opts, siteOf(operations));
}

/** `verifyProof` (openflow3d/ai) for a proof from `proveSite`: does the work again with both files. */
export function verifySiteProof(scenario: unknown, operations: unknown, proof: Proof, opts: { full?: boolean; equipment?: EquipmentRecord[] } = {}): ProofVerification {
  return verifyWith(scenario, proof, opts, siteOf(operations));
}
