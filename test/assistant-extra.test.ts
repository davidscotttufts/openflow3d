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
});
