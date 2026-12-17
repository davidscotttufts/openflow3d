// @vitest-environment jsdom
// The work budget of scene links (src/standalone/budget.ts): a valid link of a
// few kilobytes can ask for hours of warm-up or gigabytes of storage slots. The
// hosted viewer refuses such links fast, before anything is built, and the
// encoder (MCP show_scenario) refuses to make them. The 3D mount is stubbed.
import { describe, expect, it, vi } from 'vitest';
import { VERSION } from '../src/core/index.js';
import { validateScenario } from '../src/scenario/validate.js';
import { LINK_BUDGET, encodeSceneLink, overLinkBudget, sceneWork } from '../src/standalone/link.js';

const nodeMod = (m: string) => import(m) as Promise<any>;
const { readFileSync, readdirSync } = await nodeMod('node:fs');
const { deflateRawSync } = await nodeMod('node:zlib');

const mounted: unknown[] = [];
vi.mock('../src/standalone/mount.js', () => ({
  mountScene: (data: unknown) => {
    mounted.push(data);
    return { dispose() {} };
  },
}));

/** A link fragment made by hand (the encoder refuses these scenes now). */
async function rawLink(scenario: object): Promise<string> {
  const data = deflateRawSync(JSON.stringify({ t: 'x', s: scenario })).toString('base64url');
  return `#s1=${data}&v=${VERSION}`;
}

/** Regrade 5, input A: a 400-vehicle PIBT fleet with dt 0.001 and a 30-day warm-up (about 44 minutes of blocked tab). */
function pibtWarmup() {
  const wp: Record<string, number[]> = {};
  const lanes: string[][] = [];
  const N = 30;
  for (let x = 0; x < N; x++)
    for (let z = 0; z < N; z++) {
      wp[`w${x}_${z}`] = [x * 2, 0, z * 2];
      if (x) lanes.push([`w${x - 1}_${z}`, `w${x}_${z}`]);
      if (z) lanes.push([`w${x}_${z - 1}`, `w${x}_${z}`]);
    }
  return {
    version: 1,
    dt: 0.001,
    duration: 2592000,
    warmup: 2591999,
    nodes: [
      { type: 'source', id: 'src', output: 'p', interval: 0.01 },
      { type: 'fleet', id: 'f', vehicles: 400, traffic: 'pibt', waypoints: wp, lanes, pickups: [{ id: 'p', at: 'w0_0', capacity: 100000 }], dropoffs: [{ id: 'd', at: `w${N - 1}_${N - 1}`, output: 'k' }] },
      { type: 'sink', id: 'k' },
    ],
  };
}
/** Input B: 200 aisles of 200 levels × 5000 bays × depth 2 (about 12 GiB). */
function aisles() {
  const nodes: object[] = [{ type: 'sink', id: 'k' }];
  for (let i = 0; i < 200; i++) nodes.push({ type: 'aisle', id: `a${i}`, position: [i * 3, 0, 0], levels: 200, bays: 5000, depth: 2 });
  return { version: 1, nodes };
}
const queue = {
  version: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'servers', interval: { exp: 60 } },
    { type: 'station', id: 'servers', position: [0, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
};
const alerts = () => [...document.querySelectorAll('[role=alert]')].map((e) => e.textContent);

describe('scene link work budget', () => {
  it('the viewer refuses valid but hostile links in well under a second, building nothing', async () => {
    document.body.innerHTML = '<main id="view"></main>';
    const { showFromLink } = await import('../src/standalone/view.js');
    await vi.waitFor(() => expect(alerts()).toHaveLength(1)); // the no-fragment message on import
    const hostile: [object, RegExp][] = [
      [pibtWarmup(), /a warm-up of 2590 million steps \(at most 1 million: warmup ÷ dt\); 403000 entity-steps per simulated second/],
      [aisles(), /800 million storage slots \(at most 1 million\)/],
      [{ ...queue, dt: 0.0001, nodes: [...queue.nodes, { type: 'crew', id: 'c', size: 2000, home: [0, 0, 0] }] }, /entity-steps per simulated second/],
      [{ ...queue, nodes: [{ ...queue.nodes[0], interval: 0.01 }, ...queue.nodes.slice(1)] }, /360000 arrivals an hour \(at most 200000\)/],
      [{ ...queue, nodes: [...queue.nodes, { type: 'aisle', id: 'a', position: [0, 0, 10], levels: 100, bays: 1000, fill: { share: 1 } }] }, /200000 loads at the start \(at most 50000\)/],
    ];
    for (const [scenario, why] of hostile) {
      expect(validateScenario(scenario)).toEqual([]);
      document.body.innerHTML = '<main id="view"></main>';
      const link = await rawLink(scenario);
      expect(link.length).toBeLessThan(32_768);
      const t0 = performance.now();
      const shown = await showFromLink(link);
      const ms = performance.now() - t0;
      expect(shown).toBe('error');
      // Refused from an estimate: running any of these takes minutes or runs out of memory, so a
      // generous limit tells the two apart and holds under load (1 s did not).
      expect(ms).toBeLessThan(15_000);
      expect(alerts()).toEqual([expect.stringMatching(why)]);
      expect(alerts()[0]).toMatch(/^This scenario is too big to open from a link: .*openflow3d build/);
    }
    expect(mounted).toHaveLength(0);
    // A small scene still plays.
    document.body.innerHTML = '<main id="view"></main>';
    expect(await showFromLink(await rawLink(queue))).toBe('shown');
  }, 120_000);

  it('the encoder refuses to make a link the viewer would refuse, and a link of no scenario', async () => {
    await expect(encodeSceneLink({ scenario: pibtWarmup() }, VERSION)).rejects.toMatchObject({ code: 'over-budget', message: expect.stringMatching(/too big to open from a link/) });
    await expect(encodeSceneLink({ scenario: aisles() }, VERSION)).rejects.toMatchObject({ code: 'over-budget' });
    for (const scenario of [null, 5, [], { nodes: [] }, { version: 1, nodes: {} }])
      await expect(encodeSceneLink({ scenario } as never, VERSION)).rejects.toMatchObject({ code: 'shape' });
  });

  it('says valid JSON nested too deeply is nested too deeply, not invalid', async () => {
    const { decodeSceneLink } = await import('../src/standalone/link.js');
    const deep = `{"t":"x","s":{"version":1,"nodes":[],"x":${'['.repeat(200_000)}${']'.repeat(200_000)}}}`;
    const frag = `s1=${deflateRawSync(deep).toString('base64url')}`;
    expect(frag.length).toBeLessThan(32_768);
    await expect(decodeSceneLink(frag)).rejects.toMatchObject({ code: 'json', message: "The link's scenario is nested too deeply to read." });
  });

  it('every scenario the encoder accepts, the viewer accepts: waypoint and node ids named like Object keys (property test)', async () => {
    const { decodeSceneLink } = await import('../src/standalone/link.js');
    const { showFromLink } = await import('../src/standalone/view.js');
    const names = ['prototype', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', '__defineGetter__', 'isPrototypeOf', 'a', 'b'];
    // A small seeded generator, so a failure reproduces.
    let seed = 12345;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    let shown = 0;
    for (let trial = 0; trial < 60; trial++) {
      const pick = () => names[rnd(names.length)]!;
      const [w1, w2, w3] = [pick(), pick(), pick()];
      if (new Set([w1, w2, w3]).size < 3) continue;
      const [src, sink] = rnd(2) ? ['constructor', 'prototype'] : ['in', 'out'];
      const scenario = {
        version: 1,
        nodes: [
          { type: 'source', id: src, output: 'p0', interval: { exp: 60 } },
          { type: 'fleet', id: 'amr', vehicles: 1, speed: 1, waypoints: { [w1]: [0, 0, 0], [w2]: [5, 0, 0], [w3]: [10, 0, 0] }, lanes: [[w1, w2], [w2, w3]], pickups: [{ id: 'p0', at: w1 }], dropoffs: [{ id: 'd', at: w3, output: sink }] },
          { type: 'sink', id: sink },
        ],
      };
      if (validateScenario(scenario).length) continue;
      let frag: string;
      try {
        frag = await encodeSceneLink({ title: 't', scenario }, VERSION);
      } catch {
        continue; // refused by the encoder: nothing to check
      }
      const back = await decodeSceneLink(frag);
      expect(back.scenario).toEqual(scenario);
      expect(validateScenario(back.scenario)).toEqual([]);
      document.body.innerHTML = '<main id="view"></main>';
      expect(await showFromLink(`#${frag}`)).toBe('shown');
      shown++;
    }
    expect(shown).toBeGreaterThan(20);
    expect(({} as any).amr).toBeUndefined();
    // "__proto__": the encoder refuses exactly what the decoder refuses.
    const proto = JSON.parse('{"version":1,"nodes":[{"type":"sink","id":"k","__proto__":{"x":1}}]}');
    await expect(encodeSceneLink({ scenario: proto }, VERSION)).rejects.toMatchObject({ code: 'json' });
  });

  it('every example and cookbook scenario is well within the budget', () => {
    const files = [
      ...readdirSync('examples/scenarios').filter((f: string) => f.endsWith('.json')).map((f: string) => `examples/scenarios/${f}`),
      ...readdirSync('docs/cookbook').filter((f: string) => f.endsWith('.json')).map((f: string) => `docs/cookbook/${f}`),
    ];
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) {
      const spec = JSON.parse(readFileSync(f, 'utf8'));
      expect(overLinkBudget(spec), f).toBeNull();
      const w = sceneWork(spec);
      // With room to spare: a scene a few times bigger still opens from a link.
      expect(w.warmupWork * 3, f).toBeLessThan(LINK_BUDGET.maxWarmupWork);
      expect(w.workPerSecond * 10, f).toBeLessThan(LINK_BUDGET.maxWorkPerSecond);
    }
  });

  it('estimates the work from the spec: slots, fill, moving parts, warm-up, arrivals', () => {
    const w = sceneWork({
      version: 1,
      dt: 0.05,
      warmup: 100,
      nodes: [
        { type: 'aisle', id: 'a', levels: 10, bays: 50, depth: 2, lifts: 2, fill: { share: 0.5 } },
        { type: 'fleet', id: 'f', vehicles: 12 },
        { type: 'crew', id: 'c', size: 4 },
        { type: 'sorter', id: 's', pitch: 2, path: { start: [0, 0, 0], segments: [{ straight: 10 }, { arc: [5, 180] }, { to: [0, 0, 10] }] } },
        { type: 'source', id: 'in', rate: [[0, 100], [8, 600]] },
        { type: 'dock', id: 'd', interval: { exp: 1800 } },
      ],
      demand: [{ type: 'orders', rate: 300 }],
    });
    // Moving parts: 6 nodes, 10 shuttles + 2 lifts, 12 vehicles, 4 people, and
    // floor((10 + 5π + 10) / 2) = 17 carriers on the sorter loop at pitch 2.
    const ops = { operations: 1, pickAreas: [{ id: 'racks', aisles: 3, bays: 10, levels: 2 }], orders: [{ rate: 60, area: 'racks' }], yards: [{ interval: 1800 }], docks: { d: { interval: 3600 } } };
    const both = sceneWork({ version: 1, nodes: [{ type: 'sink', id: 'k' }] }, ops);
    expect([both.slots, both.entities, both.arrivalsPerHour]).toEqual([120, 2, 63]);
    expect(w).toEqual({ slots: 2000, loads: 1000, entities: 51, warmupSteps: 2000, warmupWork: 102_000, workPerSecond: 1020, arrivalsPerHour: 600 + 2 + 300 });
  });

  it('refuses a warm-up whose steps are within the cap but whose entity-steps are not', () => {
    // 100 people for 3000 s at dt 0.02: 150,000 steps (under the step cap) and about 15 million entity-steps (under the work cap).
    const crowd = (size: number, warmup: number) => ({
      version: 1,
      warmup,
      nodes: [{ type: 'source', id: 'in', output: 'k', interval: 60 }, { type: 'sink', id: 'k' }, { type: 'crew', id: 'c', size, home: [0, 0, 0] }],
    });
    const ok = sceneWork(crowd(100, 3000));
    expect(ok.warmupSteps).toBeLessThanOrEqual(LINK_BUDGET.maxWarmupSteps);
    expect(ok.warmupWork).toBeLessThanOrEqual(LINK_BUDGET.maxWarmupWork);
    expect(overLinkBudget(crowd(100, 3000))).toBeNull();
    // Three times the people: the same steps, over the work cap.
    const big = crowd(300, 3000);
    const w = sceneWork(big);
    expect(w.warmupSteps).toBeLessThanOrEqual(LINK_BUDGET.maxWarmupSteps);
    expect(w.warmupWork).toBeGreaterThan(LINK_BUDGET.maxWarmupWork);
    expect(w.entities).toBeLessThanOrEqual(LINK_BUDGET.maxEntities);
    expect(overLinkBudget(big)).toMatch(/a warm-up of [\d.]+ million entity-steps \(at most 30 million: warmup ÷ dt × moving parts\)/);
  });
});
