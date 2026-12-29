// `openflow3d batch <jobs.json>`: the same figures as `openflow3d run --seed`
// and `openflow3d compare --seeds` for the same seeds, whatever --parallel; the
// files it writes; jobs files it refuses. And the Dockerfile that runs it in a
// container, checked by reading it (no Docker here). Runs the built CLI (dist/).
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, readFileSync, existsSync, copyFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const repo = new URL('..', import.meta.url).pathname;
const cookbook = (f: string) => new URL(`../docs/cookbook/${f}`, import.meta.url).pathname;
const opsEx = (f: string) => new URL(`../examples/operations/${f}`, import.meta.url).pathname;

function folder(jobs: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'of3d-batch-'));
  copyFileSync(cookbook('crew-stations.json'), join(dir, 'crew.json'));
  const spec = JSON.parse(readFileSync(cookbook('crew-stations.json'), 'utf8'));
  writeFileSync(join(dir, 'crew-2.json'), JSON.stringify({ ...spec, name: 'Two in the crew', nodes: spec.nodes.map((n: any) => (n.type === 'crew' ? { ...n, size: 2 } : n)) }));
  copyFileSync(opsEx('truck-yard.json'), join(dir, 'yard.json'));
  copyFileSync(opsEx('truck-yard-operations.json'), join(dir, 'yard-ops.json'));
  writeFileSync(join(dir, 'jobs.json'), JSON.stringify(jobs));
  return dir;
}
const JOBS = {
  jobs: [
    { name: 'one', scenario: 'crew.json', seeds: '1-3', duration: 900 },
    { name: 'two', scenario: 'crew-2.json', seeds: [1, 2, 3], duration: 900, baseline: 'one' },
    { name: 'yard', scenario: 'yard.json', operations: 'yard-ops.json', seeds: '2', duration: 1800 },
  ],
};

describe.skipIf(!built)('openflow3d batch', () => {
  it('gives the figures of run --seed and compare --seeds for the same seeds, whatever --parallel', async () => {
    const dir = folder(JOBS);
    const a = await runNode([bin, 'batch', join(dir, 'jobs.json'), '-o', join(dir, 'p1'), '--parallel', '1']);
    expect(a.code, a.err).toBe(0);
    expect(a.out).toMatch(/3 jobs, 8 runs/);
    const b = await runNode([bin, 'batch', join(dir, 'jobs.json'), '-o', join(dir, 'p3'), '--parallel', '3']);
    expect(b.code, b.err).toBe(0);
    // Byte for byte the same files, in any order of finishing.
    for (const f of ['results.json', 'runs.csv', 'summary.csv', 'differences.csv']) expect(readFileSync(join(dir, 'p3', f), 'utf8'), f).toBe(readFileSync(join(dir, 'p1', f), 'utf8'));
    const res = JSON.parse(readFileSync(join(dir, 'p1/results.json'), 'utf8'));
    expect(res.jobs.map((j: any) => [j.name, j.seeds])).toEqual([['one', [1, 2, 3]], ['two', [1, 2, 3]], ['yard', [1, 2]]]);
    // Each run: the KPIs of `openflow3d run --seed s`.
    for (const [job, file, seed, ops] of [['one', 'crew.json', 2, null], ['two', 'crew-2.json', 3, null], ['yard', 'yard.json', 2, 'yard-ops.json']] as const) {
      const r = await runNode([bin, 'run', join(dir, file), '--seed', String(seed), '--duration', job === 'yard' ? '1800' : '900', '--json', ...(ops ? ['--operations', join(dir, ops)] : [])]);
      expect(r.code, r.err).toBe(0);
      const got = res.jobs.find((j: any) => j.name === job).runs.find((x: any) => x.seed === seed).kpis;
      expect(got, `${job} seed ${seed}`).toEqual(JSON.parse(r.out).kpis);
    }
    // The summaries and paired differences: those of `openflow3d compare --seeds`.
    const c = await runNode([bin, 'compare', join(dir, 'crew.json'), join(dir, 'crew-2.json'), '--seeds', '1-3', '--duration', '900', '--json']);
    expect(c.code, c.err).toBe(0);
    const cmp = JSON.parse(c.out).variants[0].diffs;
    const one = res.jobs[0].summary;
    const two = res.jobs[1];
    for (const d of cmp) {
      const s = one.find((x: any) => x.kpi === d.kpi);
      expect([s.mean, s.half], d.kpi).toEqual([d.base.mean, d.base.half]);
      const diff = two.differences.find((x: any) => x.kpi === d.kpi);
      expect([diff.diff, diff.half, diff.significant], d.kpi).toEqual([d.diff.mean, d.diff.half, d.significant]);
    }
    expect(two.baseline).toBe('one');
    // The CSV files hold the same numbers.
    const runs = readFileSync(join(dir, 'p1/runs.csv'), 'utf8').trim().split('\n');
    expect(runs[0]).toBe('job,seed,kpi,value');
    expect(runs.length - 1).toBe(res.jobs.reduce((n: number, j: any) => n + j.runs.length * Object.keys(j.runs[0].kpis).length, 0));
    expect(readFileSync(join(dir, 'p1/summary.csv'), 'utf8').split('\n')[0]).toBe('job,kpi,n,mean,sd,half_width_95,low,high');
    expect(readFileSync(join(dir, 'p1/differences.csv'), 'utf8')).toContain('two,one,Packed / h,');
  }, 120_000);

  it('writes to results beside the jobs file by default, and --json prints the results', async () => {
    const dir = folder({ jobs: [{ name: 'only', scenario: 'crew.json', seeds: [5], duration: 300 }] });
    const r = await runNode([bin, 'batch', join(dir, 'jobs.json'), '--json']);
    expect(r.code, r.err).toBe(0);
    const out = JSON.parse(r.out);
    expect(out.jobs[0].runs[0].seed).toBe(5);
    expect(out.jobs[0].summary[0].half).toBeNull(); // one seed: no interval
    expect(existsSync(join(dir, 'results/results.json'))).toBe(true);
    expect(existsSync(join(dir, 'results/differences.csv'))).toBe(false);
  }, 60_000);

  it('refuses a jobs file with problems before any run, naming the job and field', async () => {
    const cases: [unknown, RegExp][] = [
      [{ jobs: [] }, /"jobs" must be a list of one or more jobs/],
      [{ jobs: [{ name: 'a', scenario: 'crew.json', seedz: '1-3' }] }, /jobs\[0\]: unknown key "seedz"/],
      [{ jobs: [{ name: 'a', scenario: 'crew.json' }, { name: 'a', scenario: 'crew.json' }] }, /jobs\[1\]\.name: two jobs are called "a"/],
      [{ jobs: [{ name: 'a b', scenario: 'crew.json' }] }, /jobs\[0\]\.name must be/],
      [{ jobs: [{ name: 'a', scenario: 'missing.json' }] }, /jobs\[0\]\.scenario: .*missing\.json: no such file/],
      [{ jobs: [{ name: 'a', scenario: 'crew.json', seeds: '3-1' }] }, /jobs\[0\]\.seeds: the range "3-1" runs backwards/],
      [{ jobs: [{ name: 'a', scenario: 'crew.json', seeds: [1, 1] }] }, /seed 1 is given twice/],
      [{ jobs: [{ name: 'a', scenario: 'crew.json', seeds: '1-3' }, { name: 'b', scenario: 'crew.json', seeds: '1-4', baseline: 'a' }] }, /must have the same seeds/],
      [{ jobs: [{ name: 'a', scenario: 'crew.json', baseline: 'zz' }] }, /jobs\[0\]\.baseline: no job is called "zz"/],
      [{ jobs: [{ name: 'a', scenario: 'crew.json', duration: 100, warmup: 200 }] }, /warmup \(200 s\) must be less than the duration/],
      [{ jobs: [{ name: 'a', scenario: 'crew.json', streams: 'both' }] }, /streams must be "shared" or "separate"/],
    ];
    for (const [jobs, want] of cases) {
      const dir = folder(jobs);
      const r = await runNode([bin, 'batch', join(dir, 'jobs.json')]);
      expect(r.code, JSON.stringify(jobs)).toBe(1);
      expect(r.err, JSON.stringify(jobs)).toMatch(want);
      expect(existsSync(join(dir, 'results')), JSON.stringify(jobs)).toBe(false);
    }
    const dir = folder(JOBS);
    const p = await runNode([bin, 'batch', join(dir, 'jobs.json'), '--parallel', '0']);
    expect(p.err).toMatch(/--parallel must be a whole number from 1 to 64/);
    const scenarioInvalid = folder({ jobs: [{ name: 'a', scenario: 'bad.json' }] });
    writeFileSync(join(scenarioInvalid, 'bad.json'), JSON.stringify({ version: 1, nodes: [{ type: 'nope', id: 'x' }] }));
    const v = await runNode([bin, 'batch', join(scenarioInvalid, 'jobs.json')]);
    expect(v.code).toBe(1);
    expect(v.err).toMatch(/job "a", seed 1: .*nodes\[0\]/);
  }, 120_000);

  it('runs the example jobs file in examples/batch', async () => {
    const out = mkdtempSync(join(tmpdir(), 'of3d-batch-ex-'));
    const r = await runNode([bin, 'batch', join(repo, 'examples/batch/jobs.json'), '-o', out, '--parallel', '2']);
    expect(r.code, r.err).toBe(0);
    const res = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8'));
    expect(res.jobs.map((j: any) => j.name)).toEqual(['three-stations', 'five-stations', 'truck-yard']);
    expect(res.jobs[1].differences.length).toBeGreaterThan(0);
  }, 120_000);
});

describe('Dockerfile', () => {
  const text: string = readFileSync(join(repo, 'Dockerfile'), 'utf8');
  const lines = text.split('\n').filter((l: string) => l.trim() && !l.trim().startsWith('#'));
  const ignore: string[] = readFileSync(join(repo, '.dockerignore'), 'utf8').split('\n').map((l: string) => l.trim());

  it('builds from a Node LTS slim image the CI tests, pinned by digest, in two stages', () => {
    const from = lines.filter((l) => l.startsWith('FROM '));
    expect(from).toHaveLength(2);
    const pin = /^FROM node:(\d+)-slim@(sha256:[0-9a-f]{64})( AS build)?$/;
    const [a, b] = from.map((l) => pin.exec(l));
    expect(a?.[3]).toBe(' AS build');
    expect(b?.[3]).toBeUndefined();
    // Both stages use the same image.
    expect(b?.[1]).toBe(a?.[1]);
    expect(b?.[2]).toBe(a?.[2]);
    const version = a?.[1];
    expect(['22', '24', '26']).toContain(version);
    // The CI matrix runs that version.
    expect(readFileSync(join(repo, '.github/workflows/ci.yml'), 'utf8')).toMatch(new RegExp(`node: \\[[^\\]]*\\b${version}\\b`));
  });

  it('installs the packed library without dev dependencies and runs as the non-root node user', () => {
    expect(text).toMatch(/npm pack --pack-destination \/pack/);
    expect(text).toMatch(/tar -xzf \/tmp\/openflow3d\.tgz/);
    expect(text).toMatch(/npm ci --omit=dev/);
    const last = text.slice(text.lastIndexOf('FROM '));
    expect(last).not.toMatch(/npm (ci|install)(?![^\n]*--omit=dev)/);
    const users = lines.filter((l) => l.startsWith('USER '));
    expect(users).toEqual(['USER node']);
    // USER comes before the entry point, so the command never runs as root.
    expect(text.indexOf('USER node')).toBeLessThan(text.indexOf('ENTRYPOINT'));
    expect(text).toContain('ENTRYPOINT ["node", "/opt/openflow3d/bin/openflow3d.mjs"]');
    expect(text).toMatch(/WORKDIR \/work/);
  });

  it('holds no secrets and fetches nothing itself, and keeps secrets out of the build context', () => {
    expect(text).not.toMatch(/^\s*(ENV|ARG)\s+\S*(TOKEN|SECRET|PASSWORD|KEY|NPM_AUTH)/im);
    expect(text).not.toMatch(/^\s*ADD\s/m);
    expect(text).not.toMatch(/curl|wget|--mount=type=secret/);
    for (const x of ['.env', '.env.*', '.npmrc', '*.pem', '*.key', '.git', 'node_modules', 'dist']) expect(ignore, x).toContain(x);
  });

  it('copies only files that exist, and the package ships what batch needs', () => {
    for (const m of text.matchAll(/^COPY (?!--from)(.+) \S+$/gm)) for (const f of m[1]!.split(' ')) if (f !== '.') expect(existsSync(join(repo, f)), f).toBe(true);
    const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
    expect(pkg.files).toEqual(expect.arrayContaining(['dist', 'bin']));
    expect(pkg.bin.openflow3d).toBe('./bin/openflow3d.mjs');
    expect(pkg.dependencies ?? {}).toEqual({});
    expect(Object.keys(pkg.scripts)).not.toContain('prepare');
  });
});
