// Ids across a composed site: a lift level's in end is no destination (the
// engine routes loads to nodes, and the lift is the node), and a "/id" that
// is far too long is refused before anything else looks at it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ComposeError, composeScenario, type SiteSpec } from '../src/compose/index.js';
import { Simulation, buildScenario, validateScenario } from '../src/core/index.js';

type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const lift = (): Loose => JSON.parse(readFileSync('examples/scenarios/lift-three-levels.json', 'utf8'));
const why = (f: () => unknown): string[] => {
  try {
    f();
  } catch (e) {
    if (e instanceof ComposeError) return e.issues.map((i) => `${i.path}: ${i.message}`);
    throw e;
  }
  throw new Error('nothing was thrown');
};

describe("a lift level's in end as a destination", () => {
  it('is refused by the scenario checks, naming the lift to send it to', () => {
    const s = lift();
    s.nodes[1].load.dest = 'vl.L2.in';
    expect(validateScenario(s as never).map((i) => `${i.path}: ${i.message}`)).toEqual(['nodes[1].load.dest: "vl.L2.in" is a lift level\'s in end, which a load can\'t be sent to: send it to the lift, "vl"']);
    s.nodes[1].load.dest = ['ground', 'vl.L3.in'];
    expect(validateScenario(s as never).map((i) => i.path)).toEqual(['nodes[1].load.dest[1]']);
    delete s.nodes[1].load.dest;
    s.nodes[1].load.route = ['vl.L1.in'];
    expect(validateScenario(s as never).map((i) => i.path)).toEqual(['nodes[1].load.route[0]']);
  });

  it('was what the engine ignores: the lift itself is a node it routes to', () => {
    const s = lift();
    s.nodes[1].load.dest = 'vl';
    expect(validateScenario(s as never)).toEqual([]);
    const sim = new Simulation({ seed: 1 });
    buildScenario(sim, s as never);
    sim.run(60);
    expect(sim.warnings.filter((w) => w.includes('not the id of any node'))).toEqual([]);
    expect(sim.hasId('vl.L2.in')).toBe(false);
  });

  it('is refused when composing, as "/<lift>.L<k>.in" with the fragment\'s field and as a plain id', () => {
    const cell = { compose: 1, kind: 'fragment', nodes: lift().nodes.slice(2) };
    const feed = (dest: string) => ({ compose: 1, kind: 'fragment', nodes: [{ type: 'source', id: 'arrivals', output: 'end', interval: 20, load: { dest } }, { type: 'sink', id: 'end' }] });
    const site = (dest: string) => ({ compose: 1, kind: 'site', fragments: { cell, feed: feed(dest) }, use: [{ id: 'cell', fragment: 'cell' }, { id: 'in', fragment: 'feed' }] }) as unknown as SiteSpec;
    expect(composeScenario(site('/cell:vl')).nodes.find((n) => n.id === 'in:arrivals')).toMatchObject({ load: { dest: 'cell:vl' } });
    expect(why(() => composeScenario(site('/cell:vl.L2.in')))).toEqual(['fragments.feed.nodes[0].load.dest: "/cell:vl.L2.in" is a lift level\'s in end, which a load can\'t be sent to: send it to the lift, "/cell:vl"']);
    const plain = { compose: 1, kind: 'site', fragments: { cell: { ...cell, nodes: [...cell.nodes, ...feed('vl.L2.in').nodes] } }, use: [{ id: 'cell', fragment: 'cell' }] } as unknown as SiteSpec;
    expect(why(() => composeScenario(plain))).toEqual([expect.stringMatching(/^composed scenario: nodes\[\d+\]\.load\.dest: "cell:vl\.L2\.in" is a lift level's in end, which a load can't be sent to: send it to the lift, "cell:vl" \(from fragments\.cell\.nodes\[\d+\]\)$/)]);
  });
});

describe('a "/id" in a fragment', () => {
  it('is refused early when over 512 characters, and quoted only in part', () => {
    const long = `/end:${'x'.repeat(1_000_000)}`;
    const site = { compose: 1, kind: 'site', fragments: { f: { compose: 1, kind: 'fragment', nodes: [{ type: 'source', id: 's', output: 'k', interval: 2, load: { dest: long } }, { type: 'sink', id: 'k' }] } }, use: [{ id: 'a', fragment: 'f' }] } as unknown as SiteSpec;
    const t = performance.now();
    const found = why(() => composeScenario(site));
    expect(performance.now() - t).toBeLessThan(250);
    expect(found).toEqual([`fragments.f.nodes[0].load.dest: "/end:${'x'.repeat(35)}…" is 1000004 characters after the "/": a node's id in the composed site is at most 512`]);
    // 512 is still read as an id: here one the site does not have.
    (site as Loose).fragments.f.nodes[0].load.dest = `/a:${'k'.repeat(510)}`;
    expect(why(() => composeScenario(site))[0]).toMatch(/names a node the composed site does not have/);
  });
});
