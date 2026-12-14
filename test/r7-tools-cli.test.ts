// Regrade 7 fixes for the CLI and MCP: no command writes over one of its
// inputs (through a link too) or writes two outputs to one file; verify
// --quick and build --proof say the proof was not re-run; a string tolerance
// and a malformed proof get clear messages; build_scene_page carries a proof.
import { describe, expect, it } from 'vitest';
import { boxMesh, writeGlb } from '../src/assets/index.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const proc = (globalThis as any).process;
const { mkdtempSync, writeFileSync, readFileSync, symlinkSync, existsSync, realpathSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const { spawn } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const bin = `${root}/bin/openflow3d.mjs`;
const cli = (...args: string[]) => runNode([bin, ...args], { timeout: 110_000 });
const dir: string = realpathSync(mkdtempSync(join(tmpdir(), 'of3d-r7c-')));
const at = (name: string) => join(dir, name);
/** Write a file and return its path and text, to check later that it was left as it was. */
const file = (name: string, text: string) => (writeFileSync(at(name), text), { path: at(name), text });
const same = (f: { path: string; text: string }) => expect(readFileSync(f.path, 'utf8')).toBe(f.text);

const P = (x: number, z: number) => [x, 0.8, z];
const line = {
  version: 1,
  name: 'cli line',
  duration: 300,
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval: { exp: 20 } },
    { type: 'track', id: 'belt', path: { start: P(0, 0), segments: [{ straight: 6 }] }, exits: ['pack'] },
    { type: 'station', id: 'pack', position: P(7, 0), processTime: 12, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Shipped / h', rate: 'out.consumed' }],
};
const json = (x: unknown) => `${JSON.stringify(x, null, 2)}\n`;
const scenario = file('s.json', json(line));
const library = { path: `${root}/equipment/generic.json`, text: readFileSync(`${root}/equipment/generic.json`, 'utf8') };

describe.skipIf(!distFresh())('CLI: no output replaces an input, or another output', () => {
  it('prove -o over its --reference file refuses, and the figures stay', async () => {
    const ref = file('ref.json', json([{ kpi: 'Shipped / h', value: 170, source: 'site' }]));
    const r = await cli('prove', scenario.path, '--seeds', '1-2', '--reference', ref.path, '-o', ref.path);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/the output is the input file .*ref\.json \(--reference\)/);
    same(ref);
  }, 120_000);

  it('prove -o through a link to its --equipment library refuses', async () => {
    const lib = file('lib.json', library.text);
    symlinkSync(lib.path, at('lib-link.json'));
    const r = await cli('prove', scenario.path, '--seeds', '1-2', '--equipment', lib.path, '-o', at('lib-link.json'));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/\(--equipment\)/);
    same(lib);
  }, 120_000);

  it('prove -o and --ledger on one file refuse (the ledger line made the proof invalid JSON)', async () => {
    const r = await cli('prove', scenario.path, '--seeds', '1-2', '-o', at('p.json'), '--ledger', at('p.json'));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/-o and --ledger name the same file/);
    expect(existsSync(at('p.json'))).toBe(false);
  }, 120_000);

  it('equip -o over its --equipment library refuses', async () => {
    const lib = file('elib.json', library.text);
    const r = await cli('equip', scenario.path, '--use', 'pack=generic.station.manual-pack', '-o', lib.path, '--equipment', lib.path);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/\(--equipment\)/);
    same(lib);
  }, 120_000);

  it('models add --models naming the --scenario refuses, and the scenario stays valid', async () => {
    const s = file('ms.json', json(line));
    writeFileSync(at('m.glb'), writeGlb([boxMesh('m', [0, 0, 0], [1, 1, 1])]));
    // Before: exit 0, and the scenario got a "station" slot ("$.station: unknown field").
    const r = await cli('models', 'add', 'station', at('m.glb'), '--models', s.path, '--scenario', s.path);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/the --models output is the input file .*ms\.json \(--scenario\)/);
    same(s);
  }, 120_000);

  it('build --target openwop-plugin refuses an -o that is not a page', async () => {
    const victim = file('victim.json', json({ keep: true }));
    const r = await cli('build', '--target', 'openwop-plugin', '-o', victim.path);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/must end in \.html/);
    same(victim);
  }, 120_000);

  it('build -o naming its --proof refuses', async () => {
    const p = await cli('prove', scenario.path, '--seeds', '1-2', '-o', at('pp.json'));
    expect(p.code, p.err).toBe(0);
    const proof = file('proof.html', readFileSync(at('pp.json'), 'utf8'));
    const r = await cli('build', scenario.path, '-o', proof.path, '--proof', proof.path);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/the output is the input file .*proof\.html/);
    same(proof);
  }, 120_000);

  it('size -o and --proof on one file refuse', async () => {
    const r = await cli('size', '--demand', '120', '--process', '20', '-o', at('x.json'), '--proof', at('x.json'));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/-o and --proof name the same file/);
    expect(existsSync(at('x.json'))).toBe(false);
  }, 120_000);
});

describe.skipIf(!distFresh())('CLI: proofs are not called checked unless they were re-run', () => {
  const forge = (p: any, edit: (p: any) => void, digest: (p: any) => string) => {
    const f = JSON.parse(JSON.stringify(p));
    edit(f);
    f.digest = digest(f);
    return f;
  };

  it('verify --quick and build --proof say what they checked; an edited and re-digested proof is not called pass', async () => {
    const { proofDigest } = await import(`${root}/dist/ai/index.js`);
    const p = await cli('prove', scenario.path, '--seeds', '1-3', '-o', at('q.json'));
    expect(p.code, p.err).toBe(0);
    const proof = JSON.parse(readFileSync(at('q.json'), 'utf8'));
    // Figures only: a changed verdict is caught even by --quick now (it must follow from the checks; r8-tools-fix.test.ts).
    const forged = forge(proof, (f) => void (f.kpis[0].mean *= 3), proofDigest);
    writeFileSync(at('forged.json'), json(forged));
    const q = await cli('verify', scenario.path, '--proof', at('forged.json'), '--quick');
    expect(q.code).toBe(0);
    // Before: "✓ … holds …".
    expect(q.out).toMatch(/is consistent with .*s\.json; not re-run: .*were not re-run; leave out --quick/);
    expect(q.out).not.toMatch(/holds/);
    expect((await cli('verify', scenario.path, '--proof', at('forged.json'))).code).toBe(1);
    const b = await cli('build', scenario.path, '-o', at('f.html'), '--proof', at('forged.json'));
    expect(b.code).toBe(0);
    expect(b.out).toMatch(/not re-run otherwise .*The page shows it as not re-run until a viewer re-runs it/);
  }, 120_000);

  it('an empty reference fingerprint fails verify --quick and build --proof', async () => {
    const { proofDigest } = await import(`${root}/dist/ai/index.js`);
    const proof = JSON.parse(readFileSync(at('q.json'), 'utf8'));
    writeFileSync(at('nofp.json'), json(forge(proof, (f) => (f.reference.fingerprint = ''), proofDigest)));
    const q = await cli('verify', scenario.path, '--proof', at('nofp.json'), '--quick');
    expect(q.code).toBe(1);
    expect(q.out).toMatch(/records no reference run/);
    expect((await cli('build', scenario.path, '-o', at('n.html'), '--proof', at('nofp.json'))).code).toBe(1);
  }, 120_000);

  it('a malformed proof gets a message, not a JavaScript error', async () => {
    writeFileSync(at('bad.json'), json({ format: 'openflow3d.proof/1' }));
    const v = await cli('verify', scenario.path, '--proof', at('bad.json'));
    expect(v.code).toBe(1);
    expect(`${v.out}${v.err}`).toMatch(/Not a complete proof: it has no digest/);
    expect(`${v.out}${v.err}`).not.toMatch(/Cannot read properties/);
    const b = await cli('build', scenario.path, '-o', at('bad.html'), '--proof', at('bad.json'));
    expect(b.err).toMatch(/Not a complete proof/);
  }, 120_000);

  it('a --reference tolerance given as text is refused with a message', async () => {
    writeFileSync(at('tref.json'), json([{ kpi: 'Shipped / h', value: 66, tolerance: '0.05', source: 't' }]));
    const r = await cli('prove', scenario.path, '--seeds', '1-2', '--reference', at('tref.json'));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/"tolerance"\?: share as a number \(0\.05, not "0\.05"\)/);
  }, 120_000);
});

describe.skipIf(!distFresh())('MCP build_scene_page carries a proof', () => {
  it('puts a proof that holds in the page, and refuses one for another scenario', async () => {
    const work = realpathSync(mkdtempSync(join(tmpdir(), 'of3d-r7m-')));
    const p = spawn(proc.execPath, [`${root}/bin/openflow3d-mcp.mjs`], { cwd: work, stdio: ['pipe', 'pipe', 'inherit'] });
    const waiting = new Map<number, (m: any) => void>();
    createInterface({ input: p.stdout }).on('line', (l: string) => {
      const m = JSON.parse(l);
      waiting.get(m.id)?.(m);
    });
    let next = 1;
    const call = (method: string, params: unknown = {}) =>
      new Promise<any>((resolve) => {
        const id = next++;
        waiting.set(id, resolve);
        p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    const tool = async (name: string, args: unknown) => (await call('tools/call', { name, arguments: args })).result;
    try {
      await call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '0' } });
      const proof = (await tool('prove_scenario', { scenario: line, seeds: [1, 2] })).structuredContent;
      const ok = await tool('build_scene_page', { scenario: line, proof, name: 'with-proof' });
      expect(ok.isError, JSON.stringify(ok)).toBeUndefined();
      const html = readFileSync(join(work, ok.structuredContent.file), 'utf8');
      expect(html).toContain(proof.digest);
      const other = await tool('build_scene_page', { scenario: { ...line, name: 'other' }, proof, name: 'other' });
      expect(other.isError).toBe(true);
      expect(other.content[0].text).toMatch(/proof: it does not hold for this scenario/);
      const notObject = await tool('build_scene_page', { scenario: line, proof: 'x' });
      expect(notObject.isError).toBe(true);
    } finally {
      p.kill();
    }
  }, 120_000);
});

describe.skipIf(!distFresh())('build: which runtime a page gets', () => {
  // The page carries its runtime inline: scene-evidence.js (with the evidence panel and the equipment card)
  // for a page with a proof or equipment records, else the smaller scene.js. Forcing either one broke nothing before.
  const runtime = (f: string) => readFileSync(`${root}/dist/standalone/${f}`, 'utf8').replace(/<\/script/gi, '<\\/script');
  const evidenceJs = runtime('scene-evidence.js');
  const sceneJs = runtime('scene.js');

  it('the two runtimes differ, and neither contains the other', () => {
    expect(evidenceJs).not.toBe(sceneJs);
    expect(evidenceJs.includes(sceneJs) || sceneJs.includes(evidenceJs)).toBe(false);
  });

  it('a plain page gets scene.js; a page with a proof, or with equipment records, gets scene-evidence.js', async () => {
    const { buildScenePage } = await import(`${root}/bin/build-scene.mjs`);
    const { proveScenario } = await import(`${root}/dist/ai/index.js`);
    const plain = buildScenePage({ scenario: line }).html;
    expect(plain).toContain(sceneJs);
    expect(plain).not.toContain(evidenceJs);
    const proved = buildScenePage({ scenario: line, proof: proveScenario(line, { seeds: [1, 2], selfTest: false }) }).html;
    expect(proved).toContain(evidenceJs);
    expect(proved).not.toContain(sceneJs);
    const lib = JSON.parse(library.text).records;
    const record = lib.find((r: { id: string }) => r.id === 'generic.station.manual-pack');
    const withRecords = buildScenePage({ scenario: line, equipment: [record] }).html;
    expect(withRecords).toContain(evidenceJs);
  }, 120_000);
});
