// Editing a cameras file: place, move, aim, change and remove cameras, with
// undo and redo. No DOM and no three.js (the page part is editor.ts).
import { aimAt } from './model.js';
import { type CameraExportOptions, exportCameras } from './share.js';
import type { CameraKind, CameraPoint, CameraSpec, CamerasFile } from './spec.js';
import { validateCameras } from './validate.js';
import type { ScenarioIssue } from '../scenario/error.js';

const tidy = (v: number): number => {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
};
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** A finite number, or a clear error naming the method and the field. */
function num(where: string, k: string, v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError(`CameraEdits.${where}: ${k} must be a finite number, got ${JSON.stringify(v) ?? String(v)}`);
  return v;
}

/** A point [x, y, z] of finite numbers, or a clear error. */
function pointOf(where: string, k: string, p: unknown): CameraPoint {
  if (!Array.isArray(p) || p.length !== 3) throw new TypeError(`CameraEdits.${where}: ${k} must be [x, y, z] in metres, got ${JSON.stringify(p) ?? String(p)}`);
  p.forEach((v, i) => num(where, `${k}[${i}]`, v));
  return p as CameraPoint;
}

/** A cameras file being edited, with undo and redo. */
export class CameraEdits {
  private doc: CamerasFile;
  private readonly undoStack: CamerasFile[] = [];
  private readonly redoStack: CamerasFile[] = [];
  private readonly listeners = new Set<(file: CamerasFile) => void>();

  /** Start from a cameras file (copied) or an empty one. */
  constructor(file?: CamerasFile) {
    if (file !== undefined && (!file || typeof file !== 'object' || !Array.isArray(file.list))) throw new TypeError('CameraEdits: file must be a cameras file { cameras: 1, list: [...] }');
    this.doc = file ? copy(file) : { cameras: 1, list: [] };
  }

  /** The file as it is now (a copy). */
  get file(): CamerasFile {
    return copy(this.doc);
  }

  /** The cameras as they are now (a copy). */
  get cameras(): CameraSpec[] {
    return copy(this.doc.list);
  }

  /** Called after every change, undo and redo. Returns a function that stops it. */
  onChange(fn: (file: CamerasFile) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private change(fn: (doc: CamerasFile) => void): void {
    const before = copy(this.doc);
    fn(this.doc);
    this.undoStack.push(before);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack.length = 0;
    this.emit();
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn(this.file);
  }

  private find(id: string): CameraSpec {
    const c = this.doc.list.find((x) => x.id === id);
    if (!c) throw new RangeError(`CameraEdits: no camera "${id}"`);
    return c;
  }

  /** A new id like "cam3" that no camera has. */
  freeId(prefix = 'cam'): string {
    for (let n = this.doc.list.length + 1; ; n++) if (!this.doc.list.some((c) => c.id === `${prefix}${n}`)) return `${prefix}${n}`;
  }

  /**
   * Place a new fixed camera at `position` (default 4 m up over the floor
   * point), looking at `target` (default 6 m ahead along +x and down to the
   * floor). Returns its id.
   */
  place(at: { kind: CameraKind; position: CameraPoint; target?: CameraPoint; id?: string; name?: string }): string {
    if (!at || typeof at !== 'object') throw new TypeError('CameraEdits.place: give { kind, position, target?, id?, name? }');
    pointOf('place', 'position', at.position);
    if (at.target !== undefined) pointOf('place', 'target', at.target);
    const id = at.id ?? this.freeId();
    if (this.doc.list.some((c) => c.id === id)) throw new RangeError(`CameraEdits.place: id "${id}" is taken`);
    const position = at.position.map(tidy) as CameraPoint;
    const target = (at.target ?? [position[0] + 6, 0, position[2]]).map(tidy) as CameraPoint;
    this.change((d) => d.list.push({ id, ...(at.name ? { name: at.name } : {}), kind: at.kind, position, target }));
    return id;
  }

  /** Move a camera; one that looks at a target keeps looking at it. Height stays unless `position` has one. */
  move(id: string, to: { x: number; z: number; y?: number }): void {
    if (!to || typeof to !== 'object') throw new TypeError('CameraEdits.move: give { x, z, y? } in metres');
    num('move', 'x', to.x);
    num('move', 'z', to.z);
    if (to.y !== undefined) num('move', 'y', to.y);
    const c = this.find(id);
    if (c.mount?.type === 'attached') throw new Error(`CameraEdits.move: camera "${id}" is attached to "${c.mount.to}": change mount.offset instead`);
    this.change(() => {
      c.position = [tidy(to.x), tidy(to.y ?? c.position![1]), tidy(to.z)];
    });
  }

  /** Aim a camera at a point (it then looks at that target). */
  aim(id: string, target: CameraPoint): void {
    pointOf('aim', 'target', target);
    const c = this.find(id);
    if (c.mount?.type === 'attached') throw new Error(`CameraEdits.aim: camera "${id}" turns with its equipment: set pan and tilt with set()`);
    const pos = c.position!;
    if (Math.hypot(target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]) < 1e-6) throw new RangeError('CameraEdits.aim: the target is the camera\'s own position');
    this.change(() => {
      delete c.pan;
      delete c.tilt;
      c.target = target.map(tidy) as CameraPoint;
    });
  }

  /** Point a camera by pan and tilt (degrees) instead of a target. */
  point(id: string, pan: number, tilt: number): void {
    num('point', 'pan', pan);
    num('point', 'tilt', tilt);
    const c = this.find(id);
    this.change(() => {
      delete c.target;
      c.pan = tidy(pan);
      c.tilt = tidy(tilt);
    });
  }

  /** Change fields of a camera (`undefined` removes one). The id stays. */
  set(id: string, patch: Partial<Omit<CameraSpec, 'id'>>): void {
    const c = this.find(id);
    if ('id' in patch) throw new RangeError('CameraEdits.set: the id cannot be changed; remove the camera and place another');
    this.change(() => {
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete (c as unknown as Record<string, unknown>)[k];
        else (c as unknown as Record<string, unknown>)[k] = copy(v);
      }
    });
  }

  remove(id: string): void {
    this.find(id);
    this.change((d) => {
      d.list = d.list.filter((c) => c.id !== id);
    });
  }

  /** Where a camera looks, as pan and tilt (from its target if it has one). */
  aimOf(id: string): { pan: number; tilt: number } {
    const c = this.find(id);
    return c.target && c.position ? aimAt(c.position, c.target) : { pan: c.pan ?? 0, tilt: c.tilt ?? 0 };
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(this.doc);
    this.doc = prev;
    this.emit();
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(this.doc);
    this.doc = next;
    this.emit();
    return true;
  }

  /** Problems with the file as it is now (see `validateCameras`). */
  problems(scenario: unknown = null): ScenarioIssue[] {
    return validateCameras(this.doc, scenario);
  }

  /** The file as JSON text to save: sensitive cameras are left out unless `includeSensitive`. */
  export(opts: CameraExportOptions = {}): string {
    return exportCameras(this.doc, opts);
  }
}
