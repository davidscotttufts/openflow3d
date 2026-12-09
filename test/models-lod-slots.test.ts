import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { loadModels, modelLibrary } from '../src/three/index.js';

const model = () => {
  const g = new Group();
  g.add(new Mesh(new BoxGeometry(0.5, 1.7, 0.3), new MeshStandardMaterial()));
  return g;
};
const lodWarnings = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((c) => String(c[0])).filter((s) => /\blod\b/.test(s));

afterEach(() => vi.restoreAllMocks());

// Only loads switch level of detail (loads.ts); docs/assets.md says so. `lod` on any other slot is ignored, with a warning.
describe('lod on slots that never switch', () => {
  it('modelLibrary warns, naming the slot, for lod on node:, operator and aisle slots', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    modelLibrary({
      'node:st': { src: model(), lod: [{ distance: 1, src: null }] },
      operator: { src: model(), lod: [{ distance: 30, src: model() }] },
      'aisle.shuttle': { src: model(), lod: [{ distance: 30, src: null }] },
    });
    const w = lodWarnings(warn);
    expect(w).toHaveLength(3);
    expect(w[0]).toMatch(/slot "node:st" has lod set, but only load slots \("load", "load:<kind>"\) switch level of detail; this slot always shows its full model/);
    expect(w.join('\n')).toContain('slot "operator"');
    expect(w.join('\n')).toContain('slot "aisle.shuttle"');
  });

  it('loadModels warns the same way', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await loadModels({ station: { src: model(), lod: [{ distance: 20, src: null }] } });
    expect(lodWarnings(warn)).toEqual([expect.stringContaining('slot "station" has lod set')]);
  });

  it('load slots, and slots without lod, say nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    modelLibrary({ load: { src: model(), lod: [{ distance: 40, src: null }] }, 'load:tote': { src: model(), lod: [{ distance: 40, src: null }] }, operator: { src: model() }, 'node:st': { src: model(), lod: [] } });
    await loadModels({ 'load:tote': { src: model(), lod: [{ distance: 40, src: null }] } });
    expect(lodWarnings(warn)).toEqual([]);
  });
});
