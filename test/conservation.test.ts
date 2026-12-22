import { describe, expect, it } from 'vitest';
import { Path, Simulation, Sink, Source, Station, runScenario, vec3 } from '../src/core/index.js';
import { PROOF_ENGINE, PROOF_REVISION, conservation, conservationLine, proofDigest, proveScenario, verifyProof, type Proof } from '../src/ai/index.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';
import { runScenarioYielding } from './helpers/yielding.js';

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync, readdirSync, mkdtempSync, writeFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const root = new URL('../', import.meta.url).pathname;
const json = (p: string) => JSON.parse(readFileSync(join(root, p), 'utf8'));

/** A source onto a belt into a station into a sink; the belt is short and slow enough to hold loads. */
function line(seed = 1, interval = 6) {
  const sim = new Simulation({ seed, dt: 0.1 });
  const out = new Sink(sim, { id: 'out' });
  const st = new Station(sim, { id: 'st', position: vec3(10, 0.8, 0), processTime: 5, output: out });
  const belt = sim.track({ id: 'belt', path: Path.line(vec3(0, 0.8, 0), vec3(10, 0.8, 0)), speed: 0.5 }).connect(st);
  new Source(sim, { id: 'in', output: belt, interval });
  return { sim, belt, st };
}

describe('conservation', () => {
  it('accounts for every load: created = left + in the system, by the node that holds it', () => {
    const { sim } = line();
    sim.run(600);
    const c = conservation(sim);
    expect(c.ok).toBe(true);
    expect(c.created).toBe(sim.loadsCreated);
    expect(c.left).toBe(sim.metrics.count('out.consumed'));
    expect(c.created).toBe(c.left + c.inSystem);
    expect(c.inSystem).toBeGreaterThan(0);
    expect(Object.values(c.byNode).reduce((a: number, b: number) => a + b, 0)).toBe(c.inSystem);
    expect(Object.keys(c.byNode).every((id) => id === 'belt' || id === 'st')).toBe(true);
    expect(c.byNode.belt).toBe([...sim.loads].filter((l) => l.holder?.id === 'belt').length);
    expect(c).toMatchObject({ rejected: 0, unplaced: 0, duplicated: 0 });
    expect(conservationLine(c)).toBe(`loads conserved: ${c.created} created = ${c.left} left + ${c.inSystem} in the system`);
  });

  it('holds between steps, and reads the simulation without changing it', () => {
    const { sim } = line();
    for (let t = 37; t < 900; t += 37) {
      sim.advanceTo(t);
      const before = sim.loadsCreated + sim.loadsRemoved;
      expect(conservation(sim).ok).toBe(true);
      expect(sim.loadsCreated + sim.loadsRemoved).toBe(before);
    }
    // The same run gives the same counts.
    const a = line(3);
    const b = line(3);
    a.sim.run(500);
    b.sim.run(500);
    expect(conservation(a.sim)).toEqual(conservation(b.sim));
  });

  it('counts arrivals turned away apart: they never became loads', () => {
    // An arrival every 0.5 s onto a belt that takes one 0.6 m load per 1.2 s: most are turned away.
    const { sim } = line(1, 0.5);
    sim.run(300);
    const c = conservation(sim);
    expect(c.rejected).toBe(sim.metrics.count('in.blocked'));
    expect(c.rejected).toBeGreaterThan(0);
    expect(c.ok).toBe(true);
    expect(conservationLine(c)).toMatch(/\(\d+ arrivals turned away\)$/);
  });

  it('a load no node holds is lost: not ok', () => {
    const { sim } = line();
    sim.run(120);
    sim.createLoad({}, 'test'); // created, never placed
    const c = conservation(sim);
    expect(c.unplaced).toBe(1);
    expect(c.ok).toBe(false);
    expect(c.created).toBe(c.left + c.inSystem + 1);
    expect(conservationLine(c)).toMatch(/^loads NOT conserved: .*1 unaccounted for; 1 held by no node/);
  });

  it('a load its track holds but does not list is lost; a gone load still listed is counted twice', () => {
    const { sim, belt } = line();
    sim.run(120);
    const l = belt.loads.pop()!;
    expect(l.holder).toBe(belt);
    let c = conservation(sim);
    expect(c.unplaced).toBe(1);
    expect(c.ok).toBe(false);
    belt.loads.push(l);
    expect(conservation(sim).ok).toBe(true);
    // Removed from the system but left on the belt's list.
    sim.removeLoad(l);
    c = conservation(sim);
    expect(c.duplicated).toBe(1);
    expect(c.created).toBe(c.left + c.inSystem); // the counts add up, the lists do not
    expect(c.ok).toBe(false);
    expect(conservationLine(c)).toMatch(/1 in a node's list that is not its own/);
  });

  // Every example and cookbook scenario, on several seeds: a mismatch here is a real bug, never to be papered over.
  const files: string[] = [
    ...readdirSync(join(root, 'examples/scenarios')).filter((f: string) => f.endsWith('.json')).map((f: string) => `examples/scenarios/${f}`),
    ...readdirSync(join(root, 'docs/cookbook')).filter((f: string) => f.endsWith('.json')).map((f: string) => `docs/cookbook/${f}`),
  ].sort();
  it('finds every example and cookbook scenario', () => {
    expect(files.length).toBeGreaterThanOrEqual(15);
  });
  for (const f of files)
    it(`every load of ${f} is accounted for, on seeds 1, 2 and 3`, async () => {
      const spec = json(f);
      for (const seed of [1, 2, 3]) {
        const { sim } = await runScenarioYielding(spec, { seed, duration: Math.min(spec.duration ?? 3600, 1800) });
        const c = conservation(sim);
        expect(c.ok, `${f} seed ${seed}: ${conservationLine(c)}`).toBe(true);
        expect(c.created).toBeGreaterThan(0);
        expect(Object.values(c.byNode).reduce((a: number, b: number) => a + b, 0)).toBe(c.inSystem);
        expect(c.inSystem).toBe(sim.loadCount);
      }
    }, 120_000);
});

describe('the "loads conserved" check in proofs', () => {
  const fixture = 'test/fixtures/proof-before-conservation';
  const spec = json(`${fixture}/scenario.json`);
  /**
   * A proof as written before the check (no `revision`, seeds 1-3), by the engine before loads entered a plain
   * start at their length plus the spacing. Its loads come 18 s or more apart, so that change doesn't touch it.
   */
  const old = (): Proof => json(`${fixture}/proof.json`);

  it('a new proof has it, with the reference run\'s counts, and is revision 2', () => {
    const p = proveScenario(spec, { seeds: [1, 2, 3], selfTest: false });
    expect(PROOF_REVISION).toBe(2);
    expect(p.revision).toBe(2);
    const c = p.checks.find((x) => x.name === 'loads conserved')!;
    expect(c).toMatchObject({ kind: 'run', status: 'pass' });
    const { sim } = runScenario(spec, { seed: 1, duration: spec.duration });
    const ref = conservation(sim);
    expect(c.values).toEqual({ created: ref.created, left: ref.left, inSystem: ref.inSystem, rejected: ref.rejected, unplaced: 0, duplicated: 0 });
    expect(c.detail).toContain(`Seed 1: ${ref.created} = ${ref.left} + ${ref.inSystem}`);
    // The existing "conservation" sanity check is still there, unchanged.
    expect(p.checks.some((x) => x.name === 'conservation')).toBe(true);
    expect(verifyProof(spec, p)).toEqual({ ok: true, problems: [], notes: [], rerun: true });
    expect(verifyProof(spec, p, { full: false })).toMatchObject({ ok: true, problems: [], notes: [] });
  }, 120_000);

  it('an rc.6 proof of a line whose loads bunch up no longer proves again (loads enter a belt closer together now), and says which engine wrote it', () => {
    const dir = 'test/fixtures/proof-rc6';
    const v = verifyProof(json(`${dir}/scenario.json`), json(`${dir}/proof.json`));
    expect(v.ok).toBe(false);
    expect(v.problems).toEqual([expect.stringContaining('different evidence')]);
    expect(v.notes[0]).toMatch(/written by engine 1\.0\.0-rc\.6; this is .* Results may differ between versions/);
  }, 120_000);

  it('a proof saved by main before the check still verifies, full and quick, and proves again byte for byte', () => {
    const p = old();
    expect(p.revision).toBeUndefined();
    expect(p.checks.some((x) => x.name === 'loads conserved')).toBe(false);
    const full = verifyProof(spec, p);
    expect(full.ok).toBe(true);
    expect(full.rerun).toBe(true);
    expect(full.problems).toEqual([]);
    // The fixture keeps the engine version that wrote it; a later engine adds a note saying so.
    const engineNote = p.engine === PROOF_ENGINE ? [] : [expect.stringContaining(`written by engine ${p.engine}`)];
    expect(full.notes).toEqual([...engineNote, expect.stringContaining('written before proofs checked that loads are conserved')]);
    expect(verifyProof(spec, p, { full: false })).toMatchObject({ ok: true, problems: [], rerun: false });
    // Without the check, proving again gives main's proof exactly, apart from the engine version (and so the digest).
    const fresh = proveScenario(spec, { seeds: p.settings.seeds, conservation: false, streams: 'shared' });
    expect(p.settings.streams).toBe('shared'); // the default then; verifyProof runs with the streams the proof records
    const again = { ...fresh, engine: p.engine };
    again.digest = proofDigest(again);
    expect(JSON.stringify(again, null, 2) + '\n').toBe(readFileSync(join(root, `${fixture}/proof.json`), 'utf8'));
  }, 120_000);

  it('edited counts, with the digest made again, are refused (full and quick)', () => {
    const p = proveScenario(spec, { seeds: [1, 2, 3], selfTest: false });
    const c = p.checks.find((x) => x.name === 'loads conserved')!;
    c.values = { ...c.values!, inSystem: c.values!.inSystem! - 1, left: c.values!.left! + 1 };
    const forged = { ...p, digest: proofDigest(p) };
    const full = verifyProof(spec, forged);
    expect(full.ok).toBe(false);
    expect(full.problems.join(' ')).toMatch(/load counts here .* are not the ones its "loads conserved" check records/);
    expect(verifyProof(spec, forged, { full: false }).ok).toBe(false);
  }, 120_000);

  it('a proof that drops the check, or its revision, with the digest made again, is refused', () => {
    const p = proveScenario(spec, { seeds: [1, 2], selfTest: false });
    const noCheck = { ...p, checks: p.checks.filter((x) => x.name !== 'loads conserved') };
    const r = verifyProof(spec, { ...noCheck, digest: proofDigest(noCheck) } as Proof, { full: false });
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/has no "loads conserved" check/);
    // The revision dropped but the check kept: proving again without the check gives other evidence.
    const { revision: _r, ...noRevision } = p;
    expect(verifyProof(spec, { ...noRevision, digest: proofDigest(noRevision as Proof) } as Proof).ok).toBe(false);
    // A revision this engine does not know is refused before anything runs.
    const bad = { ...p, revision: 3 };
    expect(verifyProof(spec, { ...bad, digest: proofDigest(bad) }).problems[0]).toMatch(/its revision must be 2, or absent/);
  }, 120_000);

  it('refuses a conservation option that is not true or false', () => {
    expect(() => proveScenario(spec, { seeds: [1], conservation: 'yes' as unknown as boolean })).toThrow(/conservation must be true or false/);
  });
});

// The CLI runs the built library (dist/).
describe.skipIf(!distFresh())('openflow3d run: the conservation line', () => {
  const bin = join(root, 'bin/openflow3d.mjs');
  const dir: string = mkdtempSync(join(tmpdir(), 'of3d-conserve-'));
  const scenario = join(dir, 'line.json');
  writeFileSync(scenario, JSON.stringify(spec()));
  function spec() {
    return json('test/fixtures/proof-before-conservation/scenario.json');
  }

  it('prints one line, and --strict passes when loads are conserved', async () => {
    const r = await runNode([bin, 'run', scenario, '--duration', '600', '--strict']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/✓ loads conserved: \d+ created = \d+ left \+ \d+ in the system\n/);
    const j = await runNode([bin, 'run', scenario, '--duration', '600', '--json']);
    expect(JSON.parse(j.out).conservation).toMatchObject({ ok: true, unplaced: 0, duplicated: 0 });
  }, 60_000);

  it('a lost load is reported, and fails the run with --strict only', async () => {
    // A loader hook that makes the built conservation count one load too many as created.
    const hook = new URL('./fixtures/conservation-hook/register.mjs', import.meta.url).href;
    const r = await runNode(['--import', hook, bin, 'run', scenario, '--duration', '600']);
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/✗ loads NOT conserved: .*1 unaccounted for/);
    const s = await runNode(['--import', hook, bin, 'run', scenario, '--duration', '600', '--strict']);
    expect(s.code).toBe(1);
  }, 60_000);
});
