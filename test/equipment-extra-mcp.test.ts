// The MCP server and openflow3d/equipment-extra: scenario_schema gives the
// schema with the extra nodes when asked (file "scenario-extra"), and
// show_scenario gives no viewer link for a scenario with them, saying why and
// what to call instead. Runs the built server tools (dist/).
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const built = distFresh();
const mcp = built ? await mod(new URL('../bin/mcp-tools.mjs', import.meta.url).pathname) : null;
const example = (f: string) => JSON.parse(readFileSync(new URL(`../examples/equipment-extra/${f}`, import.meta.url), 'utf8'));
const nodeTypes = (s: any) => s.properties.nodes.items.oneOf.map((n: any) => n.properties.type.const);

describe.skipIf(!built)('MCP tools with openflow3d/equipment-extra', () => {
  it('scenario_schema: "scenario-extra" adds the stacker, cube-grid and tugger nodes, described; the default is unchanged', async () => {
    const tool = mcp.TOOLS.find((t: any) => t.name === 'scenario_schema');
    expect(tool.inputSchema.properties.file.enum).toEqual(['scenario', 'operations', 'scenario-extra']);
    const plain = await mcp.handlers.scenario_schema({});
    const extra = await mcp.handlers.scenario_schema({ file: 'scenario-extra' });
    expect(nodeTypes(plain)).not.toContain('stacker');
    expect(nodeTypes(extra)).toEqual([...nodeTypes(plain), 'stacker', 'cubegrid', 'tugger']);
    expect(extra.$id).toMatch(/scenario-extra-v1\.json$/);
    // The same schema as the file in schema/, with the server's descriptions on top.
    const file = JSON.parse(readFileSync(new URL('../schema/scenario-extra-v1.json', import.meta.url), 'utf8'));
    expect(nodeTypes(extra)).toEqual(nodeTypes(file));
    expect(await mcp.handlers.scenario_schema({ file: 'scenario' })).toEqual(plain);
  });

  it('show_scenario: no link for a scenario with extra nodes, and a linkProblem naming the entry and build_scene_page', async () => {
    const r = await mcp.handlers.show_scenario({ scenario: example('stacker-crane.json') });
    expect(r.link).toBeNull();
    expect(r.linkProblem).toMatch(/^This scenario has stacker nodes \(openflow3d\/equipment-extra, experimental\), which the chat's view and the hosted viewer don't draw: call build_scene_page/);
    expect(r.scene.scenario.nodes.some((n: any) => n.type === 'stacker')).toBe(true);
    const plain = await mcp.handlers.show_scenario({ scenario: { version: 1, nodes: [{ type: 'source', id: 'a', output: 'b', interval: 60 }, { type: 'sink', id: 'b' }] } });
    expect(plain.link).toMatch(/#s1=/);
    expect(plain.linkProblem).toBeUndefined();
  });
});
