// Cameras in the layout editor (openflow3d/editor/three): drawn over its plan
// as a dot with a view wedge; place one with the Camera button and a click,
// drag the dot to move it and the handle to aim it, or use the keyboard.
// The cameras file is edited beside the scenario (CameraEdits), never inside it.
import type { Viewport } from '../editor/viewport.js';
import { CameraEdits } from './edits.js';
import { aimAt, cameraName, lensOf } from './model.js';
import type { CameraExportOptions } from './share.js';
import { CAMERA_KINDS, type CameraKind, type CamerasFile } from './spec.js';
import { CAMERA_COLOURS } from './three.js';
import { type CameraStrings, defaultCameraStrings } from './strings.js';

const SVG = 'http://www.w3.org/2000/svg';

/** Text of the camera tools in the editor, for translation. */
export interface CameraEditorStrings {
  place: string;
  kind: string;
  export: string;
  undo: string;
  redo: string;
  /** A camera's dot: {name}, {kind}. */
  item: string;
  /** Keyboard help for a camera's dot. */
  help: string;
}

export const defaultCameraEditorStrings: CameraEditorStrings = {
  place: 'Place camera',
  kind: 'Camera kind',
  export: 'Export cameras',
  undo: 'Undo camera change',
  redo: 'Redo camera change',
  item: '{name} ({kind} camera)',
  help: 'Arrow keys move it (Shift: 1 m), [ and ] turn it, Delete removes it.',
};

export interface CameraEditorOptions {
  /** The cameras file to edit, or a `CameraEdits` to share. Default: an empty file. */
  cameras?: CamerasFile | CameraEdits;
  /** Called after every change with the file as it is now. */
  onChange?: (file: CamerasFile) => void;
  /** Called by Export cameras with the JSON text; default: the browser downloads cameras.json. */
  onExport?: (json: string) => void;
  /** Keep sensitive cameras in the export. Default false: they are left out (see docs/cameras.md). */
  includeSensitive?: boolean;
  /** Height of a placed camera, metres. Default 4. */
  height?: number;
  strings?: Partial<CameraEditorStrings>;
  kinds?: Partial<CameraStrings['kinds']>;
}

/** The camera tools added to a layout editor. */
export interface CameraEditor {
  readonly edits: CameraEdits;
  /** True while a click on the plan places a camera. */
  readonly placing: boolean;
  /** The kind the next placed camera gets. */
  kind: CameraKind;
  setPlacing(on: boolean): void;
  /** Export the cameras file (sensitive cameras as `includeSensitive` says). */
  exportFile(opts?: CameraExportOptions): string;
  /** Draw now (after the plan moved). */
  redraw(): void;
  dispose(): void;
}

const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (m, k: string) => v[k] ?? m);
const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/**
 * Add camera placing, moving and aiming to a mounted layout editor.
 * `container` is the element the editor was mounted in; `editor` gives the
 * plan's viewport (`mountLayoutEditor`'s result).
 *
 * ```ts
 * const editor = mountLayoutEditor(el, { scenario });
 * const cams = attachCameraEditor(editor, el, { cameras: camerasFile, onChange: save });
 * ```
 */
export function attachCameraEditor(editor: { readonly viewport: Viewport }, container: HTMLElement, opts: CameraEditorOptions = {}): CameraEditor {
  if (!editor || !editor.viewport || typeof editor.viewport.toScreen !== 'function') throw new TypeError('attachCameraEditor: editor must be a mounted layout editor (mountLayoutEditor)');
  const stage = container?.querySelector?.('.of3d-ed-stage') as HTMLElement | null;
  if (!stage) throw new TypeError('attachCameraEditor: container must be the element the layout editor was mounted in (no .of3d-ed-stage in it)');
  const known = ['cameras', 'onChange', 'onExport', 'includeSensitive', 'height', 'strings', 'kinds'];
  for (const k of Object.keys(opts)) if (!known.includes(k)) throw new RangeError(`attachCameraEditor: unknown option "${k}" (options: ${known.join(', ')})`);
  const height = opts.height ?? 4;
  if (!(height > 0 && height <= 100)) throw new RangeError(`attachCameraEditor: height must be metres above 0 (at most 100), got ${opts.height}`);
  const t = { ...defaultCameraEditorStrings, ...opts.strings };
  const kinds = { ...defaultCameraStrings.kinds, ...opts.kinds };
  const edits = opts.cameras instanceof CameraEdits ? opts.cameras : new CameraEdits(opts.cameras);
  const vp = editor.viewport;

  const svg = document.createElementNS(SVG, 'svg') as SVGSVGElement;
  svg.setAttribute('class', 'of3d-cam-ed');
  svg.setAttribute('style', 'position:absolute;inset:0;width:100%;height:100%;z-index:3;pointer-events:none;overflow:visible');
  const g = document.createElementNS(SVG, 'g');
  svg.append(g);
  const helpId = `of3d-cam-ed-help-${Math.random().toString(36).slice(2, 8)}`;
  const help = document.createElement('p');
  help.id = helpId;
  help.hidden = true;
  help.textContent = t.help;

  const bar = document.createElement('div');
  bar.setAttribute('style', 'position:absolute;top:6px;right:6px;z-index:4;display:flex;gap:4px;align-items:center;background:#fff;border:1px solid #c9d1da;border-radius:6px;padding:4px');
  const button = (text: string, fn: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.addEventListener('click', fn);
    bar.append(b);
    return b;
  };
  const kindSel = document.createElement('select');
  kindSel.setAttribute('aria-label', t.kind);
  for (const k of CAMERA_KINDS) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = kinds[k];
    kindSel.append(o);
  }
  bar.append(kindSel);
  let placing = false;
  const placeBtn = button(t.place, () => api.setPlacing(!placing));
  placeBtn.setAttribute('aria-pressed', 'false');
  const undoBtn = button(t.undo, () => edits.undo());
  const redoBtn = button(t.redo, () => edits.redo());
  button(t.export, () => {
    const json = api.exportFile();
    if (opts.onExport) opts.onExport(json);
    else if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      a.download = 'cameras.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
  });
  stage.append(svg, bar, help);

  const floorAt = (e: { clientX: number; clientY: number }) => {
    const r = stage.getBoundingClientRect();
    return vp.toWorld(e.clientX - r.left, e.clientY - r.top);
  };

  let drag: { id: string; what: 'move' | 'aim'; pointer: number } | null = null;
  const draw = () => {
    g.replaceChildren();
    undoBtn.disabled = !edits.canUndo;
    redoBtn.disabled = !edits.canRedo;
    for (const c of edits.cameras) {
      if (!c.position) continue; // attached cameras ride their equipment: edit them in the file
      const colour = hex(CAMERA_COLOURS[c.kind]);
      const { pan } = c.target ? aimAt(c.position, c.target) : { pan: c.pan ?? 0 };
      const lens = lensOf(c);
      const half = Math.atan(lens.width / 2 / lens.fx);
      const reach = Math.min(c.range ?? 30, 6);
      const [px, py] = vp.toScreen([c.position[0], c.position[2]]);
      const a = (pan * Math.PI) / 180;
      const end = (ang: number) => vp.toScreen([c.position![0] + reach * Math.cos(ang), c.position![2] + reach * Math.sin(ang)]);
      const [lx, ly] = end(a - half);
      const [rx, ry] = end(a + half);
      const [hx, hy] = end(a);
      const item = document.createElementNS(SVG, 'g');
      item.setAttribute('data-camera', c.id);
      item.setAttribute('tabindex', '0');
      item.setAttribute('role', 'button');
      item.setAttribute('aria-label', fill(t.item, { name: cameraName(c), kind: kinds[c.kind] }));
      item.setAttribute('aria-describedby', helpId);
      const wedge = document.createElementNS(SVG, 'path');
      wedge.setAttribute('d', `M${px},${py} L${lx},${ly} L${rx},${ry} Z`);
      wedge.setAttribute('fill', colour);
      wedge.setAttribute('fill-opacity', '0.15');
      wedge.setAttribute('stroke', colour);
      const dot = document.createElementNS(SVG, 'circle');
      dot.setAttribute('cx', String(px));
      dot.setAttribute('cy', String(py));
      dot.setAttribute('r', '7');
      dot.setAttribute('fill', colour);
      dot.setAttribute('data-part', 'move');
      dot.setAttribute('style', 'pointer-events:all;cursor:move');
      const handle = document.createElementNS(SVG, 'circle');
      handle.setAttribute('cx', String(hx));
      handle.setAttribute('cy', String(hy));
      handle.setAttribute('r', '5');
      handle.setAttribute('fill', '#fff');
      handle.setAttribute('stroke', colour);
      handle.setAttribute('data-part', 'aim');
      handle.setAttribute('style', 'pointer-events:all;cursor:crosshair');
      item.append(wedge, dot, handle);
      g.append(item);
    }
  };

  const onDown = (e: PointerEvent) => {
    const part = (e.target as Element).getAttribute?.('data-part');
    const id = (e.target as Element).closest?.('[data-camera]')?.getAttribute('data-camera');
    if (!part || !id) return;
    e.stopPropagation();
    e.preventDefault();
    drag = { id, what: part as 'move' | 'aim', pointer: e.pointerId };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    if (!drag) return;
    e.stopPropagation();
    const [x, z] = floorAt(e);
    const c = edits.cameras.find((q) => q.id === drag!.id)!;
    // One undo step per drag: the first move records it, the rest replace it.
    if (drag.what === 'move') {
      if ((drag as { started?: boolean }).started) edits.undo();
      edits.move(c.id, { x, z });
    } else {
      if ((drag as { started?: boolean }).started) edits.undo();
      const ty = c.target?.[1] ?? 0;
      if (Math.hypot(x - c.position![0], z - c.position![2]) > 0.05) edits.aim(c.id, [x, ty, z]);
      else return;
    }
    (drag as { started?: boolean }).started = true;
  };
  const onUp = (e: PointerEvent) => {
    if (!drag) return;
    e.stopPropagation();
    drag = null;
  };
  const onPlace = (e: PointerEvent) => {
    if (!placing || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const [x, z] = floorAt(e);
    const id = edits.place({ kind: api.kind, position: [x, height, z] });
    api.setPlacing(false);
    (g.querySelector(`[data-camera="${id}"]`) as SVGElement | null)?.focus?.();
  };
  const onKey = (e: KeyboardEvent) => {
    const id = (e.target as Element).getAttribute?.('data-camera');
    if (e.key === 'Escape' && placing) {
      api.setPlacing(false);
      e.stopPropagation();
      return;
    }
    if (!id) return;
    const c = edits.cameras.find((q) => q.id === id);
    if (!c?.position) return;
    const step = e.shiftKey ? 1 : 0.1;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key]) edits.move(id, { x: c.position[0] + moves[e.key]![0], z: c.position[2] + moves[e.key]![1] });
    else if (e.key === '[' || e.key === ']') {
      const { pan, tilt } = edits.aimOf(id);
      edits.point(id, pan + (e.key === '[' ? -5 : 5), tilt);
    } else if (e.key === 'Delete' || e.key === 'Backspace') edits.remove(id);
    else return;
    e.preventDefault();
    e.stopPropagation();
    (g.querySelector(`[data-camera="${id}"]`) as SVGElement | null)?.focus?.();
  };
  svg.addEventListener('pointerdown', onDown);
  svg.addEventListener('pointermove', onMove);
  svg.addEventListener('pointerup', onUp);
  stage.addEventListener('pointerdown', onPlace, true);
  stage.addEventListener('keydown', onKey, true);
  const offChange = edits.onChange((f) => {
    draw();
    opts.onChange?.(f);
  });

  // Follow the plan: redraw when the editor's viewport moves.
  let last = '';
  let raf: unknown = null;
  let disposed = false;
  const watch = () => {
    if (disposed) return;
    const k = `${vp.centre[0]},${vp.centre[1]},${vp.scale},${vp.width},${vp.height}`;
    if (k !== last) {
      last = k;
      draw();
    }
    raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(watch) : null;
  };

  const api: CameraEditor = {
    edits,
    get placing() {
      return placing;
    },
    kind: 'security',
    setPlacing(on: boolean) {
      placing = !!on;
      placeBtn.setAttribute('aria-pressed', String(placing));
      stage.style.cursor = placing ? 'crosshair' : '';
    },
    exportFile: (o: CameraExportOptions = {}) => edits.export({ includeSensitive: o.includeSensitive ?? opts.includeSensitive ?? false }),
    redraw: draw,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (raf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf as number);
      offChange();
      stage.removeEventListener('pointerdown', onPlace, true);
      stage.removeEventListener('keydown', onKey, true);
      svg.remove();
      bar.remove();
      help.remove();
      stage.style.cursor = '';
    },
  };
  kindSel.addEventListener('change', () => {
    api.kind = kindSel.value as CameraKind;
  });
  watch();
  draw();
  return api;
}
