/**
 * Editing an areas file: add, rename and remove areas, and move, insert and
 * remove corners, each checked and undoable. Model only (no page needed); the
 * drawing tool in openflow3d/areas/three calls it.
 */
import { type Area, type AreasFile, validateAreas } from './areas.js';

export class AreasEditor {
  private file: AreasFile;
  private readonly undoStack: AreasFile[] = [];
  private readonly redoStack: AreasFile[] = [];
  private readonly listeners: ((f: AreasFile) => void)[] = [];

  constructor(file: AreasFile = { areas: 1, list: [] }) {
    const issues = validateAreas(file);
    if (issues.length) throw new Error(`AreasEditor: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    this.file = structuredClone(file);
  }

  /** The file as it is now (a copy). */
  get value(): AreasFile {
    return structuredClone(this.file);
  }

  private apply(change: (f: AreasFile) => void): void {
    const next = structuredClone(this.file);
    change(next);
    const issues = validateAreas(next);
    if (issues.length) throw new Error(issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    this.undoStack.push(this.file);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack.length = 0;
    this.file = next;
    for (const fn of this.listeners) fn(this.value);
  }

  private find(f: AreasFile, id: string): Area {
    const a = f.list.find((x) => x.id === id);
    if (!a) throw new Error(`no area "${id}"`);
    return a;
  }

  /** A new area with at least three corners. */
  addArea(area: Area): void {
    this.apply((f) => void f.list.push(structuredClone(area)));
  }

  removeArea(id: string): void {
    this.apply((f) => {
      this.find(f, id);
      f.list = f.list.filter((a) => a.id !== id);
    });
  }

  /** Change an area's name, colour or figures (not its id or corners). */
  updateArea(id: string, patch: Partial<Omit<Area, 'id' | 'polygon'>>): void {
    this.apply((f) => Object.assign(this.find(f, id), structuredClone(patch)));
  }

  moveCorner(id: string, index: number, x: number, z: number): void {
    this.apply((f) => {
      const p = this.find(f, id).polygon;
      if (!(index >= 0 && index < p.length)) throw new Error(`area "${id}" has no corner ${index}`);
      p[index] = [x, z];
    });
  }

  /** A new corner after corner `index` (on the edge to the next one, by default at its middle). */
  insertCorner(id: string, index: number, at?: [number, number]): void {
    this.apply((f) => {
      const p = this.find(f, id).polygon;
      if (!(index >= 0 && index < p.length)) throw new Error(`area "${id}" has no corner ${index}`);
      const a = p[index]!;
      const b = p[(index + 1) % p.length]!;
      p.splice(index + 1, 0, at ?? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    });
  }

  removeCorner(id: string, index: number): void {
    this.apply((f) => {
      const p = this.find(f, id).polygon;
      if (p.length <= 3) throw new Error(`area "${id}" needs at least 3 corners`);
      if (!(index >= 0 && index < p.length)) throw new Error(`area "${id}" has no corner ${index}`);
      p.splice(index, 1);
    });
  }

  /** Move a whole area. */
  moveArea(id: string, dx: number, dz: number): void {
    this.apply((f) => {
      const a = this.find(f, id);
      a.polygon = a.polygon.map(([x, z]) => [x + dx, z + dz]);
    });
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): boolean {
    const f = this.undoStack.pop();
    if (!f) return false;
    this.redoStack.push(this.file);
    this.file = f;
    for (const fn of this.listeners) fn(this.value);
    return true;
  }

  redo(): boolean {
    const f = this.redoStack.pop();
    if (!f) return false;
    this.undoStack.push(this.file);
    this.file = f;
    for (const fn of this.listeners) fn(this.value);
    return true;
  }

  onChange(fn: (f: AreasFile) => void): () => void {
    this.listeners.push(fn);
    return () => {
      const i = this.listeners.indexOf(fn);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }
}
