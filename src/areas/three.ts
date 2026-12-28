/**
 * openflow3d/areas/three: areas drawn on the floor of a three.js scene, such as
 * `FlowView`'s: a filled shape coloured by status (or a figure's value) and an
 * outline. Experimental (v1.x).
 */
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, LineBasicMaterial, LineLoop, Mesh, MeshBasicMaterial, Shape, ShapeGeometry, Vector2 } from 'three';
import type { Camera } from 'three';
import type { AreasFile, FigureStatus } from './areas.js';
import type { AreasEditor } from './edit.js';
import { type FloorToolOptions, floorPointer } from '../layers/layers.js';

/** Fill colours by status. */
export const STATUS_COLORS: Record<FigureStatus, string> = { good: '#1f9e74', warning: '#d9a21b', bad: '#d23f3f', none: '#8a94a6' };

export interface AreasLayerOptions {
  /** Height above the floor, metres. Default 0.02. */
  y?: number;
  /** Fill opacity. Default 0.28. */
  opacity?: number;
}

export class AreasLayer {
  readonly group = new Group();
  private readonly fills = new Map<string, Mesh>();
  private readonly y: number;

  constructor(
    readonly file: AreasFile,
    opts: AreasLayerOptions = {},
  ) {
    this.y = opts.y ?? 0.02;
    this.group.name = 'areas';
    for (const a of file.list) {
      // Shape in x, -z: rotated −90° about x it lies on the floor with world z = the area's z.
      const s = new Shape(a.polygon.map(([x, z]) => new Vector2(x, -z)));
      const fill = new Mesh(new ShapeGeometry(s), new MeshBasicMaterial({ color: new Color(STATUS_COLORS.none), transparent: true, opacity: opts.opacity ?? 0.28, depthWrite: false, side: DoubleSide }));
      fill.rotation.x = -Math.PI / 2;
      fill.position.y = this.y;
      fill.name = `area:${a.id}`;
      fill.renderOrder = 1;
      const pts: number[] = [];
      for (const [x, z] of a.polygon) pts.push(x, this.y + 0.005, z);
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(pts, 3));
      const line = new LineLoop(g, new LineBasicMaterial({ color: new Color(a.color ?? '#3a4252') }));
      line.name = `area-outline:${a.id}`;
      this.fills.set(a.id, fill);
      this.group.add(fill, line);
    }
  }

  /** Colour an area by a status. */
  setStatus(area: string, status: FigureStatus): void {
    this.setColor(area, STATUS_COLORS[status]);
  }

  /** Colour an area with any CSS colour. */
  setColor(area: string, color: string): void {
    const m = this.fills.get(area);
    if (!m) throw new Error(`AreasLayer: no area "${area}"`);
    (m.material as MeshBasicMaterial).color.set(color);
  }

  dispose(): void {
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      (o as Mesh).geometry.dispose();
      ((o as Mesh).material as MeshBasicMaterial).dispose();
    }
    this.fills.clear();
  }
}

/**
 * Draw a new area on the floor: click its corners, then double-click, press
 * Enter or click the first corner again to close it (three corners at least);
 * Escape drops it. The area goes to the editor with the id `newId()` gives.
 * `onDraft` gets the corners so far, to draw a preview. Returns a function that stops it.
 */
export function areaDrawTool(
  canvas: HTMLElement,
  camera: Camera,
  editor: AreasEditor,
  opts?: { newId?: () => string; onDraft?: (corners: readonly [number, number][]) => void; snap?: number; closeWithin?: number; onError?: (error: Error) => void },
): () => void;
/** The same with `camera` as a function giving the camera shown now (`() => view.camera`), and `floorAt` to find the corners instead (`FloorToolOptions`). */
export function areaDrawTool(
  canvas: HTMLElement,
  camera: Camera | (() => Camera),
  editor: AreasEditor,
  opts?: { newId?: () => string; onDraft?: (corners: readonly [number, number][]) => void; snap?: number; closeWithin?: number; onError?: (error: Error) => void } & FloorToolOptions,
): () => void;
export function areaDrawTool(
  canvas: HTMLElement,
  camera: Camera | (() => Camera),
  editor: AreasEditor,
  opts: { newId?: () => string; onDraft?: (corners: readonly [number, number][]) => void; snap?: number; closeWithin?: number; onError?: (error: Error) => void } & FloorToolOptions = {},
): () => void {
  let corners: [number, number][] = [];
  let n = editor.value.list.length;
  const newId = opts.newId ?? (() => {
    const ids = new Set(editor.value.list.map((a) => a.id));
    let id: string;
    do id = `area-${++n}`;
    while (ids.has(id));
    return id;
  });
  // + 0 turns −0 into 0.
  const snap = (v: number) => (opts.snap ? Math.round(v / opts.snap) * opts.snap : v) + 0;
  const draft = () => opts.onDraft?.(corners.map((c) => [...c] as [number, number]));
  // An area the editor refuses (corners in a line, crossing edges) keeps its draft, to fix or drop with Escape.
  const close = () => {
    if (corners.length >= 3)
      try {
        editor.addArea({ id: newId(), polygon: corners });
      } catch (e) {
        (opts.onError ?? ((err: Error) => console.warn(`areaDrawTool: ${err.message}`)))(e as Error);
        return;
      }
    corners = [];
    draft();
  };
  const at = floorPointer(canvas, camera, opts.floorAt);
  const click = (e: MouseEvent) => {
    const p = at(e);
    if (!p) return;
    const c: [number, number] = [snap(p.x), snap(p.z)];
    const first = corners[0];
    if (first && corners.length >= 3 && Math.hypot(c[0] - first[0], c[1] - first[1]) <= (opts.closeWithin ?? 0.5)) return close();
    const last = corners[corners.length - 1];
    if (last && last[0] === c[0] && last[1] === c[1]) return;
    corners.push(c);
    draft();
  };
  const dbl = () => close();
  const key = (e: KeyboardEvent) => {
    // Keys typed into a field elsewhere on the page are not for the drawing.
    const t = e.target as { tagName?: string; isContentEditable?: boolean } | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName ?? ''))) return;
    if (e.key === 'Enter') close();
    else if (e.key === 'Escape') {
      corners = [];
      draft();
    } else if (e.key === 'Backspace' && corners.length) {
      corners.pop();
      draft();
    }
  };
  canvas.addEventListener('click', click);
  canvas.addEventListener('dblclick', dbl);
  canvas.ownerDocument.addEventListener('keydown', key);
  return () => {
    canvas.removeEventListener('click', click);
    canvas.removeEventListener('dblclick', dbl);
    canvas.ownerDocument.removeEventListener('keydown', key);
  };
}
