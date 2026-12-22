// The scenario schema as people and models get it (schema/scenario-v1.json,
// the MCP and assistant scenario_schema tools, `openflow3d schema`): every
// property described, with units, while the exported scenarioJsonSchema stays
// as released.
import { describe, expect, it } from 'vitest';
import { scenarioJsonSchema } from '../src/scenario/schema.js';
import { describeScenarioSchema } from '../src/scenario/schema-help.js';
import { runSimulationTool } from '../src/assistant/tools.js';

type S = { description?: string; properties?: Record<string, S>; items?: S; oneOf?: S[]; additionalProperties?: S | boolean };

/** Every property path without a description. */
function undescribed(s: S, path = '$', out: string[] = []): string[] {
  for (const [k, v] of Object.entries(s.properties ?? {})) {
    if (!v.description) out.push(`${path}.${k}`);
    undescribed(v, `${path}.${k}`, out);
  }
  if (s.items) undescribed(s.items, `${path}[]`, out);
  if (s.additionalProperties && typeof s.additionalProperties === 'object') undescribed(s.additionalProperties, `${path}{}`, out);
  for (const [i, f] of (s.oneOf ?? []).entries()) undescribed(f, `${path}|${i}`, out);
  return out;
}

const node = (s: S, type: string) => s.properties!.nodes!.items!.oneOf!.find((n) => (n.properties?.type as { const?: string })?.const === type)!;

describe('the described scenario schema', () => {
  const d = describeScenarioSchema(scenarioJsonSchema) as unknown as S;

  it('describes every property', () => {
    expect(undescribed(d)).toEqual([]);
  });

  it('gives units and conventions for what a model has to fill in', () => {
    expect(d.properties!.duration!.description).toMatch(/seconds/);
    expect(d.properties!.dt!.description).toMatch(/seconds.*Default 0\.02/);
    const track = node(d, 'track');
    expect(track.properties!.speed!.description).toMatch(/m\/s\. Default 0\.8/);
    expect(track.properties!.path!.properties!.heading!.description).toMatch(/degrees.*from \+x toward \+z: 0 = \+x, 90 = \+z/);
    expect(node(d, 'fleet').properties!.speed!.description).toMatch(/m\/s/);
    expect(node(d, 'fleet').properties!.patience!.description).toMatch(/^Seconds/);
    expect(node(d, 'crew').properties!.breaks!.properties!.after!.description).toMatch(/Seconds/);
    expect(node(d, 'station').properties!.processTime!.description).toMatch(/^Seconds per load/);
    expect(node(d, 'dock').properties!.firstAt!.description).toMatch(/seconds/);
    // Lines per order are a count, not seconds.
    expect(d.properties!.demand!.items!.properties!.lines!.description).toMatch(/^Lines \(SKUs\) per order/);
  });

  it('keeps the descriptions the schema has, and leaves the exported schema as it was', () => {
    const before = JSON.stringify(scenarioJsonSchema);
    describeScenarioSchema(scenarioJsonSchema);
    expect(JSON.stringify(scenarioJsonSchema)).toBe(before);
    expect((scenarioJsonSchema.properties.duration as S).description).toBeUndefined();
    expect(node(d, 'track').properties!.spacing!.description).toBe((node(scenarioJsonSchema as unknown as S, 'track').properties!.spacing!.description));
    expect(node(d, 'fleet').description).toBe(node(scenarioJsonSchema as unknown as S, 'fleet').description);
  });

  it('is what the assistant scenario_schema tool gives', () => {
    expect(runSimulationTool('scenario_schema', {}, { maxDuration: 14_400, maxRunMs: 60_000 })).toEqual(d);
  });
});
