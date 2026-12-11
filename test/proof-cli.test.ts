import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { spawnSync } = await mod('node:child_process');
const { mkdtempSync, readFileSync, writeFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const node = (globalThis as any).process.execPath as string;

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-proof-'));
const at = (name: string) => join(dir, name);
const cli = (...args: string[]): { code: number; out: string; err: string } => {
  const r = spawnSync(node, [bin, ...args], { encoding: 'utf8', timeout: 110_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const spur = new URL('../docs/cookbook/spur-station.json', import.meta.url).pathname;
const line = new URL('../docs/cookbook/stations-along-line.json', import.meta.url).pathname;

describe.skipIf(!built)('openflow3d prove, verify, size, equip', () => {
  it('prove writes a proof that verify accepts, and build puts it in the page', () => {
    const p = cli('prove', spur, '-o', at('spur.proof.json'), '--seeds', '1-2', '--duration', '900', '--ledger', at('runs.ndjson'));
    expect(p.code, p.err).toBe(0);
    expect(p.out).toMatch(/proof [0-9a-f]{16}/);
    const proof = JSON.parse(readFileSync(at('spur.proof.json'), 'utf8'));
    expect(proof.format).toBe('openflow3d.proof/1');
    const row = JSON.parse(readFileSync(at('runs.ndjson'), 'utf8').trim());
    expect(row).toMatchObject({ proofDigest: proof.digest, scenarioDigest: proof.scenario.digest, verdict: proof.verdict });
    // The proof never replaces the scenario it proves.
    writeFileSync(at('own.json'), readFileSync(spur, 'utf8'));
    const own = cli('prove', at('own.json'), '-o', at('own.json'), '--seeds', '1', '--duration', '60');
    expect(own.code).not.toBe(0);
    expect(own.err).toMatch(/the output is the input file/);
    expect(JSON.parse(readFileSync(at('own.json'), 'utf8')).nodes).toBeDefined();
    expect(cli('verify', spur, '--proof', at('spur.proof.json')).out).toMatch(/^✓ .*proving it again gives the same evidence/m);
    const other = cli('verify', line, '--proof', at('spur.proof.json'));
    expect(other.code).toBe(1);
    expect(other.out).toMatch(/another scenario/);
    const page = cli('build', spur, '-o', at('spur.html'), '--proof', at('spur.proof.json'));
    expect(page.code, page.err).toBe(0);
    expect(readFileSync(at('spur.html'), 'utf8')).toContain(proof.digest);
    // A proof for another scenario is not put in a page.
    const wrong = cli('build', line, '-o', at('line.html'), '--proof', at('spur.proof.json'));
    expect(wrong.code).not.toBe(0);
    expect(wrong.err).toMatch(/does not hold/);
  }, 240_000);

  it('size answers in sentences and writes the scenario, proof and page', () => {
    const r = cli('size', '--demand', '120', '--process', '20', '--hours', '0.5', '-o', at('sized.json'), '--proof', at('sized.proof.json'), '--page', at('sized.html'));
    expect(r.code, r.err + r.out).toBe(0);
    expect(r.out).toMatch(/^You need \d+ stations? for 120 units an hour/);
    expect(cli('verify', at('sized.json'), '--proof', at('sized.proof.json'), '--quick').code).toBe(0);
    expect(readFileSync(at('sized.html'), 'utf8')).toContain(JSON.parse(readFileSync(at('sized.proof.json'), 'utf8')).digest);
    expect(cli('size', '--demand', '120').code).not.toBe(0);
  }, 240_000);

  it('equip lists the library, sets nodes and refuses a bad mapping', () => {
    const list = cli('equip', '--list');
    expect(list.out).toMatch(/generic\.station\.manual-pack\s+station\s+estimate/);
    const r = cli('equip', line, '--use', 'pack*=generic.station.manual-pack', '-o', at('equipped.json'));
    expect(r.code, r.err).toBe(0);
    const s = JSON.parse(readFileSync(at('equipped.json'), 'utf8'));
    expect(s.equipment.map((e: { node: string }) => e.node)).toEqual(['pack1', 'pack2', 'pack3']);
    expect(cli('validate', at('equipped.json'), '--strict').code).toBe(0);
    // A page built from it carries the records it names, for the card shown on a click.
    const page = cli('build', at('equipped.json'), '-o', at('equipped.html'));
    expect(page.code, page.err).toBe(0);
    const data = JSON.parse(/<script type="application\/json" id="of3d-scene">([\s\S]*?)<\/script>/.exec(readFileSync(at('equipped.html'), 'utf8'))![1]!);
    expect(data.equipment.map((r: { id: string }) => r.id)).toEqual(['generic.station.manual-pack']);
    // A note whose record is not in the library is a warning, and the page still builds.
    const odd = JSON.parse(readFileSync(at('equipped.json'), 'utf8'));
    odd.equipment[0].version = '9.9.9';
    writeFileSync(at('odd.json'), JSON.stringify(odd));
    const warned = cli('build', at('odd.json'), '-o', at('odd.html'));
    expect(warned.code).toBe(0);
    expect(warned.err).toMatch(/generic\.station\.manual-pack 9\.9\.9 is not in the generic library/);
    const bad = cli('equip', line, '--use', 'pack1=generic.conveyor.belt-transport', '-o', at('x.json'));
    expect(bad.code).not.toBe(0);
    expect(bad.err).toMatch(/is a conveyor record/);
    // A folder of record files is a library too.
    writeFileSync(at('rec.json'), JSON.stringify({ openebf: '0.1', id: 'acme.station.fast', version: '1.0.0', name: 'Fast station', class: 'station', behaviour: { cycleTime: 12 }, basis: { source: 'Test record', confidence: 'measured' } }));
    expect(cli('equip', '--list', '--equipment', dir).out).toMatch(/acme\.station\.fast\s+station\s+measured/);
  }, 120_000);
});
