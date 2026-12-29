/**
 * Layers of a 3D view: named groups of objects shown or hidden together
 * (equipment, loads, heat map, floor, tracks, areas, sensors, a building model…),
 * with a bar of buttons to switch them, a see-through mode for a building, and
 * a measuring tool.
 */
import { Color, type Camera, type Material, type Mesh, MeshBasicMaterial, type Object3D, Plane, Raycaster, Vector2, Vector3 } from 'three';

export interface LayerEntry {
  id: string;
  label: string;
  objects: Object3D[];
}

/** Named groups of objects shown or hidden together. Shown state is the objects' own `visible`. */
export class LayerSet {
  private readonly entries = new Map<string, LayerEntry>();
  private readonly listeners: ((id: string, shown: boolean) => void)[] = [];
  private readonly listListeners: (() => void)[] = [];

  /** Add a layer (or more objects to one already there). */
  add(id: string, label: string, ...objects: Object3D[]): this {
    if (typeof id !== 'string' || !id) throw new TypeError('LayerSet.add: id must be a non-empty string');
    const e = this.entries.get(id);
    if (e) e.objects.push(...objects);
    else {
      this.entries.set(id, { id, label, objects: [...objects] });
      for (const fn of this.listListeners) fn();
    }
    return this;
  }

  remove(id: string): void {
    if (this.entries.delete(id)) for (const fn of this.listListeners) fn();
  }

  /** Call `fn` when a layer is added or removed (a layer bar uses it to stay in step). Returns a function that stops it. */
  onListChange(fn: () => void): () => void {
    this.listListeners.push(fn);
    return () => {
      const i = this.listListeners.indexOf(fn);
      if (i >= 0) this.listListeners.splice(i, 1);
    };
  }

  /** The layers, in the order added. */
  list(): { id: string; label: string; shown: boolean }[] {
    return [...this.entries.values()].map((e) => ({ id: e.id, label: e.label, shown: this.shown(e.id) }));
  }

  /** Whether a layer is shown (any of its objects visible). */
  shown(id: string): boolean {
    const e = this.entries.get(id);
    if (!e) throw new Error(`LayerSet: no layer "${id}"`);
    return e.objects.some((o) => o.visible);
  }

  show(id: string, on = true): void {
    const e = this.entries.get(id);
    if (!e) throw new Error(`LayerSet: no layer "${id}"`);
    for (const o of e.objects) o.visible = on;
    for (const fn of this.listeners) fn(id, on);
  }

  toggle(id: string): boolean {
    const on = !this.shown(id);
    this.show(id, on);
    return on;
  }

  /** Which layers are shown, to save and restore. */
  state(): Record<string, boolean> {
    return Object.fromEntries(this.list().map((l) => [l.id, l.shown]));
  }

  restore(state: Readonly<Record<string, boolean>>): void {
    for (const [id, on] of Object.entries(state)) if (this.entries.has(id)) this.show(id, on);
  }

  onChange(fn: (id: string, shown: boolean) => void): () => void {
    this.listeners.push(fn);
    return () => {
      const i = this.listeners.indexOf(fn);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }
}

/** A FlowView's own layers, found by name in its scene: equipment, loads, heat map, floor and grid. */
export function flowViewLayers(view: { scene: Object3D }): LayerSet {
  const set = new LayerSet();
  const named = (n: string) => view.scene.children.filter((o) => o.name === n);
  const add = (id: string, label: string, ...names: string[]) => {
    const objs = names.flatMap(named);
    if (objs.length) set.add(id, label, ...objs);
  };
  add('equipment', 'Equipment', 'equipment');
  add('loads', 'Loads', 'loads');
  add('heat', 'Heat map', 'heat');
  add('floor', 'Floor', 'floor', 'grid');
  return set;
}

/** A row of toggle buttons for a layer set, in a container element. Returns a function that removes it. */
export function layerBar(container: HTMLElement, set: LayerSet, opts: { label?: string } = {}): () => void {
  const doc = container.ownerDocument;
  const bar = doc.createElement('div');
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', opts.label ?? 'Layers');
  bar.className = 'of3d-layer-bar';
  bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;font:12px system-ui,sans-serif';
  const buttons = new Map<string, HTMLButtonElement>();
  const paint = (id: string, on: boolean) => {
    const b = buttons.get(id);
    if (!b) return;
    b.setAttribute('aria-pressed', String(on));
    b.style.opacity = on ? '1' : '0.55';
  };
  // The buttons follow the set: a layer added later gets one, a removed one loses it.
  const sync = () => {
    const ids = new Set(set.list().map((l) => l.id));
    for (const [id, b] of buttons)
      if (!ids.has(id)) {
        b.remove();
        buttons.delete(id);
      }
    for (const l of set.list()) {
      if (buttons.has(l.id)) continue;
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = l.label;
      b.dataset.layer = l.id;
      b.style.cssText = 'padding:3px 8px;border-radius:4px;border:1px solid #9aa3b2;background:#fff;cursor:pointer';
      b.addEventListener('click', () => set.toggle(l.id));
      buttons.set(l.id, b);
      bar.append(b);
      paint(l.id, l.shown);
    }
  };
  sync();
  const offList = set.onListChange(sync);
  const off = set.onChange(paint);
  container.append(bar);
  return () => {
    off();
    offList();
    bar.remove();
  };
}

/** How a building model is drawn: its own colours, one plain solid colour (massing), or see-through. */
export type BuildingMode = 'color' | 'solid' | 'transparent';

const originals = new WeakMap<Mesh, Material | Material[]>();

// The solid and see-through materials, one per colour and opacity, shared by every call (not made anew each time).
const modeMaterials = new Map<string, MeshBasicMaterial>();
const MODE_MATERIALS_MAX = 64;
const modeMaterial = (key: string, make: () => MeshBasicMaterial) => {
  let m = modeMaterials.get(key);
  if (m) return m;
  m = make();
  // Bounded, so a slider over many opacities doesn't keep a material for each: past the limit they aren't shared.
  if (modeMaterials.size < MODE_MATERIALS_MAX) modeMaterials.set(key, m);
  return m;
};

/** Draw the meshes under these objects in a mode; 'color' puts their own materials back. */
export function setBuildingMode(objects: readonly Object3D[], mode: BuildingMode, opts: { solidColor?: string; opacity?: number } = {}): void {
  if (!['color', 'solid', 'transparent'].includes(mode)) throw new RangeError(`setBuildingMode: mode must be color, solid or transparent, not ${String(mode)}`);
  const solid = modeMaterial(`solid|${opts.solidColor ?? '#d9dde3'}`, () => new MeshBasicMaterial({ color: new Color(opts.solidColor ?? '#d9dde3') }));
  const glass = modeMaterial(`glass|${opts.solidColor ?? '#c4ccd8'}|${opts.opacity ?? 0.18}`, () => new MeshBasicMaterial({ color: new Color(opts.solidColor ?? '#c4ccd8'), transparent: true, opacity: opts.opacity ?? 0.18, depthWrite: false }));
  for (const root of objects)
    root.traverse((o) => {
      const m = o as Mesh;
      if (!(m as { isMesh?: boolean }).isMesh) return;
      if (!originals.has(m)) originals.set(m, m.material);
      m.material = mode === 'color' ? originals.get(m)! : mode === 'solid' ? solid : glass;
      if (mode === 'color') originals.delete(m);
    });
}

/** The point on the floor (y = `height`) under a screen position, in normalized device coordinates (−1…1), or null if the ray misses it. */
export function floorPoint(camera: Camera, ndcX: number, ndcY: number, height = 0): Vector3 | null {
  const r = new Raycaster();
  r.setFromCamera(new Vector2(ndcX, ndcY), camera);
  const hit = new Vector3();
  return r.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), -height), hit) ? hit : null;
}

/** Straight-line and floor (x–z) distances between two points, metres. */
export function measure(a: { x: number; y?: number; z: number }, b: { x: number; y?: number; z: number }): { distance: number; floor: number; dx: number; dz: number } {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const dy = (b.y ?? 0) - (a.y ?? 0);
  return { distance: Math.hypot(dx, dy, dz), floor: Math.hypot(dx, dz), dx, dz };
}

/**
 * Where a floor tool finds the point under a click: `camera` is the camera, or
 * a function giving the one shown now (`() => view.camera`, so a change of
 * view is followed); `floorAt`, given, is asked instead, for a host whose
 * clicks land on something other than the 3D canvas (a plan drawn over it).
 */
export interface FloorToolOptions {
  /** The floor point under a click, or null for none; replaces the camera's ray. */
  floorAt?: (e: MouseEvent) => { x: number; y?: number; z: number } | null;
}

/** @internal The floor point under a click: the host's `floorAt`, else the ray of the camera (a camera, or a function giving the one shown now). */
export function floorPointer(canvas: HTMLElement, camera: Camera | (() => Camera), floorAt?: FloorToolOptions['floorAt']): (e: MouseEvent) => Vector3 | null {
  if (floorAt !== undefined && typeof floorAt !== 'function') throw new TypeError('floorAt must be a function (click) => { x, z } | null');
  return (e) => {
    if (floorAt) {
      const p = floorAt(e);
      return p ? new Vector3(p.x, p.y ?? 0, p.z) : null;
    }
    const r = canvas.getBoundingClientRect();
    return floorPoint(typeof camera === 'function' ? camera() : camera, ((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  };
}

/**
 * Click two points on the floor to measure between them. `onMeasure` gets the
 * result (and `null` when cleared by a third click or Escape). Returns a
 * function that stops it. `camera` may be a function giving the camera shown
 * now, and `opts.floorAt` may find the points instead (`FloorToolOptions`).
 */
export function measureTool(canvas: HTMLElement, camera: Camera, onMeasure: (m: { a: Vector3; b: Vector3; distance: number; floor: number } | null, first?: Vector3) => void): () => void;
export function measureTool(canvas: HTMLElement, camera: Camera | (() => Camera), onMeasure: (m: { a: Vector3; b: Vector3; distance: number; floor: number } | null, first?: Vector3) => void, opts?: FloorToolOptions): () => void;
export function measureTool(canvas: HTMLElement, camera: Camera | (() => Camera), onMeasure: (m: { a: Vector3; b: Vector3; distance: number; floor: number } | null, first?: Vector3) => void, opts: FloorToolOptions = {}): () => void {
  let a: Vector3 | null = null;
  let done = false;
  const at = floorPointer(canvas, camera, opts.floorAt);
  const click = (e: MouseEvent) => {
    const p = at(e);
    if (!p) return;
    if (done || !a) {
      if (done) onMeasure(null);
      a = p;
      done = false;
      onMeasure(null, a);
      return;
    }
    const m = measure(a, p);
    done = true;
    onMeasure({ a, b: p, distance: m.distance, floor: m.floor });
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      a = null;
      done = false;
      onMeasure(null);
    }
  };
  canvas.addEventListener('click', click);
  canvas.ownerDocument.addEventListener('keydown', key);
  return () => {
    canvas.removeEventListener('click', click);
    canvas.ownerDocument.removeEventListener('keydown', key);
  };
}
