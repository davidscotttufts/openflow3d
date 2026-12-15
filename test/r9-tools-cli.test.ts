// Regrade 9 fixes for the CLI: `models add --models` refuses a scenario
// (finding 7); `size` at 1 or 2 units an hour (finding 1); `verify` names the
// equipment records it was not given instead of reading as tampering
// (finding 4); a malformed proof or an unsupported level is refused by
// `build --proof` and `verify` alike (findings 2 and 3).
import { describe, expect, it } from 'vitest';
import { proofDigest, proveScenario } from '../src/ai/proof.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, readFileSync, existsSync, realpathSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const bin = `${root}/bin/openflow3d.mjs`;
const dir: string = realpathSync(mkdtempSync(join(tmpdir(), 'of3d-r9c-')));
const at = (name: string) => join(dir, name);
const cli = (...args: string[]) => runNode([bin, ...args], { cwd: dir, timeout: 120_000 });

const P = (x: number, z: number) => [x, 0.8, z];
const line = {
  version: 1,
  name: 'cli line',
  duration: 300,
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval: { exp: 20 } },
    { type: 'track', id: 'belt', path: { start: P(0, 0), segments: [{ straight: 6 }] }, exits: ['st'] },
    { type: 'station', id: 'st', position: P(7, 0), processTime: 12, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Shipped / h', rate: 'out.consumed' }],
};
writeFileSync(at('s.json'), JSON.stringify(line));
const honest = proveScenario(line, { seeds: [1, 2], duration: 300, selfTest: false });
const forge = (edit: (p: any) => void) => {
  const p = JSON.parse(JSON.stringify(honest));
  edit(p);
  p.digest = proofDigest(p);
  return JSON.stringify(p);
};
/** A one-triangle glTF 0.5 m across: enough for models add. */
const glb = (() => {
  const pos = new Float32Array([0, 0, 0, 0.5, 0, 0, 0, 0.5, 0]);
  const bin = new Uint8Array(pos.buffer);
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [0.5, 0.5, 0] }],
    bufferViews: [{ buffer: 0, byteLength: bin.length }],
    buffers: [{ byteLength: bin.length }],
  });
  const pad = (s: Uint8Array, fill: number) => {
    const out = new Uint8Array(Math.ceil(s.length / 4) * 4).fill(fill);
    out.set(s);
    return out;
  };
  const j = pad(new TextEncoder().encode(json), 0x20);
  const b = pad(bin, 0);
  const out = new Uint8Array(12 + 8 + j.length + 8 + b.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x46546c67, true);
  v.setUint32(4, 2, true);
  v.setUint32(8, out.length, true);
  v.setUint32(12, j.length, true);
  v.setUint32(16, 0x4e4f534a, true);
  out.set(j, 20);
  v.setUint32(20 + j.length, b.length, true);
  v.setUint32(24 + j.length, 0x004e4942, true);
  out.set(b, 28 + j.length);
  return out;
})();
writeFileSync(at('tote.glb'), glb);

describe.skipIf(!distFresh())('CLI, regrade 9', () => {
  it('models add --models <a scenario> without --scenario is refused, and the scenario is unchanged (finding 7)', async () => {
    const before = readFileSync(at('s.json'), 'utf8');
    const r = await cli('models', 'add', 'node:st', 'tote.glb', '--models', 's.json');
    expect(r.code, r.out).toBe(1);
    expect(r.err).toMatch(/s\.json is a scenario \(it has nodes\), not a models file of slot: model\. Give the models file with --models, and the scenario with --scenario; s\.json is unchanged\./);
    expect(readFileSync(at('s.json'), 'utf8')).toBe(before);
    expect((await cli('validate', 's.json')).code).toBe(0);
    // A real models file is still added to.
    writeFileSync(at('m.json'), JSON.stringify({ station: { src: 'tote.glb' } }));
    const ok = await cli('models', 'add', 'node:st', 'tote.glb', '--models', 'm.json');
    expect(ok.code, ok.err).toBe(0);
    expect(Object.keys(JSON.parse(readFileSync(at('m.json'), 'utf8')))).toEqual(['station', 'node:st']);
  }, 120_000);

  it('size --demand 1 or 2 --process 60: 1 station, exit 0 (finding 1)', async () => {
    for (const demand of ['1', '2']) {
      const r = await cli('size', '--demand', demand, '--process', '60');
      expect(r.code, r.out + r.err).toBe(0);
      expect(r.out).toMatch(new RegExp(`^You need 1 station for ${demand} units? an hour`));
    }
  }, 120_000);

  it('verify of an honest proof made with a library verify was not given says to give --equipment (finding 4)', async () => {
    const library = JSON.parse(readFileSync(`${root}/equipment/generic.json`, 'utf8'));
    const pack = library.records.find((r: { id: string }) => r.id === 'generic.station.manual-pack');
    writeFileSync(at('lib.json'), JSON.stringify({ records: [{ ...pack, id: 'acme.station.pack', name: 'Acme pack bench' }] }));
    expect((await cli('equip', 's.json', '--use', 'st=acme.station.pack', '--equipment', 'lib.json', '-o', 'eq.json')).code).toBe(0);
    expect((await cli('prove', 'eq.json', '--equipment', 'lib.json', '--seeds', '1-2', '-o', 'eq.proof.json')).code).toBe(0);
    const r = await cli('verify', 'eq.json', '--proof', 'eq.proof.json');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/The records given do not include acme\.station\.pack \S+, which the proof names/);
    expect(r.out).toMatch(/verify loaded the generic library: give the library the proof was made with, with --equipment\./);
    const good = await cli('verify', 'eq.json', '--proof', 'eq.proof.json', '--equipment', 'lib.json');
    expect(good.code, good.out).toBe(0);
    expect(good.out).toMatch(/holds for eq\.json/);
  }, 120_000);

  it('a malformed proof or a level of 0.5 is refused by build --proof and by verify, quick or full (findings 2 and 3)', async () => {
    writeFileSync(at('null.json'), forge((p) => void (p.kpis = [null])));
    writeFileSync(at('lvl.json'), forge((p) => void (p.settings.level = 0.5)));
    for (const [file, msg] of [
      ['null.json', /Not a complete proof: it has a KPI that is not \{ name, n, mean, half, low, high \}/],
      ['lvl.json', /The proof cannot be checked: its level must be 0\.9, 0\.95 or 0\.99, not 0\.5\./],
    ] as const) {
      const b = await cli('build', 's.json', '--proof', file, '-o', `${file}.html`);
      expect(b.code, `${file}: ${b.out}`).toBe(1);
      expect(b.err).toMatch(msg);
      expect(existsSync(at(`${file}.html`))).toBe(false);
      for (const quick of [[], ['--quick']]) {
        const v = await cli('verify', 's.json', '--proof', file, ...quick);
        expect(v.code, `${file} ${quick}: ${v.err}`).toBe(1);
        expect(v.out).toMatch(msg);
        expect(v.err).not.toMatch(/tCritical/);
      }
    }
  }, 120_000);

  it('the nits: run shorter than a step, "1 unit an hour", no library function names, a ledger in a missing folder, a size that takes long', async () => {
    const tiny = await cli('run', 's.json', '--duration', '0.001');
    expect(tiny.code).toBe(1);
    expect(tiny.err).toMatch(/--duration 0\.001 s is less than half a step \(dt 0\.02 s\): nothing would run/);
    const odd = await cli('run', 's.json', '--duration', '100.035');
    expect(odd.out).toMatch(/: 100\.04 s simulated in/);
    expect((await cli('run', 's.json', '--duration', '60')).out).toMatch(/: 60 s simulated in/);

    const one = await cli('size', '--demand', '1', '--process', '60');
    expect(one.out).toMatch(/^You need 1 station for 1 unit an hour at 60 s each\.\nWith 1, the line finishes [\d.]+ units? an hour/);
    writeFileSync(at('text.json'), JSON.stringify({ demandPerHour: '400', processTime: 40 }));
    const text = await cli('size', 'text.json');
    expect(text.code).toBe(1);
    expect(text.err).toBe('openflow3d size: demandPerHour must be units per hour, more than 0 and at most 100,000, not the text "400"\n');

    const lvl = await cli('compare', 's.json', 's.json', '--duration', '100', '--warmup', '200');
    expect(lvl.err).toBe('openflow3d compare: warmup must be less than the duration (100 s), not 200 s\n');

    const ledger = await cli('prove', 's.json', '--seeds', '1-2', '-o', 'led.proof.json', '--ledger', 'missing-dir/l.ndjson');
    expect(ledger.code).toBe(1);
    expect(ledger.err).toMatch(/--ledger missing-dir\/l\.ndjson: the folder missing-dir does not exist/);
    expect(existsSync(at('led.proof.json'))).toBe(false);

    // A long sizing says so first (on stderr); --max-stations 1 keeps the test short.
    const big = await cli('size', '--demand', '3600', '--process', '1', '--hours', '2', '--max-stations', '1', '--json');
    expect(big.err).toMatch(/^Each station count tried simulates about 21,600 units; this can take minutes\./);
    expect(JSON.parse(big.out).stations).not.toBeUndefined();
    expect((await cli('size', '--demand', '300', '--process', '40', '--json')).err).toBe('');
  }, 300_000);
});
