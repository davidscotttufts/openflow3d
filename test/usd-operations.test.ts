// An OpenUSD stage of a site run with its operations file carries that file beside the scenario
// (customLayerData.openflow3dOperations), so importUsd gives the site back whole and it runs the same.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { operationsTimeline, runOperations } from '../src/operations/index.js';
import { exportAnimatedUSD, packUSDZ } from '../src/usd/index.js';
import { importUsd } from '../src/usd/import/index.js';

const json = (f: string) => JSON.parse(readFileSync(new URL(`../examples/operations/${f}`, import.meta.url), 'utf8'));
const scenario = json('forklift-dock.json');
const operations = json('forklift-dock-operations.json');
const errors = <P extends { severity: string }>(r: { problems: P[] }): P[] => r.problems.filter((p) => p.severity === 'error');

describe('the operations file in a stage', () => {
  it('goes out with scenario: true and comes back with importUsd, from USDA and USDZ, and runs the same', () => {
    const stage = exportAnimatedUSD(operationsTimeline(scenario, operations), { start: 0, end: 2, fps: 1, scenario: true });
    expect(stage.usda).toContain('string openflow3dOperations = ');
    for (const r of [importUsd(stage.usda), importUsd(packUSDZ([['scene.usda', stage.usda]]))]) {
      expect(errors(r)).toEqual([]);
      expect(r.operations).toEqual(operations);
      const a = runOperations(r.scenario, r.operations, { duration: 1800 }).sim.metrics.snapshot();
      expect(a).toEqual(runOperations(scenario, operations, { duration: 1800 }).sim.metrics.snapshot());
    }
  });

  it('is not written without scenario: true, nor for a scenario alone', () => {
    expect(exportAnimatedUSD(operationsTimeline(scenario, operations), { start: 0, end: 1, fps: 1 }).usda).not.toContain('openflow3dOperations');
    const alone = exportAnimatedUSD(scenario, { start: 0, end: 1, fps: 1, scenario: true });
    expect(alone.usda).not.toContain('openflow3dOperations');
    expect(importUsd(alone.usda).operations).toBeUndefined();
  });

  it('reports a damaged or invalid file and leaves it out where it cannot be read', () => {
    const usda = exportAnimatedUSD(operationsTimeline(scenario, operations), { start: 0, end: 1, fps: 1, scenario: true }).usda;
    const line = usda.split('\n').find((l) => l.includes('openflow3dOperations'))!;
    const swap = (text: string) => usda.replace(line, `        string openflow3dOperations = ${JSON.stringify(text)}`);
    const bad = importUsd(swap('{"operations": 1, '));
    expect(bad.operations).toBeUndefined();
    expect(errors(bad).map((p) => p.message)).toEqual([expect.stringMatching(/^customLayerData\.openflow3dOperations is not valid JSON/)]);
    expect(errors(importUsd(swap('[1]'))).map((p) => p.message)).toEqual(['customLayerData.openflow3dOperations must be a JSON object']);
    const wrong = importUsd(swap(JSON.stringify({ ...operations, yards: 3 })));
    expect(errors(wrong).map((p) => `${p.path}: ${p.message}`)).toEqual(['operations:yards: must be a list']);
  });
});
