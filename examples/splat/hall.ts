// An invented hall as a stand-in for a captured splat (openflow3d/splat,
// docs/splat.md). It is made here from numbers: no real building, no real
// capture. The hall is placed around the goods-to-person example layout; the
// "capture" is the same hall in other coordinates (z up, a different scale,
// turned and moved), as a phone or scanner app might give it. The picked
// points carry a few centimetres of error, as picking by eye does.
import { type AlignmentPair, type SplatData, type SplatTransform, applyTransform, invertTransform, syntheticHall, transformSplats } from '../../src/splat/index.js';

/** The hall's size (metres) and column grid. Assumed figures for the example. */
export const HALL = { width: 36, depth: 20, height: 8, columnSpacing: 12 } as const;

/** Where the hall's south-west inside corner is in the layout. */
const PLACE: SplatTransform = { scale: 1, rotation: [0, 0, 0, 1], translation: [-12, 0, -5] };

const turn = (ax: [number, number, number], deg: number): [number, number, number, number] => {
  const n = Math.hypot(...ax);
  const h = (deg * Math.PI) / 360;
  return [(ax[0] / n) * Math.sin(h), (ax[1] / n) * Math.sin(h), (ax[2] / n) * Math.sin(h), Math.cos(h)];
};

/** The capture's coordinates to the layout's: the answer the alignment should find. */
export const CAPTURE_TO_LAYOUT: SplatTransform = { scale: 1 / 0.42, rotation: turn([1, 0.15, -0.1], -92), translation: [3.1, -0.7, 2.4] };

/** The hall as the "capture": splats in the capture's own coordinates. */
export function capturedHall(splats = 60_000): SplatData {
  const hall = syntheticHall({ ...HALL, splats, seed: 11 });
  return transformSplats(transformSplats(hall.splats, PLACE), invertTransform(CAPTURE_TO_LAYOUT));
}

/** Points a person picked: floor corners and column feet, with seeded picking error (3 cm on the splat, 1 cm on the drawing). */
export function pickedPairs(): AlignmentPair[] {
  const hall = syntheticHall({ ...HALL, splats: 100, seed: 11 });
  const inv = invertTransform(CAPTURE_TO_LAYOUT);
  let s = 12345;
  const noise = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296 - 0.5;
  };
  const named: [string, [number, number, number]][] = [
    ['south-west floor corner', hall.corners[0]!],
    ['south-east floor corner', hall.corners[1]!],
    ['north-east floor corner', hall.corners[2]!],
    ['north-west floor corner', hall.corners[3]!],
    ...hall.columns.map((c, i): [string, [number, number, number]] => [`column ${i + 1} foot`, c]),
  ];
  const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
  return named.map(([label, local]) => {
    const layout = applyTransform(PLACE, local);
    const splat = applyTransform(inv, layout);
    return { label, splat: splat.map((v) => r4(v + noise() * 0.06 * 0.42)) as [number, number, number], layout: layout.map((v) => r4(v + noise() * 0.02)) as [number, number, number] };
  });
}

/** The crop box for the example: the inside of the hall, below the roof. */
export const HALL_CROP = { min: [-12.2, -0.3, -5.2] as [number, number, number], max: [24.2, 7.2, 15.2] as [number, number, number] };
