// @vitest-environment jsdom
// The page runtime (mountScene, what every `openflow3d build` page and view.js run) shows aisles with front lanes,
// banded and climbing shuttles, a lift for shuttles only and racks more than two deep: it builds them, runs them and
// draws them without errors. jsdom has no WebGL: three's WebGLRenderer is a stand-in.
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
const { StorageAisle } = await import('../src/core/equipment/storage.js');

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
// (jsdom gives import.meta.url an http address: the cookbook is read from the repository root, where vitest runs)
const root = (globalThis as { process?: { cwd(): string } }).process!.cwd();
const cookbook = (f: string) => JSON.parse(readFileSync(`${root}/docs/cookbook/storage-aisle-${f}.json`, 'utf8'));
const changeLift = () => {
  const s = cookbook('bands');
  s.nodes[0].shuttle = { levels: 2, changeTime: 4, changeLift: {} };
  return s;
};

const fresh = () => (document.body.innerHTML = '<main id="view"></main>');
afterEach(() => (globalThis as { view?: { dispose(): void } }).view?.dispose());

describe('a page of an aisle with the stages', () => {
  it.each([
    ['front lanes', () => cookbook('lanes'), 10],
    ['banded shuttles', () => cookbook('bands'), 4],
    ['climbing shuttles', () => cookbook('climb'), 4],
    ['racks three deep', () => cookbook('deep'), 6],
    ['a lift for shuttles only', changeLift, 4],
  ] as const)('%s: mounts, runs and draws every shuttle', (_n, make, shuttles) => {
    fresh();
    const errors: unknown[] = [];
    const onError = vi.spyOn(console, 'error').mockImplementation((...a) => void errors.push(a));
    const view = mountScene({ title: 'Aisle', scenario: make(), view: { autoplay: false } } as never);
    view.seek(240);
    const aisle = [...view.sim.nodes].find((n) => n instanceof StorageAisle)!;
    expect(aisle.shuttleStates()).toHaveLength(shuttles);
    const drawn = view.scene.getObjectByName('aisle:aisle:shuttles')!.children[0] as { count: number };
    expect(drawn.count).toBe(shuttles);
    expect(view.sim.metrics.count('aisle.retrieved') + view.sim.metrics.count('aisle.stored')).toBeGreaterThan(0);
    expect(errors).toEqual([]);
    onError.mockRestore();
  });
});
