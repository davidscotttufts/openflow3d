// @vitest-environment jsdom
// The page runtime (mountScene, what every `openflow3d build` page and view.js run) runs lifts that share traffic
// (`liftGroups`) with the figures of a Node run for each rule, and draws the lifts without errors; a group itself has
// nothing to draw. The built page is the real builder's, its embedded scene mounted as the runtime does. jsdom has no
// WebGL: three's WebGLRenderer is a stand-in.
import { afterEach, describe, expect, it, vi } from 'vitest';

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
const { scenarioTimeline } = await import('../src/scenario/build.js');
const { VerticalLift } = await import('../src/core/equipment/lift.js');

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync, existsSync } = await mod('node:fs');
const { spawnSync } = await mod('node:child_process');
const proc = (globalThis as any).process;
// (jsdom gives import.meta.url an http address: files are read from the repository root, where vitest runs)
const root: string = proc.cwd();
const plant = () => JSON.parse(readFileSync(`${root}/docs/cookbook/lift-groups.json`, 'utf8'));
const withRule = (rule: string) => {
  const s = plant();
  s.liftGroups[0].rule = rule;
  return s;
};
const T = 600;

/** The page `openflow3d build` makes of a scenario: its embedded scene data (the builder runs in a child Node process). */
function builtScene(scenario: unknown): any {
  const code = `import(${JSON.stringify(`${root}/bin/build-scene.mjs`)}).then((m) => process.stdout.write(m.buildScenePage(JSON.parse(process.argv[1])).html))`;
  const r = spawnSync(proc.execPath, ['--input-type=module', '-e', code, JSON.stringify({ scenario })], { encoding: 'utf8', maxBuffer: 64 << 20, timeout: 55_000 });
  if (r.status !== 0) throw new Error(r.stderr);
  const html: string = r.stdout;
  const at = html.indexOf('id="of3d-scene">') + 16;
  return JSON.parse(html.slice(at, html.indexOf('</script>', at)));
}

const fresh = () => (document.body.innerHTML = '<main id="view"></main>');
afterEach(() => (globalThis as { view?: { dispose(): void } }).view?.dispose());

describe('a page of lifts in a group', () => {
  it.each([
    ['shortestQueue (the cookbook plant)', plant],
    ['nearest', () => withRule('nearest')],
    ['roundRobin', () => withRule('roundRobin')],
  ] as const)('%s: mounts, runs with the figures of a Node run and draws both lifts', (_n, make) => {
    fresh();
    const errors: unknown[] = [];
    const onError = vi.spyOn(console, 'error').mockImplementation((...a) => void errors.push(a));
    const view = mountScene({ title: 'Lift group', scenario: make(), view: { autoplay: false } } as never);
    view.seek(T);
    const main = scenarioTimeline(make());
    main.seek(T);
    expect(view.sim.metrics.snapshot()).toEqual(main.sim.metrics.snapshot());
    expect(view.sim.metrics.count('down.assigned')).toBeGreaterThan(0);
    const lifts = [...view.sim.nodes].filter((n) => n instanceof VerticalLift);
    expect(lifts.map((l) => l.id).sort()).toEqual(['lift-a', 'lift-b']);
    for (const id of ['lift-a', 'lift-b']) expect(view.scene.getObjectByName(`lift:${id}`), id).toBeDefined();
    expect(errors).toEqual([]);
    onError.mockRestore();
  });

  it.skipIf(!existsSync(`${root}/dist/standalone/scene.js`))('the page openflow3d build makes: its embedded scene mounts and runs as Node does', () => {
    fresh();
    const data = builtScene(plant());
    expect(data.scenario.liftGroups).toEqual(plant().liftGroups);
    const view = mountScene({ ...data, view: { ...data.view, autoplay: false } });
    view.seek(T);
    const main = scenarioTimeline(plant());
    main.seek(T);
    expect(view.sim.metrics.snapshot()).toEqual(main.sim.metrics.snapshot());
  }, 60_000);
});
