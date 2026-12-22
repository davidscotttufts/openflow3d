// `openflow3d export-aas`, `export-ngsi-ld`, `import-aas` and `import-ngsi-ld`:
// a library, a records file and a scenario out; records back in; the errors.
// Runs the built CLI (dist/).
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, readFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const generic = new URL('../equipment/generic.json', import.meta.url).pathname;
const line = new URL('../docs/cookbook/stations-along-line.json', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-interop-'));
const at = (f: string) => join(dir, f);
const library = JSON.parse(readFileSync(generic, 'utf8')).records;
const cli = async (...args: string[]) => {
  const r = await runNode([bin, ...args], { timeout: 55_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};

describe.skipIf(!built)('openflow3d export-aas / import-aas / export-ngsi-ld / import-ngsi-ld', () => {
  it('a whole library goes out as AAS and comes back the same, through files and stdout', async () => {
    const a = await cli('export-aas', '-o', at('aas.json'));
    expect(a.code).toBe(0);
    expect(a.out).toBe(`${at('aas.json')}: 12 shells, 24 submodels and 42 concept descriptions (AAS 3.0 JSON)\n`);
    const b = await cli('import-aas', at('aas.json'), '-o', at('back.json'));
    expect(b.code).toBe(0);
    expect(b.out).toMatch(/: 12 equipment records \(generic\.conveyor\.belt-transport, /);
    expect(JSON.parse(readFileSync(at('back.json'), 'utf8'))).toEqual({ records: library });
    // Without -o the JSON goes to stdout; the same bytes as the file.
    const c = await cli('export-aas', generic);
    expect(c.out).toBe(readFileSync(at('aas.json'), 'utf8'));
    expect(JSON.parse((await cli('import-aas', at('aas.json'))).out)).toEqual({ records: library });
    const d = await cli('export-aas', generic, '--id-base', 'urn:example:eq:');
    expect(JSON.parse(d.out).assetAdministrationShells[0].id).toBe('urn:example:eq:generic.conveyor.belt-transport/0.1.0/aas');
  }, 60_000);

  it('NGSI-LD: records out and back; a scenario gives its nodes and the records its notes name', async () => {
    expect((await cli('export-ngsi-ld', '-o', at('ents.json'))).out).toBe(`${at('ents.json')}: 12 NGSI-LD entities\n`);
    expect(JSON.parse((await cli('import-ngsi-ld', at('ents.json'))).out)).toEqual({ records: library });
    expect((await cli('equip', line, '--use', 'pack*=generic.station.manual-pack', '-o', at('line.json'))).code).toBe(0);
    const s = JSON.parse(readFileSync(at('line.json'), 'utf8'));
    const r = await cli('export-ngsi-ld', at('line.json'), '-o', at('line-ents.json'), '--scenario-id', 'line-1');
    expect(r.code).toBe(0);
    expect(r.out).toBe(`${at('line-ents.json')}: ${s.nodes.length + 2} NGSI-LD entities (${s.nodes.length} nodes, 1 equipment record)\n`);
    const ents = JSON.parse(readFileSync(at('line-ents.json'), 'utf8'));
    expect(ents[0].id).toBe('urn:ngsi-ld:FlowScenario:line-1');
    expect(ents.filter((e: { connectsTo?: unknown }) => e.connectsTo).length).toBeGreaterThan(0);
    // The scenario's records as AAS.
    const aas = await cli('export-aas', at('line.json'));
    expect(JSON.parse(aas.out).assetAdministrationShells.map((x: { id: string }) => x.id)).toEqual(['https://openflow3d.example/equipment/generic.station.manual-pack/0.1.0/aas']);
  }, 60_000);

  it('errors: one line, naming the file and what is wrong', async () => {
    const plain = await cli('export-aas', line);
    expect(plain.code).toBe(1);
    expect(plain.err).toMatch(/stations-along-line\.json: the scenario names no equipment records; set nodes from records first \(openflow3d equip\)/);
    expect((await cli('export-aas', generic, '--equipment', generic)).err).toMatch(/--equipment goes with a scenario/);
    expect((await cli('export-aas', generic, '--scenario-id', 'x')).err).toMatch(/--scenario-id does not apply to export-aas/);
    expect((await cli('export-ngsi-ld', generic, '--scenario-id', 'x')).err).toMatch(/--scenario-id goes with a scenario file/);
    expect((await cli('export-aas', generic, '--id-base', 'nope')).err).toMatch(/idBase must be an IRI or URN/);
    expect((await cli('import-aas')).err).toMatch(/openflow3d import-aas: give one file\. Usage: openflow3d import-aas <aas\.json>/);
    writeFileSync(at('bad-aas.json'), JSON.stringify({ assetAdministrationShells: [{ modelType: 'AssetAdministrationShell', id: 'urn:x', assetInformation: { assetKind: 'Type' } }] }));
    expect((await cli('import-aas', at('bad-aas.json'))).err).toMatch(/bad-aas\.json: fromAas: not a valid AAS environment: \$\.assetAdministrationShells\[0\]\.assetInformation: needs a globalAssetId/);
    expect((await cli('import-ngsi-ld', at('aas.json'))).err).toMatch(/aas\.json: fromNgsiLd: not valid NGSI-LD/);
    writeFileSync(at('other.json'), JSON.stringify({ hello: 1 }));
    expect((await cli('export-aas', at('other.json'))).err).toMatch(/other\.json: neither a scenario \(no "nodes"\) nor equipment records/);
    expect((await cli('import-aas', at('aas.json'), '-o', at('aas.json'))).err).toMatch(/is the input file/);
  }, 60_000);
});
