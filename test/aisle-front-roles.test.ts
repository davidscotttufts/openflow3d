// Round 1.4 grading fixes: an aisle's front needs a lane for each way loads go, the bare aisle id is refused when F1
// is an out lane, perBand needs levels or bands, and a hint for `sourceKinds` on a workstation.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Simulation, Sink, StorageAisle, vec3 } from '../src/core/index.js';
import { validateScenario, type ScenarioSpec } from '../src/scenario/index.js';

const read = (p: string): ScenarioSpec => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const problems = (s: unknown) => validateScenario(s).map((i) => `${i.path}: ${i.message}`);
const bands = read('docs/cookbook/storage-aisle-bands.json');
const lanes = read('docs/cookbook/storage-aisle-lanes.json');
/** The bands cookbook with the aisle's front set to `front` (its output "out", an order release from it, "back" exits to "aisle"). */
const withFront = (front: unknown[]) => ({ ...bands, nodes: bands.nodes.map((n, i) => (i ? n : { ...n, front })) });

describe('an aisle front with lanes for one way only', () => {
  it('the cookbook pages are valid as they are', () => {
    expect(problems(bands)).toEqual([]);
    expect(problems(lanes)).toEqual([]);
  });

  it('refuses in lanes only when the aisle retrieves (an output, or an order release from it), at nodes[i].front', () => {
    expect(problems(withFront([{ height: 0.8, role: 'in' }]))).toEqual(['nodes[0].front: has no out or both lane, but it has an output']);
    // no output, but an order release takes stock from it
    const released = withFront([{ height: 0.8, role: 'in' }]);
    delete (released.nodes[0] as { output?: string }).output;
    expect(problems(released)).toEqual(['nodes[0].front: has no out or both lane, but demand[0].release.from[0] takes from it']);
    // the lanes cookbook with every lane an in lane
    const allIn = { ...lanes, nodes: lanes.nodes.map((n, i) => (i ? n : { ...n, front: (n as { front: object[] }).front.map((f) => ({ height: (f as { height: number }).height, role: 'in' })) })) };
    expect(problems(allIn).filter((m) => m.startsWith('nodes[0].front:'))).toEqual(['nodes[0].front: has no out or both lane, but demand[0].release.from[0] takes from it']);
  });

  it('refuses out lanes only when anything sends loads to the aisle, at nodes[i].front and where they are sent', () => {
    expect(problems(withFront([{ height: 0.8, role: 'out' }]))).toEqual([
      `nodes[3].exits[0]: "aisle" is F1's in end, an out lane: send loads to an in or both lane`,
      'nodes[0].front: has no in or both lane, but nodes[3].exits[0] sends loads to it',
    ]);
  });

  it('refuses the bare aisle id when F1 is an out lane, as "<aisle>.F<k>.in" of an out lane is, naming the in lanes', () => {
    const s = withFront([{ height: 0.8, role: 'out' }, { height: 2.8, role: 'in' }]);
    expect(problems(s)).toEqual([`nodes[3].exits[0]: "aisle" is F1's in end, an out lane: send loads to an in or both lane ("aisle.F2.in")`]);
    const fixed = { ...s, nodes: s.nodes.map((n, i) => (i === 3 ? { ...n, exits: ['aisle.F2.in'] } : n)) };
    expect(problems(fixed)).toEqual([]);
  });

  it('the aisle refuses in lanes only with an output, and a retrieval without an out lane, with a clear error', () => {
    const sim = new Simulation({ seed: 1 });
    const sink = new Sink(sim, { id: 'sink' });
    expect(() => new StorageAisle(sim, { id: 'a', position: vec3(), levels: 4, bays: 4, output: sink, front: [{ height: 0.8, role: 'in' }] })).toThrow('"a": front has no out or both lane for retrieved loads');
    const b = new StorageAisle(sim, { id: 'b', position: vec3(), levels: 4, bays: 4, front: [{ height: 0.8, role: 'in' }] });
    const load = sim.createLoad();
    b.place(load, 0);
    expect(() => b.retrieve(load)).toThrow('"b": front has no out or both lane for retrieved loads');
  });
});

describe('perBand without levels or bands', () => {
  it('says it needs levels or bands, not "a whole number from 1 to 1"', () => {
    const s = { ...bands, nodes: bands.nodes.map((n, i) => (i ? n : { ...n, shuttle: { perBand: 2 } })) };
    expect(problems(s)).toEqual(['nodes[0].shuttle.perBand: needs levels or bands']);
    const one = { ...bands, nodes: bands.nodes.map((n, i) => (i ? n : { ...n, shuttle: { perBand: 1 } })) };
    expect(problems(one)).toEqual([]);
  });
});

describe('a workstation with sourceKinds', () => {
  it('gets a hint to list it in an order release\'s release.to', () => {
    const g2p = read('docs/cookbook/pass-through.json');
    const s = { ...g2p, nodes: g2p.nodes.map((n) => (n.id === 'ws1' ? { ...n, sourceKinds: ['stock'] } : n)) };
    const i = g2p.nodes.findIndex((n) => n.id === 'ws1');
    expect(problems(s)).toEqual([`nodes[${i}].sourceKinds: unknown field for workstation (to send totes to a workstation, list it in an order release's \`release.to\`; see docs/equipment.md#workstation)`]);
  });
});
