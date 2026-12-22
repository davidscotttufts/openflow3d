// Camera View grid: every camera's picture at once, small and at a capped
// frame rate. Each tile is drawn into one shared render target and copied to
// its own 2D canvas; a frame draws tiles only until its time budget is spent,
// and the rest wait for the next frame, so a dozen cameras keep the page
// smooth. Click (or press) a tile to fly into that camera.
import { WebGLRenderTarget } from 'three';
import { inPolygon } from './coverage.js';
import { cameraName } from './model.js';
import { CAMERA_KINDS, type CameraKind, type CameraSpec } from './spec.js';
import { type CameraLayer, type GlideClock, addCameraCss, cameraObject } from './three.js';
import { fill } from './strings.js';

export interface CameraGridOptions {
  /** Show only these kinds. Default: all. */
  kinds?: readonly CameraKind[];
  /** Show only cameras in this zone (its id: a camera's `zone`, or a fixed camera standing in the zone's polygon). Default: all. */
  zone?: string | null;
  /** Most pictures a second for each tile. Default 4. */
  fps?: number;
  /** Tile picture size in pixels. Default 256 × 144. */
  tileWidth?: number;
  tileHeight?: number;
  /** Milliseconds of drawing allowed in one frame; tiles left over wait for the next. Default 8. */
  budgetMs?: number;
  /** The clock (tests drive it). Default requestAnimationFrame and performance.now. */
  clock?: GlideClock;
}

const DEFAULT_CLOCK: GlideClock = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  frame: (cb) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : setTimeout(cb, 16)),
};

/** A grid of every camera's picture over the view. Open it with `openCameraGrid`. */
export class CameraGrid {
  /** The grid's element (over the view). */
  readonly element: HTMLElement;
  /** Counters: rounds (every shown tile drawn once), tiles drawn, and the longest and last frame's drawing time, ms. */
  readonly stats = { rounds: 0, tiles: 0, lastFrameMs: 0, maxFrameMs: 0 };
  private readonly list: HTMLUListElement;
  private readonly tiles = new Map<string, { li: HTMLLIElement; canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null }>();
  private readonly target: WebGLRenderTarget;
  private readonly pixels: Uint8Array;
  private readonly clock: GlideClock;
  private readonly fps: number;
  private readonly budget: number;
  private readonly w: number;
  private readonly h: number;
  private kinds: readonly CameraKind[] | null;
  private zone: string | null;
  private queue: string[] = [];
  private roundStart = -Infinity;
  private closed = false;
  private readonly kindSelect: HTMLSelectElement;
  private readonly zoneSelect: HTMLSelectElement | null;
  private readonly onKey: (e: KeyboardEvent) => void;

  constructor(
    readonly layer: CameraLayer,
    opts: CameraGridOptions = {},
  ) {
    const known = ['kinds', 'zone', 'fps', 'tileWidth', 'tileHeight', 'budgetMs', 'clock'];
    for (const k of Object.keys(opts)) if (!known.includes(k)) throw new RangeError(`openCameraGrid: unknown option "${k}" (options: ${known.join(', ')})`);
    this.fps = opts.fps ?? 4;
    if (!(this.fps > 0 && this.fps <= 60)) throw new RangeError(`openCameraGrid: fps must be above 0 and at most 60, got ${opts.fps}`);
    this.budget = opts.budgetMs ?? 8;
    if (!(this.budget > 0 && this.budget <= 1000)) throw new RangeError(`openCameraGrid: budgetMs must be above 0 and at most 1000, got ${opts.budgetMs}`);
    this.w = opts.tileWidth ?? 256;
    this.h = opts.tileHeight ?? 144;
    for (const [k, v] of [['tileWidth', this.w], ['tileHeight', this.h]] as const) if (!(Number.isInteger(v) && v >= 16 && v <= 2048)) throw new RangeError(`openCameraGrid: ${k} must be whole pixels from 16 to 2048, got ${v}`);
    if (opts.kinds !== undefined && !(Array.isArray(opts.kinds) && opts.kinds.every((k) => CAMERA_KINDS.includes(k)))) throw new RangeError(`openCameraGrid: kinds must be a list of ${CAMERA_KINDS.join(', ')}`);
    if (opts.zone != null && !layer.file.zones?.some((z) => z.id === opts.zone)) throw new RangeError(`openCameraGrid: unknown zone "${opts.zone}"`);
    const renderer = layer.view.renderer;
    if (typeof renderer.readRenderTargetPixels !== 'function') throw new Error("openCameraGrid: the grid needs a WebGL view (three's WebGPU renderer can't read pictures back at once). Use new FlowView, or createFlowView with backend 'webgl'");
    this.kinds = opts.kinds ?? null;
    this.zone = opts.zone ?? null;
    this.clock = opts.clock ?? DEFAULT_CLOCK;
    this.target = new WebGLRenderTarget(this.w, this.h);
    this.pixels = new Uint8Array(this.w * this.h * 4);

    addCameraCss();
    const s = layer.strings;
    const root = document.createElement('section');
    root.className = 'of3d-cam-grid';
    root.setAttribute('aria-label', s.gridLabel);
    const header = document.createElement('header');
    const title = document.createElement('h2');
    title.textContent = s.gridLabel;
    const select = (label: string, options: [string, string][], value: string, onChange: (v: string) => void) => {
      const l = document.createElement('label');
      l.textContent = `${label} `;
      const sel = document.createElement('select');
      for (const [v, text] of options) {
        const o = document.createElement('option');
        o.value = v;
        o.textContent = text;
        sel.append(o);
      }
      sel.value = value;
      sel.addEventListener('change', () => onChange(sel.value));
      l.append(sel);
      header.append(l);
      return sel;
    };
    header.append(title);
    this.kindSelect = select(s.gridKind, [['', s.gridAll], ...CAMERA_KINDS.map((k): [string, string] => [k, s.kinds[k]])], this.kinds?.length === 1 ? this.kinds[0]! : '', (v) => this.setFilter({ kinds: v ? [v as CameraKind] : null }));
    const zones = layer.file.zones ?? [];
    this.zoneSelect = zones.length ? select(s.gridZone, [['', s.gridAll], ...zones.map((z): [string, string] => [z.id, z.name ?? z.id])], this.zone ?? '', (v) => this.setFilter({ zone: v || null })) : null;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = s.gridClose;
    close.addEventListener('click', () => this.close());
    header.append(close);
    this.list = document.createElement('ul');
    root.append(header, this.list);
    this.element = root;
    layer.view.renderer.domElement.parentElement!.append(root);
    this.onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.close();
      }
    };
    root.addEventListener('keydown', this.onKey);
    this.build();
    close.focus?.();
    this.loop();
  }

  /** The cameras shown now (after the filters), in file order. */
  get shown(): string[] {
    return [...this.tiles.keys()];
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  /** Show only some kinds (null: all) and only one zone (null: all). */
  setFilter(f: { kinds?: readonly CameraKind[] | null; zone?: string | null }): void {
    if (f.kinds !== undefined) {
      if (f.kinds !== null && !(Array.isArray(f.kinds) && f.kinds.every((k) => CAMERA_KINDS.includes(k)))) throw new RangeError(`CameraGrid.setFilter: kinds must be a list of ${CAMERA_KINDS.join(', ')}, or null`);
      this.kinds = f.kinds;
      this.kindSelect.value = f.kinds?.length === 1 ? f.kinds[0]! : '';
    }
    if (f.zone !== undefined) {
      if (f.zone !== null && !this.layer.file.zones?.some((z) => z.id === f.zone)) throw new RangeError(`CameraGrid.setFilter: unknown zone "${f.zone}"`);
      this.zone = f.zone;
      if (this.zoneSelect) this.zoneSelect.value = f.zone ?? '';
    }
    this.build();
  }

  private matches(c: CameraSpec): boolean {
    if (this.kinds && !this.kinds.includes(c.kind)) return false;
    if (this.zone === null) return true;
    if (c.zone !== undefined) return c.zone === this.zone;
    const z = this.layer.file.zones?.find((q) => q.id === this.zone);
    return !!z && !!c.position && inPolygon(c.position[0], c.position[2], z.polygon);
  }

  private build(): void {
    this.tiles.clear();
    this.list.replaceChildren();
    const s = this.layer.strings;
    for (const c of this.layer.cameras) {
      if (!this.matches(c)) continue;
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.camera = c.id;
      b.setAttribute('aria-label', fill(s.gridTile, { name: cameraName(c), kind: s.kinds[c.kind] }));
      const canvas = document.createElement('canvas');
      canvas.width = this.w;
      canvas.height = this.h;
      let ctx: CanvasRenderingContext2D | null = null;
      try {
        ctx = canvas.getContext('2d');
      } catch {
        // No 2D canvas here (a test's DOM): the tile is still drawn and counted.
      }
      const caption = document.createElement('span');
      caption.textContent = `${cameraName(c)} · ${s.kinds[c.kind]}`;
      b.append(canvas, caption);
      b.addEventListener('click', () => {
        this.close();
        void this.layer.enter(c.id);
      });
      li.append(b);
      this.list.append(li);
      this.tiles.set(c.id, { li, canvas, ctx });
    }
    if (!this.tiles.size) {
      const li = document.createElement('li');
      li.textContent = s.gridEmpty;
      this.list.append(li);
    }
    this.queue = [];
    this.roundStart = -Infinity;
  }

  /** Draw one camera's tile now. */
  renderTile(id: string): void {
    const tile = this.tiles.get(id);
    if (!tile) throw new RangeError(`CameraGrid.renderTile: camera "${id}" is not shown`);
    const layer = this.layer;
    const view = layer.view;
    const spec = layer.cameras.find((c) => c.id === id)!;
    const cam = cameraObject(spec, layer.poseOf(id), layer.lensOf(id), this.w / this.h);
    const r = view.renderer;
    const before = r.getRenderTarget();
    const shown = layer.group.visible;
    layer.group.visible = false; // no camera bodies in the pictures
    try {
      r.setRenderTarget(this.target);
      r.render(view.scene, cam);
      r.readRenderTargetPixels(this.target, 0, 0, this.w, this.h, this.pixels);
    } finally {
      r.setRenderTarget(before);
      layer.group.visible = shown;
    }
    if (tile.ctx && typeof ImageData === 'function') {
      // WebGL rows go bottom up.
      const img = new ImageData(this.w, this.h);
      const row = this.w * 4;
      for (let y = 0; y < this.h; y++) img.data.set(this.pixels.subarray((this.h - 1 - y) * row, (this.h - y) * row), y * row);
      tile.ctx.putImageData(img, 0, 0);
    }
    this.stats.tiles++;
  }

  /**
   * One frame's drawing: when a round is due (fps), tiles are drawn in turn
   * until the frame's budget is spent; the rest wait for the next frame.
   * Returns how many tiles it drew. The grid's own loop calls it.
   */
  step(): number {
    if (this.closed) return 0;
    const t0 = this.clock.now();
    if (!this.queue.length) {
      if (t0 - this.roundStart < 1000 / this.fps || !this.tiles.size) return 0;
      this.roundStart = t0;
      this.queue = [...this.tiles.keys()];
    }
    let n = 0;
    while (this.queue.length) {
      this.renderTile(this.queue.shift()!);
      n++;
      if (!this.queue.length) this.stats.rounds++;
      if (this.clock.now() - t0 >= this.budget) break;
    }
    const ms = this.clock.now() - t0;
    this.stats.lastFrameMs = ms;
    this.stats.maxFrameMs = Math.max(this.stats.maxFrameMs, ms);
    return n;
  }

  private loop(): void {
    if (this.closed) return;
    try {
      this.step();
    } catch (e) {
      this.close();
      throw e;
    }
    this.clock.frame(() => this.loop());
  }

  /** Close the grid and free its render target. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.element.removeEventListener('keydown', this.onKey);
    this.element.remove();
    this.target.dispose();
  }
}

/** Open the Camera View grid over the layer's view: every camera small, at a capped rate; click a tile to fly in. */
export function openCameraGrid(layer: CameraLayer, opts: CameraGridOptions = {}): CameraGrid {
  if (!layer || typeof layer.enter !== 'function') throw new TypeError('openCameraGrid: layer must be a CameraLayer from attachCameras');
  return new CameraGrid(layer, opts);
}

