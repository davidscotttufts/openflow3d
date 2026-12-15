// The director: puts a camera path, a sky, a cutaway, fading walls and actors
// on a FlowView, all read from the view's simulation time. It draws through
// `FlowView.renderWith`, so live playback, seeking, `renderAt(t)` and the
// `window.render(t)` capture contract all show the same frame for the same t.
import type { PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import { type RenderHookOptions, installRenderHook } from '../three/render-hook.js';
import type { FlowView } from '../three/view.js';
import { type CameraPose, CameraPath, type Shot, type TargetPose, type TargetResolver } from './camera.js';
import type { Dollhouse, WallFader } from './cutaway.js';
import type { EnvironmentSpec, SkyState } from './environment.js';
import { type QualityName, applyQuality } from './quality.js';
import { CinemaSky, type SkyOptions } from './sky.js';
import { simTarget } from './targets.js';

/** Something drawn each frame from the time (a truck, a person, a light): called with t before the camera is set. */
export type CinemaActor = (t: number, cinema: Cinema) => void;

export interface CinemaOptions {
  /** The camera path, or its shots. Without one, the viewer keeps the camera. */
  camera?: CameraPath | readonly Shot[] | null;
  /** Sky, sun and weather. Without it, the view's lighting stays as it is. */
  sky?: EnvironmentSpec | null;
  skyOptions?: SkyOptions;
  /** A quality preset to apply (pixel ratio, shadows). */
  quality?: QualityName | null;
  dollhouse?: Dollhouse | null;
  fader?: WallFader | null;
  actors?: readonly CinemaActor[];
  /** Finds named camera targets first; then `load:<id>`, `vehicle:<fleet>/<i>`, `node:<id>` and `selected` are looked up in the view. */
  resolve?: TargetResolver;
  /** Show the current shot's title and caption over the view (also read out by screen readers). Default true. */
  captions?: boolean;
  /**
   * Reduced motion: stills with cuts instead of camera moves, and no moving
   * rain. Default: the view's own setting, or `?still` in the page's address.
   */
  reducedMotion?: boolean;
  /** Draw the frame with this instead of `renderer.render(scene, camera)`, e.g. through an EffectComposer. */
  render?: (renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera) => void;
}

/**
 * A cinematic layer on a FlowView. Make it with `attachCinema`. The camera
 * belongs to the path while `directing`; dragging or scrolling on the view
 * hands it to the viewer (`directing` becomes false, and 'yield' listeners
 * are called).
 */
export class Cinema {
  readonly path: CameraPath | null;
  readonly sky: CinemaSky | null;
  readonly reducedMotion: boolean;
  private readonly actors: CinemaActor[] = [];
  private readonly yieldFns: (() => void)[] = [];
  private exact: number | null = null;
  private appliedAt = NaN;
  private active: boolean;
  private lastPose: CameraPose | null = null;
  private lastSky: SkyState | null = null;
  private readonly caption: HTMLElement | null;
  private captionKey = '';
  private readonly fov0: number;
  private readonly off: (() => void)[] = [];
  private dead = false;

  constructor(
    readonly view: FlowView,
    private readonly opts: CinemaOptions = {},
  ) {
    const cam = opts.camera;
    this.path = cam instanceof CameraPath ? cam : cam?.length ? new CameraPath(cam) : null;
    this.path?.setResolver((name, t) => this.resolveTarget(name, t));
    this.active = !!this.path;
    this.fov0 = view.perspective.fov;
    const still = typeof location !== 'undefined' && new URLSearchParams(location.search).has('still');
    this.reducedMotion = opts.reducedMotion ?? (view.reducedMotion || still);
    this.sky = opts.sky ? new CinemaSky(opts.sky, view.scene, opts.skyOptions) : null;
    if (opts.quality) this.setQuality(opts.quality);
    for (const a of opts.actors ?? []) this.actors.push(a);
    // Captions: over the canvas, announced politely once per shot.
    const host = view.renderer.domElement.parentElement;
    if ((opts.captions ?? true) && this.path && host && typeof document !== 'undefined') {
      this.caption = document.createElement('div');
      this.caption.className = 'of3d-caption';
      this.caption.setAttribute('role', 'status');
      this.caption.setAttribute('aria-live', 'polite');
      this.caption.style.cssText =
        'position:absolute;left:50%;bottom:7%;transform:translateX(-50%);max-width:min(80%,720px);padding:10px 18px;border-radius:10px;background:rgba(12,16,22,.68);color:#f4f6f8;font:600 20px/1.35 system-ui,sans-serif;text-align:center;pointer-events:none;z-index:2;display:none';
      host.append(this.caption);
    } else this.caption = null;
    view.renderWith((renderer, scene, camera) => this.step(renderer, scene, camera as PerspectiveCamera));
    this.off.push(
      view.on('frame', () => {
        // Playing moves time itself; a captured or sought exact time holds until then.
        if (view.playing) this.exact = null;
      }),
    );
    const el = view.renderer.domElement as HTMLCanvasElement;
    const yieldCamera = () => {
      if (this.active && this.path) {
        this.directing = false;
        for (const f of [...this.yieldFns]) f();
      }
    };
    const onMove = (e: PointerEvent) => {
      if (e.buttons) yieldCamera();
    };
    el.addEventListener?.('pointermove', onMove);
    el.addEventListener?.('wheel', yieldCamera, { passive: true });
    this.off.push(() => {
      el.removeEventListener?.('pointermove', onMove);
      el.removeEventListener?.('wheel', yieldCamera);
    });
    if (this.active) this.takeCamera();
    if (!view.playing) view.renderAt(view.time);
  }

  /** The time last drawn, seconds. */
  get time(): number {
    return Number.isNaN(this.appliedAt) ? this.view.time : this.appliedAt;
  }

  /** The camera pose last set by the path, and the sky last drawn (null before the first frame or without them). */
  get pose(): CameraPose | null {
    return this.lastPose;
  }
  get skyState(): SkyState | null {
    return this.lastSky;
  }

  /** True while the path drives the camera. Set it to take the camera back, or give it to the viewer. */
  get directing(): boolean {
    return this.active;
  }
  set directing(on: boolean) {
    if (this.dead || !this.path || on === this.active) return;
    this.active = on;
    if (on) this.takeCamera();
    else {
      // The viewer orbits from where the camera is, round what it looked at.
      const c = this.view.controls;
      c.enabled = true;
      if (this.lastPose) c.target.set(this.lastPose.target.x, this.lastPose.target.y, this.lastPose.target.z);
      this.view.perspective.fov = this.fov0;
      this.view.perspective.updateProjectionMatrix();
      c.update();
    }
    if (!this.view.playing) this.view.renderAt(this.time);
  }

  /** Call `fn` when the viewer takes the camera by dragging or scrolling. */
  onYield(fn: () => void): () => void {
    this.yieldFns.push(fn);
    return () => {
      const i = this.yieldFns.indexOf(fn);
      if (i >= 0) this.yieldFns.splice(i, 1);
    };
  }

  /** Add an actor; returns a function that removes it. */
  add(actor: CinemaActor): () => void {
    if (typeof actor !== 'function') throw new TypeError('Cinema.add: an actor is a function (t, cinema) => void');
    this.actors.push(actor);
    return () => {
      const i = this.actors.indexOf(actor);
      if (i >= 0) this.actors.splice(i, 1);
    };
  }

  /** Apply a quality preset and resize the view. */
  setQuality(name: QualityName): void {
    applyQuality(this.view.renderer, this.view.scene, name);
    this.view.resize();
  }

  /**
   * Draw exactly time `t` (seconds), like `FlowView.renderAt`. The camera,
   * sky and actors use `t` itself, not the simulation's last step before it,
   * so frames closer together than a simulation step still move smoothly.
   */
  renderAt(t: number): void {
    if (typeof t !== 'number' || !Number.isFinite(t)) throw new RangeError(`Cinema.renderAt: t must be a finite number of seconds, got ${String(t)}`);
    this.exact = Math.max(0, t);
    this.view.renderAt(this.exact);
  }

  /**
   * Install the `window.render(t)` capture contract (see `installRenderHook`)
   * drawing through this director, with the exact time: the same contract,
   * smoother camera moves at high frame rates.
   */
  installRenderHook(opts: RenderHookOptions = {}): void {
    installRenderHook(this.view, opts);
    const target = opts.target ?? (globalThis as unknown as Record<string, unknown>);
    const ready = target.renderReady as Promise<unknown>;
    target.render = async (time: number) => {
      if (!Number.isFinite(time)) throw new RangeError(`render(t): t must be a finite number of seconds, got ${String(time)}`);
      await ready;
      if (this.view.playing) this.view.pause();
      this.renderAt(Math.max(0, opts.duration !== undefined ? Math.min(time, opts.duration) : time));
    };
  }

  /** Remove the director: the view draws plainly again, the camera goes back to the viewer, walls and parts go back. */
  dispose(): void {
    if (this.dead) return;
    this.dead = true;
    for (const f of this.off) f();
    this.caption?.remove();
    this.opts.dollhouse?.reset();
    this.opts.fader?.reset();
    this.sky?.dispose();
    const v = this.view;
    v.controls.enabled = true;
    v.perspective.fov = this.fov0;
    v.perspective.updateProjectionMatrix();
    v.renderWith(null);
  }

  private takeCamera(): void {
    if (this.view.view !== 'orbit') this.view.setView('orbit');
    this.view.controls.enabled = false;
  }

  private resolveTarget(name: string, t: number): TargetPose | null {
    const own = this.opts.resolve?.(name, t);
    if (own) return own;
    if (name === 'selected') {
      const l = this.view.selected;
      const p = l && this.view.sim.poseOf(l);
      return p ? { x: p.x, y: p.y, z: p.z, yaw: p.yaw } : null;
    }
    return simTarget(this.view.sim, name);
  }

  /** One frame: everything set for time t, then drawn. */
  private step(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera): void {
    const t = this.exact ?? this.view.time;
    this.apply(t, renderer, camera);
    if (this.opts.render) this.opts.render(renderer, scene, camera);
    else renderer.render(scene, camera);
  }

  private apply(t: number, renderer: WebGLRenderer, camera: PerspectiveCamera): void {
    this.appliedAt = t;
    for (const a of this.actors) a(t, this);
    this.opts.dollhouse?.update(t);
    const persp = this.view.perspective;
    let target = { x: this.view.controls.target.x, y: this.view.controls.target.y, z: this.view.controls.target.z };
    if (this.path && this.active && camera === persp) {
      const pose = this.path.at(t, { reduced: this.reducedMotion });
      persp.position.set(pose.position.x, pose.position.y, pose.position.z);
      persp.up.set(0, 1, 0);
      persp.lookAt(pose.target.x, pose.target.y, pose.target.z);
      const fov = pose.fov ?? this.fov0;
      if (persp.fov !== fov) {
        persp.fov = fov;
        persp.updateProjectionMatrix();
      }
      persp.updateMatrixWorld(true);
      this.view.controls.target.set(pose.target.x, pose.target.y, pose.target.z);
      target = pose.target;
      this.lastPose = pose;
    }
    this.opts.fader?.update(camera.position, target, t);
    if (this.sky) this.lastSky = this.sky.update(t, camera.position, { renderer, still: this.reducedMotion });
    this.updateCaption(t);
  }

  private updateCaption(t: number): void {
    const el = this.caption;
    if (!el || !this.path) return;
    const c = this.active ? this.path.captionAt(t) : null;
    const key = c ? `${c.title ?? ''}\n${c.caption ?? ''}` : '';
    if (key === this.captionKey) return;
    this.captionKey = key;
    el.replaceChildren();
    el.style.display = c ? 'block' : 'none';
    if (!c) return;
    if (c.title) {
      const h = document.createElement('strong');
      h.textContent = c.title;
      el.append(h);
    }
    if (c.caption) {
      const s = document.createElement('div');
      s.textContent = c.caption;
      s.style.cssText = 'font-weight:400;font-size:15px;opacity:.9';
      el.append(s);
    }
  }
}

/**
 * Put a cinematic layer on a FlowView: a camera path, sky and weather,
 * cutaway, fading walls and actors, all functions of the simulation time.
 *
 * ```ts
 * const cinema = attachCinema(view, {
 *   camera: tour([{ at: 'node:pack-1', title: 'Packing' }, { at: [40, 0, 20], title: 'Docks' }]),
 *   sky: { hour: [[0, 7], [600, 19]], weather: { cloud: 0.3 } },
 *   quality: 'standard',
 * });
 * cinema.installRenderHook({ duration: 600 }); // window.render(t) for capture
 * ```
 */
export function attachCinema(view: FlowView, opts: CinemaOptions = {}): Cinema {
  return new Cinema(view, opts);
}
