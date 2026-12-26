// DXF and layout import for hosts: warnings with stable codes and params, a report of
// what the import made of the drawing (joined pieces too), an explicit layer map, and
// typed errors for a binary DXF or a DWG, recognised by the file's first bytes.
import { describe, expect, it } from 'vitest';
import { checkDxfSignature, dxfToLayout, DxfFormatError, layoutToScenario, parseDxf, type DxfImportReport, type ImportWarning } from '../src/core/index.js';

const dxf = (entities: string[], units: number | null = 4) =>
  [
    ...(units === null ? [] : ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', String(units), '0', 'ENDSEC']),
    '0', 'SECTION', '2', 'ENTITIES', ...entities.flatMap((e) => e.split('|')), '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');
const line = (layer: string, x1: number, y1: number, x2: number, y2: number, handle?: string) =>
  `0|LINE|${handle ? `5|${handle}|` : ''}8|${layer}|10|${x1}|20|${y1}|11|${x2}|21|${y2}`;
const insert = (layer: string, x: number, y: number) => `0|INSERT|8|${layer}|2|STN|10|${x}|20|${y}|50|0`;

// One of everything dxfToLayout warns about.
const messy = dxf(
  [
    line('CONVEYOR', 0, 0, 4, 0, '1A'),
    line('CONVEYOR', 4, 0, 8, 0, '1B'),
    line('CONVEYOR', 8, 0, 12, 0, '1C'),
    line('CONVEYOR', 0, 5, 6, 5, '2A'),
    line('CONVEYOR', 3, 3, 3, 3, '2F'), // zero length
    line('CONVEYOR', 0, 'x' as never, 1, 1, '30'), // not a number
    '0|ARC|5|40|8|CONVEYOR|10|0|20|0|40|-1|50|0|51|90', // radius below zero
    '0|ARC|5|41|8|CONVEYOR|10|0|20|9|40|1|50|0|51|90|210|0.6|220|0|230|0.8', // tilted
    '0|LWPOLYLINE|5|50|8|STATIONS|90|0|70|0', // no points
    insert('STATIONS', 13, 0),
    line('WALLS', 0, 0, 100, 0),
  ],
  null,
);

describe('coded import warnings', () => {
  it('gives every dxfToLayout warning a stable code and params, beside the same English message', () => {
    const told: ImportWarning[] = [];
    const messages: string[] = [];
    dxfToLayout(messy, { onWarning: (m) => messages.push(m), onCodedWarning: (w) => told.push(w) });
    expect(told.map((w) => w.message)).toEqual(messages);
    expect(told.map((w) => ({ code: w.code, params: w.params }))).toMatchInlineSnapshot(`
      [
        {
          "code": "DXF_NO_UNITS",
          "params": {
            "insunits": "missing",
          },
        },
        {
          "code": "DXF_ZERO_LENGTH",
          "params": {
            "handle": "2F",
            "layer": "CONVEYOR",
            "points": 2,
            "type": "LINE",
          },
        },
        {
          "code": "DXF_NOT_NUMBERS",
          "params": {
            "handle": "30",
            "layer": "CONVEYOR",
            "type": "LINE",
          },
        },
        {
          "code": "DXF_BAD_RADIUS",
          "params": {
            "handle": "40",
            "layer": "CONVEYOR",
            "radius": -1,
            "type": "ARC",
          },
        },
        {
          "code": "DXF_TILTED",
          "params": {
            "extrusion": [
              "0.600",
              "0.000",
              "0.800",
            ],
            "handle": "41",
            "layer": "CONVEYOR",
            "type": "ARC",
          },
        },
        {
          "code": "DXF_EMPTY_POLYLINE",
          "params": {
            "handle": "50",
            "layer": "STATIONS",
            "type": "LWPOLYLINE",
          },
        },
        {
          "code": "DXF_NOT_NUMBERS_COUNT",
          "params": {
            "count": 1,
          },
        },
      ]
    `);
  });

  it('tells onWarning the messages as before, one argument each', () => {
    const messages: unknown[][] = [];
    dxfToLayout(messy, { onWarning: (...args: unknown[]) => messages.push(args) } as never);
    expect(messages).toHaveLength(7);
    expect(messages.every((a) => a.length === 1)).toBe(true);
    expect(messages[1]![0]).toBe('LINE 2F on layer "CONVEYOR": zero length, skipped');
  });

  it('reports what the import made of the drawing, with the pieces joined into each conveyor', () => {
    let report: DxfImportReport | undefined;
    const layout = dxfToLayout(messy, { onReport: (r) => (report = r) });
    expect(layout.conveyors).toHaveLength(3);
    expect(report).toMatchObject({
      entities: 11,
      pieces: 5, // three joined lines, the lone line, the tilted arc
      conveyors: 3,
      piecesPerConveyor: [3, 1, 1],
      joined: 2,
      stations: 1,
      skipped: 4, // zero length, not a number, bad radius, empty polyline
      layers: { CONVEYOR: 'conveyor', STATIONS: 'station', WALLS: 'none' },
    });
    expect(report!.warnings.map((w) => w.code)).toEqual(['DXF_NO_UNITS', 'DXF_ZERO_LENGTH', 'DXF_NOT_NUMBERS', 'DXF_BAD_RADIUS', 'DXF_TILTED', 'DXF_EMPTY_POLYLINE', 'DXF_NOT_NUMBERS_COUNT']);
    expect(() => dxfToLayout(messy, { onReport: 'yes' as never })).toThrow(/onReport must be a function/);
  });

  it('codes layoutToScenario warnings too', () => {
    const told: ImportWarning[] = [];
    layoutToScenario(
      {
        conveyors: [
          { points: [[0, 0]] },
          { points: [[1, 1], [1, 1]] },
          { points: [[0, 10], [10, 10]] },
          { points: [[10, 10], [20, 10]] },
          { points: [[10, 10], [10, 20]] },
          { points: [[30, 0], [40, 0], [40, 10], [30, 0]] },
        ],
        stations: [{ at: [100, 100] }],
      },
      { onCodedWarning: (w) => told.push(w) },
    );
    expect(told.map(({ code, params }) => ({ code, params }))).toEqual([
      { code: 'LAYOUT_TOO_FEW_POINTS', params: { id: 'conveyor1', points: 1 } },
      { code: 'LAYOUT_ZERO_LENGTH', params: { id: 'conveyor2', points: 2 } },
      { code: 'LAYOUT_SHARED_END', params: { id: 'conveyor3', next: ['conveyor4', 'conveyor5'] } },
      { code: 'LAYOUT_CLOSED_LOOP', params: { ids: ['conveyor6'] } },
      { code: 'LAYOUT_STATION_UNREACHED', params: { id: 'station1' } },
    ]);
  });
});

describe('an explicit layer map', () => {
  const text = dxf([line('BELT A', 0, 0, 5, 0), line('Feed 2', 0, 3, 5, 3), insert('BELT A', 9, 9), insert('Pack bench', 6, 0), insert('PACK', 6, 3)]);

  it('takes the named layers as given, ahead of the patterns, and the rest by the patterns', () => {
    let report: DxfImportReport | undefined;
    const layout = dxfToLayout(text, { scale: 1, layers: { 'Feed 2': 'conveyor', 'Pack bench': 'none' }, onReport: (r) => (report = r) });
    // BELT A by the pattern (conveyor: its INSERT is not a station); Feed 2 by the map; PACK by the pattern.
    expect(layout.conveyors.map((c) => c.points)).toEqual([[[0, 0], [5, 0]], [[0, 3], [5, 3]]]);
    expect(layout.stations).toEqual([{ at: [6, 3], yaw: -0 }]);
    expect(report!.layers).toEqual({ 'BELT A': 'conveyor', 'Feed 2': 'conveyor', 'Pack bench': 'none', PACK: 'station' });
    // A map can turn a pattern's choice round, and names are exact.
    const again = dxfToLayout(text, { scale: 1, layers: { 'BELT A': 'station', 'belt a': 'none' } });
    expect(again.conveyors).toHaveLength(0);
    expect(again.stations.map((s) => s.at)).toEqual([[9, 9], [6, 0], [6, 3]]);
  });

  it('is checked', () => {
    expect(() => dxfToLayout(text, { layers: [] as never })).toThrow(/layers must be an object of layer name/);
    expect(() => dxfToLayout(text, { layers: { 'BELT A': 'belt' as never } })).toThrow(`dxfToLayout: layers["BELT A"] must be 'conveyor', 'station' or 'none', not "belt"`);
    expect(() => dxfToLayout(text, { layers: null as never })).toThrow(TypeError);
  });
});

describe('binary DXF and DWG', () => {
  const bytes = (head: string, ...tail: number[]) => new Uint8Array([...head].map((c) => c.charCodeAt(0)).concat(tail));
  const binaryDxf = bytes('AutoCAD Binary DXF\r\n', 0x1a, 0, 0, 0, 0xff);
  const dwg = bytes('AC1032', 0, 0, 0, 0, 0, 0x0f, 0xa3, 0x40);

  it('throws a DxfFormatError with a code, from the bytes or the text, that says how to convert', () => {
    const caught = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return e as DxfFormatError;
      }
      throw new Error('did not throw');
    };
    for (const input of [binaryDxf, binaryDxf.buffer, new TextDecoder('latin1').decode(binaryDxf)]) {
      const e = caught(() => checkDxfSignature(input));
      expect(e).toBeInstanceOf(DxfFormatError);
      expect(e).toBeInstanceOf(Error);
      expect(e.code).toBe('DXF_BINARY');
      expect(e.message).toBe('This is a binary DXF, which is not supported: save the drawing as ASCII DXF and try again.');
    }
    for (const input of [dwg, new TextDecoder('latin1').decode(dwg)]) {
      const e = caught(() => checkDxfSignature(input));
      expect(e.code).toBe('DWG_UNSUPPORTED');
      expect(e.message).toBe('This is a DWG file (AC1032); DWG is not supported: save the drawing as ASCII DXF and try again.');
    }
    // The importers throw the same errors.
    expect(caught(() => dxfToLayout(new TextDecoder('latin1').decode(dwg))).code).toBe('DWG_UNSUPPORTED');
    expect(caught(() => parseDxf(new TextDecoder('latin1').decode(binaryDxf))).code).toBe('DXF_BINARY');
  });

  it('lets an ASCII DXF and other bytes through', () => {
    expect(() => checkDxfSignature(dxf([]))).not.toThrow();
    expect(() => checkDxfSignature(bytes('  0\r\nSECTION\r\n'))).not.toThrow();
    expect(() => checkDxfSignature(new Uint8Array(0))).not.toThrow();
    // Only from the start: AC10 inside a file is not a DWG.
    expect(() => checkDxfSignature(bytes('0\nAC1015\n'))).not.toThrow();
    // A view into a larger buffer reads from its own start.
    const big = new Uint8Array(64);
    big.set(dwg, 8);
    expect(() => checkDxfSignature(big.subarray(8))).toThrow(DxfFormatError);
  });
});
