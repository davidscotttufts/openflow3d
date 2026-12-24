// The in-page assistant's scenario_schema includes node types registered from
// outside the core (openflow3d/equipment-extra), once they are registered.
import { describe, expect, it } from 'vitest';
import { runSimulationTool } from '../src/assistant/tools.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const types = (schema: any): string[] => schema.properties.nodes.items.oneOf.map((n: any) => n.properties.type.const);
const limits = { maxDuration: 14_400, maxRunMs: 30_000 };

describe('scenario_schema with registered node types', () => {
  it('has the core node types, then also the extra ones after openflow3d/equipment-extra is imported', async () => {
    const before = types(runSimulationTool('scenario_schema', {}, limits));
    expect(before).toContain('track');
    expect(before).not.toContain('stacker');
    await import('../src/equipment-extra/index.js');
    const after = types(runSimulationTool('scenario_schema', {}, limits));
    expect(after).toEqual([...before, 'stacker', 'cubegrid', 'tugger']);
  });

  it('describes a schema registered again in place of another', async () => {
    const { registerNodeSchema } = await import('../src/scenario/kinds.js');
    const { stackerJsonSchema } = await import('../src/equipment-extra/schema.js');
    runSimulationTool('scenario_schema', {}, limits);
    registerNodeSchema('stacker', { ...stackerJsonSchema, description: 'A stacker crane (changed).' });
    const s = runSimulationTool('scenario_schema', {}, limits) as { properties: { nodes: { items: { oneOf: { description?: string; properties: { type: { const: string } } }[] } } } };
    expect(s.properties.nodes.items.oneOf.find((n) => n.properties.type.const === 'stacker')!.description).toBe('A stacker crane (changed).');
    registerNodeSchema('stacker', stackerJsonSchema);
  });
});
