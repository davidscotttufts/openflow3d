// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';

// The page `openflow3d build` makes, rebuilt in jsdom: the page shell from the
// real builder, then the page runtime (mountScene) on its embedded scene. jsdom
// has no WebGL, so three's WebGLRenderer is a stand-in that draws nothing; the
// DOM around the canvas (controls, KPIs, live region) is the real one.
vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  WebGLRenderer: class {
    domElement = document.createElement('canvas');
    shadowMap = { enabled: false, type: 0 };
    info = { render: { calls: 0, triangles: 0 } };
    outputColorSpace = '';
    toneMapping = 0;
    setPixelRatio() {}
    setSize() {}
    render() {}
    dispose() {}
  },
}));

const { mountScene } = await import('../src/standalone/mount.js');
// The page shell comes from bin/build-scene.mjs, which needs dist/ (npm run build;
// CI builds first). It runs in a child Node process: under jsdom, node:url (which
// the builder uses) rejects jsdom's URL objects.
const nodeMod = (m: string) => import(m) as Promise<any>;
const { existsSync } = await nodeMod('node:fs');
const { spawnSync } = await nodeMod('node:child_process');
const proc = (globalThis as any).process;
// Under jsdom import.meta.url is not a file URL: paths are from the project root (vitest's cwd).
const root: string = proc.cwd();
const builder = `${root}/bin/build-scene.mjs`;
const built = existsSync(`${root}/dist/standalone/scene.js`) && existsSync(builder);

function buildHtml(options: object): string {
  const code = `import(${JSON.stringify(builder)}).then((m) => process.stdout.write(m.buildScenePage(JSON.parse(process.argv[1])).html))`;
  const r = spawnSync(proc.execPath, ['--input-type=module', '-e', code, JSON.stringify(options)], { encoding: 'utf8', maxBuffer: 64 << 20, timeout: 55_000 });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout;
}

/** Load the built page's HTML into this document, without its runtime script, and mount the scene the way the runtime does. */
async function page(extra: object = {}) {
  const html = buildHtml({ scenario: { ...goodsToPersonSpec({ stations: 2 }), duration: 900 }, ...extra });
  const withoutRuntime = html.replace(/<script>[\s\S]*<\/script>/, '');
  document.open();
  document.write(withoutRuntime);
  document.close();
  const data = JSON.parse(document.getElementById('of3d-scene')!.textContent!);
  const view = mountScene(data, { embed: false });
  view.pause();
  view.renderAt(600);
  return view;
}

afterEach(() => {
  (globalThis as { view?: { dispose(): void } }).view?.dispose();
});

describe.skipIf(!built)('built page: accessibility audit and number format', () => {
  it('has no axe-core violations (WCAG 2.x A/AA rules that jsdom can check)', async () => {
    await page({ title: 'Picking line' });
    const axe = (await import('axe-core')).default;
    const result = await axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] },
      // jsdom does no layout or painting: contrast can't be measured there.
      rules: { 'color-contrast': { enabled: false } },
    });
    const problems = result.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
    expect(problems).toEqual([]);
    // It really looked at the page: the canvas, the toolbar and the KPI region were checked.
    const checked = new Set(result.passes.flatMap((p) => p.nodes.map((n) => n.target.join(' '))));
    expect([...checked].some((t) => t.includes('canvas'))).toBe(true);
    expect([...checked].some((t) => t.includes('#bar'))).toBe(true);
    expect(document.querySelector('#kpis[role=region][aria-label]')).not.toBeNull();
    expect(document.querySelector('[aria-live=polite]')).not.toBeNull();
  }, 60_000);

  it('KPI numbers follow the page language (lang de: "25 %"), or strings.locale when set', async () => {
    const pct = () => [...document.querySelectorAll('#kpis b')].map((b) => b.textContent!).filter((t) => t.includes('%'));
    await page({ lang: 'de' });
    expect(document.documentElement.lang).toBe('de');
    expect(pct().length).toBeGreaterThan(0);
    expect(pct().every((t) => /^\d+ %$/.test(t))).toBe(true);
    (globalThis as { view?: { dispose(): void } }).view?.dispose();
    await page({});
    expect(pct().every((t) => /^\d+%$/.test(t))).toBe(true);
    (globalThis as { view?: { dispose(): void } }).view?.dispose();
    await page({ lang: 'en', strings: { locale: 'fr-FR' } });
    expect(pct().every((t) => /^\d+ %$/.test(t))).toBe(true);
  }, 60_000);
});
