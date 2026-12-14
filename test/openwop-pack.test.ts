import { describe, expect, it } from 'vitest';

// Node modules through variables: the project has no Node type declarations.
const { readFileSync } = (await (import('node:fs' as string) as Promise<any>)) as { readFileSync: (p: unknown, e: string) => string };

const pack = JSON.parse(readFileSync(new URL('../integrations/openwop/proof-carrying-twin.pack.json', import.meta.url), 'utf8'));
const tools: string = readFileSync(new URL('../bin/mcp-tools.mjs', import.meta.url), 'utf8');

// The structural rules of OpenWOP's workflow-chain-pack-manifest.schema.json (v2) that this pack relies on.
describe('OpenWOP workflow pack (draft)', () => {
  it('has the manifest fields and patterns the schema requires', () => {
    expect(pack.kind).toBe('workflow-chain');
    expect(pack.name).toMatch(/^(core|vendor|community|private)\.[a-z][a-z0-9_-]*(\.[a-z][a-zA-Z0-9_-]*)+$/);
    expect(pack.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(typeof pack.engines.openwop).toBe('string');
    expect(pack.chains.length).toBeGreaterThan(0);
  });

  it('every chain is a connected DAG of pinned node types, with loopbacks only from a gate that offers refine', () => {
    for (const c of pack.chains) {
      expect(c.chainId).toMatch(/^[A-Za-z0-9._~:-]{1,128}$/);
      const ids: string[] = c.dag.nodes.map((n: { id: string }) => n.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const n of c.dag.nodes) expect(n.typeId, n.id).toMatch(/^[a-z][A-Za-z0-9.-]*@\d+\.\d+\.\d+$/);
      for (const e of c.dag.edges) {
        expect(ids).toContain(e.from);
        expect(ids).toContain(e.to);
        if (e.loopback) {
          const gate = c.dag.nodes.find((n: { id: string }) => n.id === e.from);
          expect(gate.typeId).toMatch(/^core\.approvalGate@/);
          expect(gate.config.actions).toContain(e.loopback.on);
          expect(e.loopback.maxIterations).toBeGreaterThan(0);
          expect(ids.indexOf(e.to)).toBeLessThan(ids.indexOf(e.from)); // back to an ancestor
        }
      }
      // Without the loopbacks, no edge goes backwards (the nodes are listed in order).
      for (const e of c.dag.edges) if (!e.loopback) expect(ids.indexOf(e.from)).toBeLessThan(ids.indexOf(e.to));
    }
  });

  it('every chain shows its proof at the review gate and publishes the page with it (build_scene_page takes `proof`)', () => {
    expect(tools).toMatch(/proof: \{ type: 'object', description: "The scenario's proof/);
    for (const c of pack.chains) {
      const node = (id: string) => c.dag.nodes.find((n: { id: string }) => n.id === id);
      const proof = c.chainId.endsWith('size-a-line') ? '${nodes.size.output.proof}' : '${nodes.prove.output}';
      expect(node('review').inputs.proof, c.chainId).toBe(proof);
      expect(node('publish').config.arguments.proof, c.chainId).toBe(proof);
    }
    // size_line takes a distribution for the process time, so the chain must too.
    expect(pack.chains[1].parameters.properties.processTime.type).toEqual(['number', 'object']);
  });

  it('typed parameters reach a node as whole-value tokens, so they keep their type (number, distribution object)', () => {
    // OpenWOP's chain-pack spec: a string that is exactly one {{params.x}} token resolves to the parameter's typed
    // value; a token with text around it is turned into a string, which size_line refuses.
    for (const c of pack.chains)
      for (const n of c.dag.nodes)
        for (const [k, v] of Object.entries(n.config.arguments ?? {})) {
          if (typeof v !== 'string' || !v.includes('{{params.')) continue;
          const m = /^\{\{params\.([A-Za-z0-9_]+)\}\}$/.exec(v);
          expect(m, `${c.chainId} ${n.id}.${k}`).not.toBeNull();
          expect(Object.keys(c.parameters.properties), `${c.chainId} ${n.id}.${k}`).toContain(m![1]);
        }
    const size = pack.chains[1].dag.nodes.find((n: { id: string }) => n.id === 'size');
    expect(size.config.arguments).toEqual({ demandPerHour: '{{params.demandPerHour}}', processTime: '{{params.processTime}}' });
  });

  it('brief-to-proven-twin proves only a draft that validates (the validate result was never read)', () => {
    const edge = pack.chains[0].dag.edges.find((e: { from: string; to: string }) => e.from === 'validate' && e.to === 'prove');
    // EdgeCondition (workflow-definition.schema.json v2): truthy takes `left` and no `right`.
    expect(edge.condition).toEqual({ type: 'truthy', left: 'output.valid' });
    // validate_scenario's result is { valid: true } or { valid: false, issues }.
    expect(tools).toMatch(/return issues\.length \? \{ valid: false, issues \} : \{ valid: true \};/);
  });

  it('calls only MCP tools the server has', () => {
    for (const c of pack.chains)
      for (const n of c.dag.nodes)
        if (n.typeId.startsWith('core.openwop.mcp.invoke-tool@')) expect(tools, n.config.tool).toContain(`name: '${n.config.tool}'`);
  });
});
