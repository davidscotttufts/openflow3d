// Release evidence and workflow hardening (SECURITY.md, "Verifying a release"):
// the workflows in .github/workflows are read with scripts/check-workflows.mjs
// (no YAML dependency) and must keep npm provenance, the id-token permission,
// the SBOM before the publish and on the GitHub release, the SBOM and this
// check in CI, actions pinned to full commit SHAs, least-privilege
// permissions and no pull_request_target. Each check is also shown to catch a
// copy of the real workflow with that one thing broken. scripts/sbom.mjs must
// describe exactly what the published package installs. The OpenSSF Scorecard
// workflow must keep the shape the Scorecard API accepts results from (pinned
// actions, read-all at the top, only security-events and id-token writes on
// its one job, no run steps), and every repository path docs/threat-model.md
// names must exist.
import { describe, expect, it } from 'vitest';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync, existsSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const { parseYaml, lintWorkflow, checkEvidence, checkWorkflows } = await mod('../scripts/check-workflows.mjs');
const { checkSbom, makeSbom, runtimeDeps } = await mod('../scripts/sbom.mjs');

const root = new URL('..', import.meta.url).pathname;
const dir = join(root, '.github/workflows');
const real: Record<string, string> = Object.fromEntries(
  (readdirSync(dir) as string[]).filter((f) => /\.ya?ml$/.test(f)).sort().map((f) => [f, readFileSync(join(dir, f), 'utf8') as string]),
);
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

/** The real workflows with one file changed by `edit`, which must change it. */
function broken(file: string, edit: (s: string) => string): Record<string, string> {
  const before = real[file]!;
  const after = edit(before);
  expect(after, `the break of ${file} changed nothing`).not.toBe(before);
  return { ...real, [file]: after };
}
const problemsOf = (files: Record<string, string>): string[] => checkWorkflows(files);

describe('the YAML reader', () => {
  it('reads every workflow, keeping "on" a string key', () => {
    expect(Object.keys(real)).toEqual(expect.arrayContaining(['ci.yml', 'publish.yml', 'publish-gym.yml', 'pages.yml']));
    for (const [f, text] of Object.entries(real)) {
      const wf = parseYaml(text);
      expect(Object.keys(wf), f).toEqual(expect.arrayContaining(['name', 'on', 'permissions', 'jobs']));
    }
    const ci = parseYaml(real['ci.yml']!);
    expect(ci.on).toEqual({ push: { branches: ['main'] }, pull_request: null });
    expect(ci.jobs.check.strategy.matrix.node).toEqual([22, 24, 26]);
  });

  it('reads block text, flow lists and maps, quotes and comments', () => {
    const doc = parseYaml(
      [
        'a: 1 # one',
        "b: 'it''s # not a comment'",
        'c: "x\\ty"',
        'd: [x, "y, z", 3]',
        'e: { k: v, n: 2 }',
        'f:',
        '- one',
        '- k: v',
        '  m: |',
        '    line 1',
        '      indented',
        '',
        '    line 3',
        'g: >-',
        '  folded',
        '  text',
        'h:',
      ].join('\n'),
    );
    expect(doc).toEqual({
      a: 1,
      b: "it's # not a comment",
      c: 'x\ty',
      d: ['x', 'y, z', 3],
      e: { k: 'v', n: 2 },
      f: ['one', { k: 'v', m: 'line 1\n  indented\n\nline 3\n' }],
      g: 'folded text',
      h: null,
    });
  });

  it('refuses what it cannot read, naming the line', () => {
    expect(() => parseYaml('a: 1\na: 2')).toThrow('line 2: duplicate key "a"');
    expect(() => parseYaml('a: 1\n   b: 2')).toThrow('line 2: unexpected indentation');
    expect(() => parseYaml('a:\n\tb: 1')).toThrow('line 2: tab in indentation');
    expect(() => parseYaml('a: [1, 2')).toThrow('line 1');
    expect(() => parseYaml('a: *ref')).toThrow('line 1: anchors');
    // __proto__ is kept as an ordinary key, never as the object's prototype.
    for (const doc of [parseYaml('__proto__: {x: 1}'), parseYaml('a: { __proto__: 1 }').a]) {
      expect(Object.getPrototypeOf(doc)).toBe(Object.prototype);
      expect(Object.keys(doc)).toEqual(['__proto__']);
    }
    expect(lintWorkflow('x.yml', 'on: push\n  jobs: 1')[0]).toMatch(/^x\.yml: does not parse: line 2/);
  });
});

describe('the workflows as they are', () => {
  it('pass every check', () => {
    expect(problemsOf(real)).toEqual([]);
  });

  it('publish to npm with provenance, from a job with id-token: write and contents: read', () => {
    const wf = parseYaml(real['publish.yml']!);
    const job = wf.jobs.publish;
    expect(job.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    const publish = job.steps.find((s: any) => /npm publish/.test(s.run ?? ''));
    expect(publish.run).toMatch(/npm publish --access public --provenance --tag "\$TAG"/);
    const steps = job.steps.map((s: any) => s.run ?? s.uses);
    const sbomAt = steps.findIndex((s: string) => /node scripts\/sbom\.mjs/.test(s));
    expect(sbomAt).toBeGreaterThan(-1);
    expect(sbomAt).toBeLessThan(job.steps.indexOf(publish));
    const rel = wf.jobs['release-sbom'];
    expect(rel.needs).toEqual(['publish', 'npm-package', 'attest']);
    expect(rel.permissions).toEqual({ contents: 'write' });
    expect(rel.steps.at(-1).run).toMatch(/gh release upload "\$TAG" sbom\/\*\.cdx\.json --clobber/);
    expect(rel.steps.at(-1).run).toMatch(/gh release upload "\$TAG" release\/\* --clobber/);
    // The package as npm serves it, checked against npm's integrity, read only.
    expect(wf.jobs['npm-package'].permissions).toEqual({ contents: 'read' });
    expect(wf.jobs['npm-package'].steps[0].run).toMatch(/test "\$WANT" = "\$GOT"/);
    // GitHub's attestation is signed in a job that cannot write to the repository.
    expect(wf.jobs.attest.permissions).toEqual({ contents: 'read', 'id-token': 'write', attestations: 'write' });
  });

  it('pin every action to a commit SHA with its version beside it', () => {
    let n = 0;
    for (const text of Object.values(real))
      for (const m of text.matchAll(/uses:\s*(\S+)(.*)/g)) {
        n++;
        // owner/repo, or owner/repo/path for an action in a subfolder (github/codeql-action/upload-sarif).
        expect(m[1]).toMatch(/^[\w.-]+\/[\w.-]+(\/[\w.-]+)*@[0-9a-f]{40}$/);
        expect(m[2]).toMatch(/^ # v\d+\.\d+\.\d+/);
      }
    expect(n).toBeGreaterThanOrEqual(20);
  });

  it('keep write permissions off the top level and on the jobs that need them', () => {
    // scorecard.yml keeps the read-all of ossf/scorecard-action's own setup (see 'the Scorecard workflow').
    for (const [f, text] of Object.entries(real)) expect(parseYaml(text).permissions, f).toEqual(f === 'scorecard.yml' ? 'read-all' : { contents: 'read' });
    const pages = parseYaml(real['pages.yml']!);
    expect(pages.jobs.build.permissions).toBeUndefined();
    expect(pages.jobs.deploy.permissions).toEqual({ pages: 'write', 'id-token': 'write' });
    expect(parseYaml(real['publish-gym.yml']!).jobs.publish.permissions).toEqual({ 'id-token': 'write' });
  });
});

describe('each check catches a break', () => {
  it('npm publish without --provenance', () => {
    const p = problemsOf(broken('publish.yml', (s) => s.replace('--provenance --tag', '--tag')));
    expect(p).toEqual(['publish.yml: job publish: "npm publish --access public --tag "$TAG"" has no --provenance']);
  });

  it('the publish job without id-token: write', () => {
    const p = problemsOf(broken('publish.yml', (s) => s.replace(/\n      id-token: write.*/, '')));
    expect(p).toEqual(['publish.yml: job publish: needs permissions id-token: write for npm provenance and trusted publishing']);
    // Moved to the top level: a job's own permissions replace the top level's, so the publish job
    // still lacks it (as on GitHub), and the top-level grant is flagged too.
    const top = problemsOf(broken('publish.yml', (s) => s.replace(/\n      id-token: write.*/, '').replace('permissions:\n  contents: read\n', 'permissions:\n  contents: read\n  id-token: write\n')));
    expect(top).toEqual([
      'publish.yml: top-level permissions give id-token: write to every job; give it only to the job that needs it',
      'publish.yml: job publish: needs permissions id-token: write for npm provenance and trusted publishing',
    ]);
  });

  it('contents: write on the publish job', () => {
    const p = problemsOf(broken('publish.yml', (s) => s.replace('      contents: read\n      id-token: write', '      contents: write\n      id-token: write')));
    expect(p).toContain('publish.yml: job publish: has contents: write; the publish job needs only read (attach release files in a separate job)');
  });

  it('contents: write on the job that signs the attestation', () => {
    const p = problemsOf(broken('publish.yml', (s) => s.replace('      contents: read\n      id-token: write # sign the attestation', '      contents: write\n      id-token: write # sign the attestation')));
    expect(p).toEqual(['publish.yml: job attest signs an attestation and has contents: write; attach release files in a separate job']);
  });

  it('no SBOM in the publish job, or made after the publish', () => {
    const gone = problemsOf(broken('publish.yml', (s) => s.replace(/      - name: SBOM of the package\n.*\n/, '')));
    expect(gone).toEqual(['publish.yml: job publish: no step makes the SBOM (node scripts/sbom.mjs)']);
    const late = problemsOf(broken('publish.yml', (s) => s.replace(/      - name: SBOM of the package\n.*\n/, '').replace('          fi\n', '          fi\n      - run: node scripts/sbom.mjs -o x.cdx.json\n')));
    expect(late).toEqual(['publish.yml: job publish: the SBOM is made after npm publish; make it first, so a package that cannot be described is not published']);
  });

  it('the SBOM not attached to the release, or attached without write access', () => {
    expect(problemsOf(broken('publish.yml', (s) => s.replace('gh release upload "$TAG" sbom/*.cdx.json --clobber', 'ls sbom')))).toEqual([
      'publish.yml: no job attaches the SBOM (*.cdx.json) to the GitHub release with gh release upload',
    ]);
    expect(problemsOf(broken('publish.yml', (s) => s.replace('      contents: write\n', '      contents: read\n')))).toEqual([
      'publish.yml: job release-sbom needs permissions contents: write to attach the SBOM',
    ]);
    expect(problemsOf(broken('publish.yml', (s) => s.replace('    needs: [publish, npm-package, attest]\n', '    needs: [npm-package, attest]\n')))).toEqual(['publish.yml: job release-sbom attaches the SBOM but does not need publish']);
  });

  it('CI without the SBOM or this check', () => {
    expect(problemsOf(broken('ci.yml', (s) => s.replace(/      - name: SBOM of the package \(CycloneDX\)\n.*\n/, '')))).toEqual([
      'no pull_request workflow makes the SBOM (node scripts/sbom.mjs), so a change that breaks it would go unnoticed until a release',
    ]);
    expect(problemsOf(broken('ci.yml', (s) => s.replace(/      - name: Workflows are pinned and least-privilege\n.*\n/, '')))).toEqual([
      'no pull_request workflow runs node scripts/check-workflows.mjs',
    ]);
    // Without a pull_request trigger, the CI steps no longer count (CodeQL still runs on pull requests).
    expect(problemsOf(broken('ci.yml', (s) => s.replace('  pull_request:\n', '')))).toEqual([
      'no pull_request workflow makes the SBOM (node scripts/sbom.mjs), so a change that breaks it would go unnoticed until a release',
      'no pull_request workflow runs node scripts/check-workflows.mjs',
    ]);
  });

  it('an action on a tag or branch, or a SHA without its version', () => {
    // The pins are read from the workflows, so weekly pin updates don't break these tests.
    expect(problemsOf(broken('pages.yml', (s) => s.replace(/actions\/deploy-pages@[0-9a-f]{40} # v\S+/, 'actions/deploy-pages@v4')))).toEqual([
      'pages.yml: job deploy, step 1: action "actions/deploy-pages@v4" is not pinned to a full commit SHA',
    ]);
    expect(problemsOf(broken('publish-gym.yml', (s) => s.replace(/pypa\/gh-action-pypi-publish@\S+.*/, 'pypa/gh-action-pypi-publish@release/v1')))).toEqual([
      'publish-gym.yml: job publish, step 2: action "pypa/gh-action-pypi-publish@release/v1" is not pinned to a full commit SHA',
    ]);
    // A short SHA is not a pin.
    expect(problemsOf(broken('ci.yml', (s) => s.replace(/actions\/setup-python@([0-9a-f]{7})[0-9a-f]{33}/, 'actions/setup-python@$1')))).toEqual([
      expect.stringMatching(/^ci\.yml: job python, step 5: action "actions\/setup-python@[0-9a-f]{7}" is not pinned to a full commit SHA$/),
    ]);
    // The line number is read from ci.yml, so the test doesn't break when lines are added above it.
    const pythonLine = real['ci.yml']!.split('\n').findIndex((l) => /actions\/setup-python@[0-9a-f]{40} # v/.test(l)) + 1;
    expect(pythonLine).toBeGreaterThan(0);
    expect(problemsOf(broken('ci.yml', (s) => s.replace(/(actions\/setup-python@[0-9a-f]{40}) # v\S+/, '$1')))).toEqual([`ci.yml: line ${pythonLine}: pinned action actions/setup-python has no "# vX.Y.Z" comment saying which version the SHA is`]);
    const docker = lintWorkflow('d.yml', 'on: push\npermissions: {}\njobs:\n  j:\n    runs-on: x\n    steps:\n      - uses: docker://alpine:3\n');
    expect(docker).toEqual(['d.yml: job j, step 1: docker image "docker://alpine:3" is not pinned to a sha256 digest']);
  });

  it('pull_request_target, missing or too-wide permissions, untrusted text in a script', () => {
    expect(problemsOf(broken('ci.yml', (s) => s.replace('  pull_request:\n', '  pull_request_target:\n')))).toEqual(
      expect.arrayContaining(['ci.yml: pull_request_target runs with write access and secrets on code from forks; use pull_request']),
    );
    expect(problemsOf(broken('ci.yml', (s) => s.replace('permissions:\n  contents: read\n', '')))).toEqual([
      'ci.yml: no top-level permissions block; add one with the least each job needs (contents: read)',
    ]);
    expect(problemsOf(broken('ci.yml', (s) => s.replace('permissions:\n  contents: read\n', 'permissions: write-all\n')))).toEqual([
      'ci.yml: permissions: write-all grants every scope; list the scopes it needs',
    ]);
    expect(problemsOf(broken('ci.yml', (s) => s.replace('permissions:\n  contents: read\n', 'permissions:\n  contents: read\n  content: read\n')))).toEqual([
      'ci.yml: unknown permission scope "content"',
    ]);
    expect(problemsOf(broken('ci.yml', (s) => s.replace('      - run: npm ci\n', '      - run: echo "${{ github.event.pull_request.title }}"\n')))).toEqual(
      expect.arrayContaining(['ci.yml: job build, step 3: run pastes ${{ github.event.pull_request.title }} into the shell; pass it through env instead']),
    );
  });

  it('a malformed job or step', () => {
    expect(problemsOf(broken('ci.yml', (s) => s.replace('      - run: npm ci\n', '      - run: npm ci\n        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n')))).toEqual([
      'ci.yml: job build, step 3: needs exactly one of "uses" and "run"',
    ]);
    expect(problemsOf(broken('ci.yml', (s) => s.replace('      - run: npm ci\n', '      - runs: npm ci\n')))).toEqual([
      'ci.yml: job build, step 3: unknown step key "runs"',
      'ci.yml: job build, step 3: needs exactly one of "uses" and "run"',
    ]);
    expect(problemsOf(broken('pages.yml', (s) => s.replace('    needs: build', '    needs: biuld')))).toEqual(['pages.yml: job deploy: needs "biuld", which is not a job here']);
    expect(problemsOf(broken('pages.yml', (s) => s.replace('  build:\n    runs-on: ubuntu-latest\n', '  build:\n')))).toEqual(['pages.yml: job build: no runs-on']);
    expect(checkEvidence({})).toEqual(['no workflow job runs npm publish', 'no workflow runs on pull_request', expect.any(String), expect.any(String)]);
  });
});

describe('the SBOM', () => {
  it('is CycloneDX for this package at this version, with its runtime dependencies (none) and nothing else', () => {
    const sbom = makeSbom(root);
    expect(sbom.bomFormat).toBe('CycloneDX');
    expect(sbom.metadata.component).toMatchObject({ name: 'openflow3d', version: pkg.version, purl: `pkg:npm/openflow3d@${pkg.version}`, licenses: [{ license: { id: 'Apache-2.0' } }] });
    expect(runtimeDeps(pkg)).toEqual([]);
    expect(sbom.components ?? []).toEqual([]);
    expect(sbom.dependencies).toEqual([{ ref: `openflow3d@${pkg.version}`, dependsOn: [] }]);
    // Dev and (optional) peer dependencies of package.json are installed in this checkout, but not shipped.
    expect(Object.keys(pkg.devDependencies).length).toBeGreaterThan(5);
    expect(Object.keys(pkg.peerDependencies)).toEqual(expect.arrayContaining(['three', 'react']));
  });

  it('leaves out dev and optional peer dependencies (web-ifc, node-opcua) and keeps runtime ones, from the lockfile alone', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'of3d-sbom-'));
    try {
      const deps = { dependencies: { 'run-dep': '^1.0.0' }, devDependencies: { 'dev-dep': '^1.0.0', three: '^0.187.0' }, peerDependencies: { three: '>=0.167.0', 'web-ifc': '>=0.0.60', 'node-opcua': '>=2' }, peerDependenciesMeta: { three: { optional: true }, 'web-ifc': { optional: true }, 'node-opcua': { optional: true } } };
      const fixture = { name: 'fixture-pkg', version: '2.0.0', license: 'MIT', ...deps };
      writeFileSync(join(tmp, 'package.json'), JSON.stringify(fixture));
      const tgz = (n: string, v: string) => `https://registry.npmjs.org/${n}/-/${n}-${v}.tgz`;
      writeFileSync(
        join(tmp, 'package-lock.json'),
        JSON.stringify({
          name: 'fixture-pkg', version: '2.0.0', lockfileVersion: 3, requires: true,
          packages: {
            '': { name: 'fixture-pkg', version: '2.0.0', license: 'MIT', ...deps },
            'node_modules/run-dep': { version: '1.2.0', resolved: tgz('run-dep', '1.2.0'), license: 'MIT', dependencies: { leaf: '^3.0.0' } },
            'node_modules/leaf': { version: '3.1.0', resolved: tgz('leaf', '3.1.0'), license: 'ISC' },
            'node_modules/dev-dep': { version: '1.0.0', resolved: tgz('dev-dep', '1.0.0'), dev: true },
            'node_modules/three': { version: '0.187.0', resolved: tgz('three', '0.187.0'), dev: true },
          },
        }),
      );
      const sbom = makeSbom(tmp);
      expect(sbom.metadata.component.name).toBe('fixture-pkg');
      expect(sbom.components.map((c: any) => `${c.name}@${c.version}`).sort()).toEqual(['leaf@3.1.0', 'run-dep@1.2.0']);
      expect(sbom.dependencies.find((d: any) => d.ref === 'fixture-pkg@2.0.0').dependsOn).toEqual(['run-dep@1.2.0']);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('is checked: wrong package, version, format, extra or missing dependencies, dev or peer ones', () => {
    const good = makeSbom(root);
    const ok = (f: (s: any) => void) => {
      const s = structuredClone(good);
      f(s);
      return checkSbom(s, pkg);
    };
    expect(checkSbom(good, pkg)).toEqual([]);
    expect(ok((s) => (s.bomFormat = 'SPDX'))).toEqual(['bomFormat is "SPDX", not "CycloneDX"']);
    expect(ok((s) => (s.metadata.component.name = 'of3d-checkout'))).toEqual(['the main component is named "of3d-checkout", not "openflow3d"']);
    expect(ok((s) => (s.metadata.component.version = '0.9.0'))).toEqual(['the main component\'s version is "0.9.0", not "' + pkg.version + '"']);
    expect(ok((s) => (s.metadata.component.purl = 'pkg:npm/other@1.0.0'))).toEqual([`the main component's purl is "pkg:npm/other@1.0.0", not "pkg:npm/openflow3d@${pkg.version}"`]);
    expect(ok((s) => delete s.metadata.component)).toEqual(['no metadata.component (the package itself)']);
    // A peer or dev dependency slipped in (as npm sbom without --omit dev/peer would put it).
    expect(
      ok((s) => {
        s.components = [{ name: 'three', version: '0.187.0' }];
        s.dependencies[0].dependsOn = ['three@0.187.0'];
        s.dependencies.push({ ref: 'three@0.187.0', dependsOn: [] });
      }),
    ).toEqual(['direct dependencies the published package does not have: three', "the package has no runtime dependencies, but the SBOM lists 1 components (three)"]);
    // A package with a runtime dependency the SBOM leaves out, and one listing an optional peer.
    const withDep = { ...pkg, dependencies: { 'run-dep': '^1.0.0' }, peerDependencies: { ...pkg.peerDependencies, 'web-ifc': '>=0.0.60' } };
    expect(checkSbom(good, withDep)).toEqual(['runtime dependencies missing from the SBOM: run-dep']);
    const s = structuredClone(good);
    s.components = [{ name: 'run-dep', version: '1.0.0' }, { name: 'web-ifc', version: '0.0.70' }];
    s.dependencies[0].dependsOn = ['run-dep@1.0.0'];
    expect(checkSbom(s, withDep)).toEqual(['dev or peer dependencies in the SBOM: web-ifc']);
  });
});

// ossf/scorecard-action's workflow restrictions: when results are published, the Scorecard API
// accepts them only from a workflow with no top-level env or defaults and no workflow-level
// write, id-token: write on the Scorecard job alone, and in that job no env, defaults,
// containers or services, an Ubuntu runner and only these actions.
const SCORECARD_ACTIONS = ['actions/checkout', 'actions/upload-artifact', 'github/codeql-action/upload-sarif', 'ossf/scorecard-action', 'step-security/harden-runner'];

/** What breaks the Scorecard setup in scorecard.yml's text, as strings; empty when it is sound. */
function scorecardProblems(text: string, readme: string): string[] {
  const p: string[] = [];
  const wf = parseYaml(text);
  const on = wf.on ?? {};
  if (JSON.stringify(on.push) !== JSON.stringify({ branches: ['main'] })) p.push('not on push to main');
  if (!Array.isArray(on.schedule) || !on.schedule.length || typeof on.schedule[0].cron !== 'string') p.push('no weekly schedule');
  if (!('branch_protection_rule' in on)) p.push('not on branch_protection_rule');
  if (on.pull_request_target !== undefined) p.push('pull_request_target');
  if (wf.permissions !== 'read-all') p.push(`top-level permissions are ${JSON.stringify(wf.permissions)}, not read-all`);
  for (const k of ['env', 'defaults']) if (wf[k] !== undefined) p.push(`top-level ${k}`);
  const jobs = Object.entries(wf.jobs ?? {}) as [string, any][];
  const withScorecard = jobs.filter(([, j]) => (j.steps ?? []).some((s: any) => /^ossf\/scorecard-action@/.test(s.uses ?? '')));
  if (withScorecard.length !== 1) p.push(`${withScorecard.length} jobs run ossf/scorecard-action, not 1`);
  for (const [id, j] of jobs) {
    const scorecardJob = withScorecard.some(([sid]) => sid === id);
    if (!scorecardJob && j.permissions?.['id-token'] === 'write') p.push(`job ${id} has id-token: write but does not run Scorecard`);
    if (!scorecardJob) continue;
    if (JSON.stringify(j.permissions) !== JSON.stringify({ 'security-events': 'write', 'id-token': 'write' })) p.push(`job ${id}: permissions are ${JSON.stringify(j.permissions)}, not security-events: write and id-token: write`);
    for (const k of ['env', 'defaults', 'container', 'services']) if (j[k] !== undefined) p.push(`job ${id} has ${k}`);
    if (!/^ubuntu-/.test(String(j['runs-on']))) p.push(`job ${id} runs on ${j['runs-on']}, not an Ubuntu hosted runner`);
    for (const s of j.steps) {
      if (s.run !== undefined) p.push(`job ${id}: a run step (${s.name ?? s.run})`);
      if (s.env !== undefined) p.push(`job ${id}: step env (${s.name ?? s.uses})`);
      const action = String(s.uses ?? '').split('@')[0]!;
      if (s.uses !== undefined && !SCORECARD_ACTIONS.includes(action)) p.push(`job ${id}: ${action} is not an action the Scorecard API allows`);
      if (action === 'actions/checkout' && s.with?.['persist-credentials'] !== false) p.push('checkout keeps the token (persist-credentials is not false)');
    }
    const run = j.steps.find((s: any) => /^ossf\/scorecard-action@/.test(s.uses ?? ''));
    const sarif = j.steps.find((s: any) => /^github\/codeql-action\/upload-sarif@/.test(s.uses ?? ''));
    if (run?.with?.results_format !== 'sarif') p.push('results_format is not sarif');
    if (!sarif || sarif.with?.sarif_file !== run?.with?.results_file) p.push('the SARIF results are not uploaded to code scanning');
    // The badge shows published results only: in the README exactly when they are published.
    const badge = readme.includes('https://api.scorecard.dev/projects/github.com/davidscotttufts/openflow3d/badge');
    if (badge !== (run?.with?.publish_results === true)) p.push(badge ? 'a README badge without publish_results: true' : 'publish_results: true but no README badge');
  }
  // Every action pinned to a full commit SHA with its version beside it, read from the text.
  for (const m of text.matchAll(/uses:\s*(\S+)(.*)/g)) {
    if (!/^[\w.-]+\/[\w.-]+(\/[\w.-]+)*@[0-9a-f]{40}$/.test(m[1]!)) p.push(`${m[1]} is not pinned to a full commit SHA`);
    else if (!/^ # v\d+\.\d+\.\d+$/.test(m[2]!)) p.push(`${m[1]!.split('@')[0]} has no "# vX.Y.Z" comment`);
  }
  return p;
}

describe('the Scorecard workflow', () => {
  const text = real['scorecard.yml']!;
  const readme: string = readFileSync(join(root, 'README.md'), 'utf8');

  it('exists, passes check-workflows and keeps the shape the Scorecard API accepts', () => {
    expect(text).toBeDefined();
    expect(lintWorkflow('scorecard.yml', text)).toEqual([]);
    expect(scorecardProblems(text, readme)).toEqual([]);
    const job = parseYaml(text).jobs.analysis;
    expect(job.steps.map((s: any) => s.uses.split('@')[0])).toEqual(['actions/checkout', 'ossf/scorecard-action', 'actions/upload-artifact', 'github/codeql-action/upload-sarif']);
    expect(job.steps[1].with).toMatchObject({ results_file: 'results.sarif', results_format: 'sarif', publish_results: true });
    // No token or secret: the default GITHUB_TOKEN is enough.
    expect(text).not.toMatch(/secrets\.|repo_token:/);
  });

  it('catches each break', () => {
    const sc = (edit: (s: string) => string, r = readme) => {
      const after = edit(text);
      expect(after, 'the break changed nothing').not.toBe(text);
      return scorecardProblems(after, r);
    };
    expect(sc((s) => s.replace(/ossf\/scorecard-action@[0-9a-f]{40} # v\S+/, 'ossf/scorecard-action@v2'))).toEqual(['ossf/scorecard-action@v2 is not pinned to a full commit SHA']);
    expect(sc((s) => s.replace(/(github\/codeql-action\/upload-sarif@[0-9a-f]{40}) # v\S+/, '$1'))).toEqual(['github/codeql-action/upload-sarif has no "# vX.Y.Z" comment']);
    expect(sc((s) => s.replace('permissions: read-all', 'permissions: write-all'))).toEqual(['top-level permissions are "write-all", not read-all']);
    expect(sc((s) => s.replace('      id-token: write\n', '      id-token: write\n      contents: write\n'))).toEqual([
      'job analysis: permissions are {"security-events":"write","id-token":"write","contents":"write"}, not security-events: write and id-token: write',
    ]);
    expect(sc((s) => s.replace('  branch_protection_rule:\n', ''))).toEqual(['not on branch_protection_rule']);
    expect(sc((s) => s.replace("permissions: read-all\n", "permissions: read-all\nenv:\n  X: '1'\n"))).toEqual(['top-level env']);
    expect(sc((s) => s.replace('    steps:\n', '    steps:\n      - run: echo hi\n'))).toEqual(['job analysis: a run step (echo hi)']);
    expect(sc((s) => s.replace('          persist-credentials: false\n', '          persist-credentials: true\n'))).toEqual(['checkout keeps the token (persist-credentials is not false)']);
    expect(sc((s) => s.replace('publish_results: true', 'publish_results: false'))).toEqual(['a README badge without publish_results: true']);
    expect(scorecardProblems(text, readme.replace(/\[!\[OpenSSF Scorecard\][^\n]*\n/, ''))).toEqual(['publish_results: true but no README badge']);
  });
});

describe('the threat model', () => {
  const model: string = readFileSync(join(root, 'docs/threat-model.md'), 'utf8');
  const ROOT_FILES = new Set(['Dockerfile', '.dockerignore', 'package.json', 'package-lock.json', 'SECURITY.md', 'README.md', 'CHANGELOG.md', 'ROADMAP.md']);
  const isPath = (t: string) => ROOT_FILES.has(t) || /^(src|bin|test|scripts|docs|examples|schema|python|equipment|\.github)\/[\w./-]+$/.test(t);
  const cited = [...new Set([...model.matchAll(/`([^`\s]+)`/g)].map((m) => m[1]!).filter(isPath))];

  it('names only files that exist', () => {
    expect(cited.length).toBeGreaterThanOrEqual(60);
    expect(cited.filter((p) => !existsSync(join(root, p)))).toEqual([]);
    // And its relative links.
    const links = [...model.matchAll(/\]\((?!https?:|#)([^)#\s]+)/g)].map((m) => m[1]!);
    expect(links.length).toBeGreaterThan(0);
    expect(links.filter((l) => !existsSync(join(root, 'docs', l)))).toEqual([]);
    // The check would catch a stale name.
    expect(isPath('src/scenario/validate.ts') && !existsSync(join(root, 'src/scenario/validate-old.ts'))).toBe(true);
  });

  it('covers every surface, citing code in every row and a test in every section with a table', () => {
    const sections = model.split(/^## /m).slice(1);
    const titles = sections.map((s) => s.split('\n')[0]!);
    for (const t of ['Scenario JSON from untrusted sources', 'Scene links and the hosted viewer', 'Built pages and the embed protocol', 'The MCP server (`openflow3d-mcp`)', 'The environment server (`openflow3d-env`)', 'Live data and plant bridges', 'Fleet write-back (`openflow3d/fleet-control`)', 'Signed model bundles (`openflow3d/bundle`)', 'Shared viewing (`openflow3d/share`, `openflow3d-share`)', 'The studio (`openflow3d studio`) and the container', 'The assistant panel (`openflow3d/assistant`)', 'Optional peer packages', 'The npm release path', 'CI and the repository'])
      expect(titles).toContain(t);
    for (const s of sections) {
      const rows = s.split('\n').filter((l) => /^\| (?!STRIDE)[A-Z, ]+ \|/.test(l));
      for (const row of rows) {
        const where = row.split('|').at(-2)!;
        expect([...where.matchAll(/`([^`\s]+)`/g)].some((m) => isPath(m[1]!)), `no file cited in: ${row}`).toBe(true);
      }
      if (rows.length) expect(s, `section "${s.split('\n')[0]}" cites no test`).toMatch(/`test\/[\w./-]+`/);
      if (rows.length) expect(s, `section "${s.split('\n')[0]}" has no residual risk`).toMatch(/\*\*Residual risk/);
    }
  });

  it('is linked from SECURITY.md and in the docs site menu', () => {
    expect(readFileSync(join(root, 'SECURITY.md'), 'utf8')).toContain('](docs/threat-model.md)');
    expect(readFileSync(join(root, 'scripts/build-docs.mjs'), 'utf8')).toContain("'docs/threat-model.md'");
  });
});
