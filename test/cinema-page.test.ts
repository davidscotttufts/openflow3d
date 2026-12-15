// `openflow3d build --cinema` and buildScenePage({ cinema }): one offline page with the film in it,
// and a bad script refused before a page is written. These need `npm run build` (skipped before it).
import { afterAll, describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const { spawnSync } = await mod('node:child_process');
const execPath = (globalThis as any).process.execPath as string;

const film = 'examples/cinema/distribution-centre-film.json';
const scene = 'examples/cinema/distribution-centre.json';

describe.skipIf(!distFresh())('a page with a cinema script', () => {
  const dir = mkdtempSync(join(tmpdir(), 'of3d-cinema-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const build = (cinema: string, out: string, ...more: string[]) => spawnSync(execPath, ['bin/openflow3d.mjs', 'build', scene, '--cinema', cinema, '-o', out, ...more], { encoding: 'utf8', timeout: 55_000 });

  it('builds one offline page holding the script, titled by it, within the page budget', () => {
    const out = join(dir, 'film.html');
    const r = build(film, out, '--assets', 'examples/assets', '--budget', '11000');
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const html = readFileSync(out, 'utf8');
    expect(html).toContain('<title>A distribution centre, from the yard to the trailer</title>');
    expect(html).toContain("default-src 'none'");
    const data = JSON.parse(/<script[^>]*id="of3d-scene"[^>]*>([\s\S]*?)<\/script>/.exec(html)![1]!);
    const { $schema: _, ...script } = JSON.parse(readFileSync(film, 'utf8'));
    expect(data.cinema).toMatchObject(script);
    expect(data.view.speed).toBe(2);
    // Its models are in the page, and the licences' credits are reported.
    expect(Object.keys(data.files)).toContain('film:semi-truck.glb');
    expect(r.stdout).toMatch(/credits shown in the page:[\s\S]*semi-truck\.glb: .*CC BY/);
  }, 60_000);

  it('refuses a script that names things the scenario lacks, with the path, and writes nothing', () => {
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, JSON.stringify({ cinema: 1, trucks: true, camera: { shots: [{ kind: 'follow', start: 0, end: 5, target: 'truck:nope' }] } }));
    const out = join(dir, 'bad.html');
    const r = build(bad, out);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('camera.shots[0].target: no dock "nope" in the scenario');
    expect(existsSync(out)).toBe(false);
  }, 60_000);

  it('refuses a model it cannot find, or one on the web, naming its key', () => {
    const build1 = (src: string) => {
      const f = join(dir, 'models.json');
      writeFileSync(f, JSON.stringify({ cinema: 1, models: { tractor: src } }));
      const r = build(f, join(dir, 'x.html'));
      expect(r.status).toBe(1);
      return r.stderr as string;
    };
    expect(build1('nope.glb')).toMatch(/models\.tractor: nope\.glb not found/);
    expect(build1('https://example.com/a.glb')).toMatch(/models\.tractor: .* is a URL/);
  }, 60_000);

  it('never overwrites the script', () => {
    const r = build(film, film);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/output is the input file/);
  }, 60_000);
});
