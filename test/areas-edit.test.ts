// Editing areas (model, undo), drawing one on the floor, and the panel of figures.
import { describe, expect, it } from 'vitest';
import { AreasEditor, sparkline } from '../src/areas/index.js';

const sq = (x: number): [number, number][] => [[x, 0], [x + 4, 0], [x + 4, 4], [x, 4]];

describe('AreasEditor', () => {
  it('adds, moves and inserts corners, refuses what breaks the file, and undoes and redoes', () => {
    const ed = new AreasEditor();
    const seen: number[] = [];
    ed.onChange((f) => void seen.push(f.list.length));
    ed.addArea({ id: 'a', polygon: sq(0) });
    ed.insertCorner('a', 0); // between (0,0) and (4,0)
    expect(ed.value.list[0]!.polygon[1]).toEqual([2, 0]);
    ed.moveCorner('a', 1, 2, -1);
    ed.moveArea('a', 10, 0);
    expect(ed.value.list[0]!.polygon.slice(0, 2)).toEqual([[10, 0], [12, -1]]);
    expect(() => ed.addArea({ id: 'a', polygon: sq(20) })).toThrow(/used by another area/);
    expect(() => ed.removeCorner('nope', 0)).toThrow(/no area "nope"/);
    ed.removeCorner('a', 1);
    ed.removeCorner('a', 0);
    expect(() => ed.removeCorner('a', 0)).toThrow(/at least 3 corners/);
    ed.updateArea('a', { name: 'Packing', figures: { oee: { good: 85 } } });
    expect(ed.value.list[0]!.name).toBe('Packing');
    expect(ed.undo()).toBe(true);
    expect(ed.value.list[0]!.name).toBeUndefined();
    expect(ed.redo()).toBe(true);
    expect(ed.value.list[0]!.name).toBe('Packing');
    ed.removeArea('a');
    expect(ed.value.list).toEqual([]);
    expect(seen.length).toBe(10);
    // The value is a copy.
    const v = ed.value;
    v.list.push({ id: 'x', polygon: sq(0) });
    expect(ed.value.list).toEqual([]);
  });
});

describe('sparkline', () => {
  it('draws the history from left to right, low to high', () => {
    expect(sparkline([{ t: 0, value: 0 }, { t: 10, value: 10 }], { width: 12, height: 12 })).toBe('<svg width="12" height="12" aria-hidden="true"><path d="M1.0,11.0L11.0,1.0" fill="none" stroke="#2a6fdb" stroke-width="1.5"/></svg>');
    expect(sparkline([{ t: 0, value: 3 }])).toMatch(/<svg width="80" height="20" aria-hidden="true"><\/svg>/);
  });
});
