// openflow3d/cameras through the built library: the camera_coverage MCP tool,
// `openflow3d build --cameras` pages, and the CLI. Sensitive cameras stay out
// of each unless the host turns them on. These need `npm run build` (skipped before it).
import { afterAll, describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { siteCameras, siteScenario } from './helpers/cameras-site.js';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const mod = (m: string): Promise<Loose> => import(/* @vite-ignore */ m);
const { mkdtempSync, rmSync, writeFileSync, readFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const { spawnSync } = await mod('node:child_process');
const proc = (globalThis as Loose).process;
const built = distFresh();
const tools: Loose = built ? await mod(new URL('../bin/mcp-tools.mjs', import.meta.url).pathname) : {};
const page: Loose = built ? await mod(new URL('../bin/build-scene.mjs', import.meta.url).pathname) : {};
const cli = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), 'of3d-cams-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const embedded = (html: string): Loose => {
  const at = html.indexOf('id="of3d-scene">') + 16;
  return JSON.parse(html.slice(at, html.indexOf('</script>', at)));
};

describe.skipIf(!built)('camera_coverage in the MCP server', () => {
  it('is listed, answers per zone and per equipment, and leaves sensitive cameras out', async () => {
    expect(tools.TOOLS.map((t: Loose) => t.name)).toContain('camera_coverage');
    const r = await tools.handlers.camera_coverage({ scenario: siteScenario(), cameras: siteCameras(), equipment: 'A1/lift/0', group: 'lift', atLeast: 2 });
    expect(r.sensitiveLeftOut).toBe(1);
    expect(JSON.stringify(r)).not.toMatch(/sec-south|South wall/);
    expect(r.equipment.seenBy.map((c: Loose) => c.id)).toEqual(['trk-front']);
    expect(r.group).toMatchObject({ ok: false, checked: 2 });
    expect(r.zones.map((z: Loose) => z.id)).toEqual(['north', 'south']);
    expect(r.provenance.camerasHash).toMatch(/^[0-9a-f]+$/);
    expect(r.note).toMatch(/not measured at a real site/);
  });

  it('includes them only when the server was started with OPENFLOW3D_MCP_SENSITIVE_CAMERAS=1', async () => {
    const before = proc.env.OPENFLOW3D_MCP_SENSITIVE_CAMERAS;
    proc.env.OPENFLOW3D_MCP_SENSITIVE_CAMERAS = '1';
    try {
      const r = await tools.handlers.camera_coverage({ scenario: siteScenario(), cameras: siteCameras() });
      expect(r.sensitiveLeftOut).toBe(0);
      expect(r.cameras.map((c: Loose) => c.id)).toContain('sec-south');
      // Asked by the assistant, not the host: still nothing.
      proc.env.OPENFLOW3D_MCP_SENSITIVE_CAMERAS = 'true';
      expect((await tools.handlers.camera_coverage({ scenario: siteScenario(), cameras: siteCameras() })).sensitiveLeftOut).toBe(1);
      // Nor can a call ask for them.
      await expect(tools.handlers.camera_coverage({ scenario: siteScenario(), cameras: siteCameras(), includeSensitive: true })).rejects.toThrow(/includeSensitive/);
    } finally {
      if (before === undefined) delete proc.env.OPENFLOW3D_MCP_SENSITIVE_CAMERAS;
      else proc.env.OPENFLOW3D_MCP_SENSITIVE_CAMERAS = before;
    }
  });

  it('names the problems in what it is given', async () => {
    const e = (a: Loose) => tools.handlers.camera_coverage(a).then(
      (r: Loose) => JSON.stringify(r),
      (err: Error) => err.message,
    );
    expect(await e({ scenario: siteScenario() })).toMatch(/Give `cameras`/);
    expect(await e({ scenario: siteScenario(), cameras: siteCameras(), cell: 0.01 })).toMatch(/cell: must be metres from 0.1 to 5/);
    expect(await e({ scenario: siteScenario(), cameras: { cameras: 1, list: [{ id: 'x', kind: 'cctv', position: [0, 3, 0] }] } })).toMatch(/list\[0\]\.kind/);
    expect(await e({ scenario: siteScenario(), cameras: siteCameras(), equipment: 'A9' })).toMatch(/no equipment "A9"/);
  });
});

describe.skipIf(!built)('pages built with cameras', () => {
  it('carry the cameras without sensitive ones, and use the cameras runtime', () => {
    const r = page.buildScenePage({ scenario: siteScenario(), cameras: siteCameras() });
    const data = embedded(r.html);
    expect(data.cameras.list.map((c: Loose) => c.id)).toEqual(['trk-front', 'insp-pick', 'amr-cam']);
    expect(r.html).not.toContain('sec-south');
    expect(r.html).not.toContain('South wall');
    expect(r.report.join('\n')).toMatch(/cameras: 3 in the page, 1 sensitive left out/);
    expect(r.html).toContain('of3d-cam-list'); // the cameras runtime is in the page
    const all = embedded(page.buildScenePage({ scenario: siteScenario(), cameras: siteCameras(), includeSensitiveCameras: true }).html);
    expect(all.cameras.list).toHaveLength(4);
    // Without cameras: the usual runtime, no camera code.
    expect(page.buildScenePage({ scenario: siteScenario() }).html).not.toContain('of3d-cam-list');
    expect(() => page.buildScenePage({ scenario: siteScenario(), cameras: { cameras: 1, list: [{ id: 'x', kind: 'cctv' }] } })).toThrow(/cameras: list\[0\]\.kind/);
  });

  it('openflow3d build --cameras writes them, and --include-sensitive-cameras keeps the sensitive ones', () => {
    writeFileSync(join(dir, 'site.json'), JSON.stringify(siteScenario()));
    writeFileSync(join(dir, 'cams.json'), JSON.stringify(siteCameras()));
    const run = (...a: string[]) => spawnSync(proc.execPath, [cli, 'build', join(dir, 'site.json'), '-o', join(dir, 'site.html'), ...a], { encoding: 'utf8' });
    let r = run('--cameras', join(dir, 'cams.json'));
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(dir, 'site.html'), 'utf8')).not.toContain('sec-south');
    r = run('--cameras', join(dir, 'cams.json'), '--include-sensitive-cameras');
    expect(r.status, r.stderr).toBe(0);
    expect(embedded(readFileSync(join(dir, 'site.html'), 'utf8')).cameras.list).toHaveLength(4);
    r = run('--include-sensitive-cameras');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/needs --cameras/);
    // A bad cameras file: the message names that file, not the scenario.
    writeFileSync(join(dir, 'bad-cams.json'), JSON.stringify({ cameras: 1, list: [{ id: 'x', kind: 'cctv', position: [0, 3, 0] }] }));
    r = run('--cameras', join(dir, 'bad-cams.json'));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(`${join(dir, 'bad-cams.json')}:\n  list[0].kind: must be one of`);
    expect(r.stderr).not.toContain(join(dir, 'site.json'));
  });
});
