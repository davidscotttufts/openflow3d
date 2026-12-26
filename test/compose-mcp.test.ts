// The compose_scenario and merge_scenarios MCP tools: a site by path or inline,
// fragment files read only as compose files, merges with conflicts. Needs `npm run build`.
import { afterEach, describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { breathe } from './helpers/yielding.js';
type Loose = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const mod = (m: string): Promise<Loose> => import(/* @vite-ignore */ m);
const built = distFresh();
const { handlers: h } = built ? await mod(new URL('../bin/mcp-tools.mjs', import.meta.url).pathname) : { handlers: {} as Loose };
afterEach(breathe);

const base = { version: 1, nodes: [{ type: 'source', id: 's', output: 't', rate: 60 }, { type: 'track', id: 't', path: { start: [0, 0.8, 0], segments: [{ straight: 4 }] }, speed: 1, exits: ['k'] }, { type: 'sink', id: 'k' }] };
const change = (f: (s: Loose) => void) => {
  const s = JSON.parse(JSON.stringify(base));
  f(s);
  return s;
};

describe.skipIf(!built)('compose_scenario', () => {
  it('composes the example site by path, its fragment files read beside it, with provenance', async () => {
    const r = await h.compose_scenario({ sitePath: 'examples/compose/site.json' });
    expect(r.nodes).toBe(7);
    expect(r.scenario.nodes.map((n: Loose) => n.id)).toEqual(['in:arrivals', 'in:belt', 'cell:in-belt', 'cell:pack', 'cell:out-belt', 'out:belt', 'out:ship']);
    expect(r.provenance).toMatchObject({ tool: 'compose_scenario', siteHash: expect.stringMatching(/^[0-9a-f]{8}$/) });
    expect((await h.validate_scenario({ scenario: r.scenario })).valid).toBe(true);
  });

  it('composes a site of bricks, one naming a node of another, and names the field when the node is missing', async () => {
    const { bricksSite } = await import('./helpers/bricks-site.js');
    const r = await h.compose_scenario({ site: bricksSite('end:done') });
    expect(r.nodes).toBe(4);
    expect(r.scenario.nodes[0].load.dest).toBe('end:done');
    expect((await h.validate_scenario({ scenario: r.scenario })).valid).toBe(true);
    await expect(h.compose_scenario({ site: bricksSite('end:don') })).rejects.toThrow(/nodes\[0\]\.load\.dest: "\/end:don" names a node the composed site does not have/);
  });

  it('names the problems, and reads no file that is not a compose fragment', async () => {
    const site = { compose: 1, kind: 'site', fragments: { f: 'examples/compose/infeed.json' }, use: [{ id: 'a', fragment: 'g' }] };
    await expect(h.compose_scenario({ site })).rejects.toThrow('use[0].fragment: unknown fragment "g"');
    await expect(h.compose_scenario({ site: { ...site, fragments: { f: 'package.json' } } })).rejects.toThrow('fragments.f: could not read "package.json": path "package.json": the file does not hold a compose fragment');
    await expect(h.compose_scenario({ sitePath: 'examples/scenarios/goods-to-person.json' })).rejects.toThrow('does not hold a compose site');
    await expect(h.compose_scenario({})).rejects.toThrow('Give `site` (an object) or `sitePath` (a .json file).');
  });
});

describe.skipIf(!built)('merge_scenarios', () => {
  it('merges cleanly, or lists conflicts with no merged scenario unless prefer is given', async () => {
    const ok = await h.merge_scenarios({ base, ours: change((s) => (s.nodes[1].speed = 2)), theirs: change((s) => (s.nodes[0].rate = 90)) });
    expect(ok).toMatchObject({ clean: true, conflicts: [], issues: [] });
    expect([ok.merged.nodes[0].rate, ok.merged.nodes[1].speed]).toEqual([90, 2]);
    expect(Object.keys(ok.provenance.scenarioHashes)).toEqual(['base', 'ours', 'theirs']);
    const ours = change((s) => (s.nodes[1].speed = 2));
    const theirs = change((s) => (s.nodes[1].speed = 3));
    const c = await h.merge_scenarios({ base, ours, theirs });
    expect(c).toMatchObject({ clean: false, merged: null, conflicts: [{ path: 'nodes[id=t].speed', kind: 'both-changed', base: 1, ours: 2, theirs: 3 }] });
    const p = await h.merge_scenarios({ base, ours, theirs, prefer: 'theirs' });
    expect(p.merged.nodes[1].speed).toBe(3);
    expect(p.conflicts[0].resolved).toBe('theirs');
    // A side by path.
    const same = await h.merge_scenarios({ base: { path: 'examples/scenarios/goods-to-person.json' }, ours: { path: 'examples/scenarios/goods-to-person.json' }, theirs: { path: 'examples/scenarios/goods-to-person-5-stations.json' } });
    expect(same.clean).toBe(true);
    await expect(h.merge_scenarios({ base, ours, theirs, prefer: 'mine' })).rejects.toThrow(/prefer/);
  });
});
