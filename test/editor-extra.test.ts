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
    // The position is the P/D station at the rack's near end: the rack runs 28 m forward from it.
    expect(footprint(m.scenario.nodes.find((x) => x.id === s)!)).toEqual({ centre: [24, 4], length: 28, width: 3.2, heading: 0 });
    expect(m.hitTest([30, 4])?.id).toBe(s);
    expect(m.hitTest([0, 4])).toBeNull();
    // A cube grid's position is its corner: 8 × 6 cells of 0.7 m run along and across from it.
    const g = m.place('cubegrid' as never, [0, 20]);
    const gf = footprint(m.scenario.nodes.find((x) => x.id === g)!)!;
    expect([gf.centre[0], gf.centre[1], gf.length, gf.width].map((v) => +v.toFixed(6))).toEqual([2.8, 22.1, 5.6, 4.2]);
    expect(m.hitTest([5, 23])?.id).toBe(g);
    expect(m.hitTest([-2, 18])).toBeNull();
    const t = m.place('tugger' as never, [0, 0]);
    m.move(t, [5, 2]);
    expect((m.scenario.nodes.find((x) => x.id === t) as unknown as { route: number[][] }).route[0]).toEqual([5, 2]);
    // Drawn and picked by its route: a point on the first leg selects it.
    expect(m.shapes().find((x) => x.id === t)?.line).toEqual([[5, 2], [25, 2], [25, 12], [5, 12], [5, 2]]);
    expect(m.hitTest([15, 2])?.id).toBe(t);
    const f = fieldsFor(m.scenario.nodes.find((x) => x.id === s)!, m.scenario);
    expect(f.find((x) => x.key === 'bays')).toMatchObject({ kind: 'number' });
    expect(f.find((x) => x.key === 'position')).toMatchObject({ kind: 'point' });
    expect(f.find((x) => x.key === 'output')).toMatchObject({ kind: 'ref', options: expect.arrayContaining(['outfeed-1']) });
    expect(f.find((x) => x.key === 'retrieveInterval')).toMatchObject({ kind: 'json' });
  });
});
