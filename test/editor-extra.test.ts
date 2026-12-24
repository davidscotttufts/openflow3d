// The layout editor with openflow3d/equipment-extra's palette items: placed,
// they make a valid scenario; drawn by their size or route, moved, and edited
// by their values. (Registering is global, so this file has its own worker.)
import { describe, expect, it } from 'vitest';
import { EXTRA_PALETTE_KINDS } from '../src/equipment-extra/index.js';
import { LayoutModel, PALETTE_KINDS, fieldsFor, footprint, paletteKinds, registerPaletteKind } from '../src/editor/index.js';
import { validateScenario } from '../src/scenario/validate.js';

describe('extra palette kinds', () => {
  it('join the palette after the core kinds, and each placed one gives a valid scenario', () => {
    expect(paletteKinds()).toEqual([...PALETTE_KINDS]);
    registerPaletteKind(...EXTRA_PALETTE_KINDS);
    expect(paletteKinds()).toEqual([...PALETTE_KINDS, 'stacker', 'cubegrid', 'tugger']);
    for (const k of ['stacker', 'cubegrid', 'tugger'] as const) {
      const m = new LayoutModel();
      const id = m.place(k as never, [10, 4]);
      expect(id).toBe(`${k}-1`);
      expect(validateScenario(m.scenario), k).toEqual([]);
      expect(m.issues({ build: true }).filter((i) => i.severity === 'error'), k).toEqual([]);
    }
  });

  it('are drawn by their size at their position, moved with their route, and edited by their values', () => {
    registerPaletteKind(...EXTRA_PALETTE_KINDS);
    const m = new LayoutModel();
    const s = m.place('stacker' as never, [10, 4]);
    expect(footprint(m.scenario.nodes.find((x) => x.id === s)!)).toEqual({ centre: [10, 4], length: 28, width: 3.2, heading: 0 });
    const t = m.place('tugger' as never, [0, 0]);
    m.move(t, [5, 2]);
    expect((m.scenario.nodes.find((x) => x.id === t) as unknown as { route: number[][] }).route[0]).toEqual([5, 2]);
    const f = fieldsFor(m.scenario.nodes.find((x) => x.id === s)!, m.scenario);
    expect(f.find((x) => x.key === 'bays')).toMatchObject({ kind: 'number' });
    expect(f.find((x) => x.key === 'position')).toMatchObject({ kind: 'point' });
    expect(f.find((x) => x.key === 'output')).toMatchObject({ kind: 'ref', options: expect.arrayContaining(['outfeed-1']) });
    expect(f.find((x) => x.key === 'retrieveInterval')).toMatchObject({ kind: 'json' });
  });
});
