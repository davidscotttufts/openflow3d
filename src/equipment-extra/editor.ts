// The layout editor's palette items for openflow3d/equipment-extra's node
// types: a starting node of each that passes the checks, with a sink for its
// output, for a person to change in the properties panel. Give them to the
// editor with registerPaletteKind(...EXTRA_PALETTE_KINDS) from openflow3d/editor
// (openflow3d-equipment-extra.js does it on a page with openflow3d-editor.js).
import type { ExtraPaletteKind } from '../editor/palette.js';
import type { NodeSpec } from '../scenario/spec.js';

const n = (o: object) => o as NodeSpec;
const num = (v: unknown, d: number) => (typeof v === 'number' ? v : d);

/** Stacker crane, cube-grid storage and tugger train, for the editor's palette. */
export const EXTRA_PALETTE_KINDS: readonly ExtraPaletteKind[] = [
  {
    type: 'stacker',
    label: 'Stacker crane',
    template: ([x, z], id, fresh) => {
      const out = fresh('outfeed');
      return [
        n({ type: 'stacker', id, position: [x, 0, z], bays: 20, levels: 6, retrieveInterval: { exp: 120 }, output: out, fill: { share: 0.5 } }),
        n({ type: 'sink', id: out, position: [x - 1.5, 0.8, z] }),
      ];
    },
    // Rack length: bays × 1.4 m pitch (the crane's default), two racks and its aisle wide; the
    // position is the P/D station at the rack's near end, so the box runs forward from it.
    size: (node) => {
      const o = node as unknown as { bays?: number; bayPitch?: number };
      return [num(o.bays, 20) * num(o.bayPitch, 1.4), 3.2];
    },
    offset: (node) => {
      const o = node as unknown as { bays?: number; bayPitch?: number };
      return [(num(o.bays, 20) * num(o.bayPitch, 1.4)) / 2, 0];
    },
  },
  {
    type: 'cubegrid',
    label: 'Cube storage',
    template: ([x, z], id, fresh) => {
      const out = fresh('pick');
      return [
        n({ type: 'cubegrid', id, position: [x, 0, z], columns: 8, rows: 6, depth: 6, robots: 3, requestInterval: { exp: 30 }, ports: [{ at: [-1, 2], output: out }] }),
        n({ type: 'sink', id: out, position: [x - 2, 0.8, z + 1] }),
      ];
    },
    // The position is the grid's corner: columns run along its heading, rows across it.
    size: (node) => {
      const o = node as unknown as { columns?: number; rows?: number; cellSize?: number };
      const c = num(o.cellSize, 0.7);
      return [num(o.columns, 8) * c, num(o.rows, 6) * c];
    },
    offset: (node) => {
      const o = node as unknown as { columns?: number; rows?: number; cellSize?: number };
      const c = num(o.cellSize, 0.7);
      return [(num(o.columns, 8) * c) / 2, (num(o.rows, 6) * c) / 2];
    },
  },
  {
    type: 'tugger',
    label: 'Tugger train',
    template: ([x, z], id, fresh) => {
      const out = fresh('line');
      return [
        n({ type: 'tugger', id, route: [[x, z], [x + 20, z], [x + 20, z + 10], [x, z + 10]], interval: 600, stops: [{ id: `${id}-stop`, at: 1, output: out, pickInterval: { exp: 400 } }] }),
        n({ type: 'sink', id: out, position: [x + 21, 0.8, z] }),
      ];
    },
    // Drawn and picked by its route, a closed loop.
    line: (node) => {
      const r = (node as unknown as { route?: unknown }).route;
      if (!Array.isArray(r) || r.length < 2 || !r.every((q) => Array.isArray(q) && q.length === 2 && q.every((v) => typeof v === 'number'))) return null;
      const pts = r as [number, number][];
      return [...pts, pts[0]!];
    },
  },
];
