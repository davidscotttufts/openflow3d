// The director: puts a camera path, a sky, a cutaway, fading walls and actors
// on a FlowView, all read from the view's simulation time. It draws through
// `FlowView.renderWith`, so live playback, seeking, `renderAt(t)` and the
// `window.render(t)` capture contract all show the same frame for the same t.
import { Box3, Color, type PerspectiveCamera, type Scene, type Texture, Vector3, type WebGLRenderer } from 'three';
import { type RenderHookOptions, installRenderHook } from '../three/render-hook.js';
import type { FlowView } from '../three/view.js';
import { type CameraPose, CameraPath, type Shot, type TargetPose, type TargetResolver } from './camera.js';
import { physicalLook, rollUp } from './physical.js';
import type { Dollhouse, WallFader } from './cutaway.js';
import type { EnvironmentSpec, SkyState } from './environment.js';
import { type LookSpec, type LookState, lookAt } from './look.js';
import { Lens } from './lens.js';
import type { FloorMirror } from './mirror.js';
import { SkyLight } from './light.js';
import { type QualityName, applyQuality } from './quality.js';
import { CinemaSky, type SkyOptions, skyLights } from './sky.js';
import { simTarget } from './targets.js';

const WHITE = new Color();
const AT = new Vector3();

/** Something drawn each frame from the time (a truck, a person, a light): called with t before the camera is set. */
export type CinemaActor = (t: number, cinema: Cinema) => void;

export interface CinemaOptions {
  /** The camera path, or its shots. Without one, the viewer keeps the camera. */
  camera?: CameraPath | readonly Shot[] | null;
  /** Sky, sun and weather. Without it, the view's lighting stays as it is. */
  sky?: EnvironmentSpec | null;
  skyOptions?: SkyOptions;
  /**
   * Cinematic light and lens: reflections and soft light from the film's own
   * sky, glow, ambient occlusion, depth of field and a filmic grade. true for
   * the defaults. The 'draft' and 'phone' qualities keep the light and skip the lens.
   */
  look?: LookSpec | boolean | null;
  /** A floor's reflection to draw first while the look is indoors (`makeInterior` makes one). Only where the lens is used. */
  mirror?: FloorMirror | null;
  /** Called each frame with the look and how dark it is outside (0 day, 1 night): for lamps and windows. */
  onLook?: (look: LookState, night: number) => void;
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
  private readonly lookSpec: LookSpec | null;
  private lastLook: LookState | null = null;
  private lens: Lens | null = null;
  private skyLight: SkyLight | null = null;
  private lensOn = true;
  private before: { environment: Texture | null; intensity: number; sun: [number, number, number, number, number, number, number, number, number] | null } | null = null;
  private focusDistance = 10;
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
    this.lookSpec = opts.look ? (opts.look === true ? {} : opts.look) : null;
    if (this.lookSpec) lookAt(this.lookSpec, 0);
    const sky = opts.sky ?? (this.lookSpec ? {} : null);
    // Lamps without points stand round what the view draws, and outside a building's walls.
    const box = sky?.lamps ? new Box3().setFromObject(view.equipment) : null;
    const hall = box && view.scene.getObjectByName('building');
    if (hall) box!.expandByObject(hall);
    const bounds = box && !box.isEmpty() ? { x0: box.min.x, x1: box.max.x, z0: box.min.z, z1: box.max.z } : null;
    this.sky = sky ? new CinemaSky(sky, view.scene, { ...(this.lookSpec ? { clouds: true, size: 260 } : {}), bounds, ...opts.skyOptions }) : null;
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
        'position:absolute;left:5%;bottom:8%;max-width:min(78%,640px);padding:14px 20px 14px 18px;border-left:4px solid var(--of3d-caption-accent,#e8b51e);background:linear-gradient(90deg,rgba(10,13,18,.82),rgba(10,13,18,.5));color:#f6f7f8;font:650 24px/1.25 system-ui,sans-serif;letter-spacing:-.01em;text-align:left;pointer-events:none;z-index:2;display:none';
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
  /** The look last drawn (null without one). */
  get lookState(): LookState | null {
    return this.lastLook;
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
      // A rolled shot leaves the camera leaning: the viewer orbits level.
      this.view.perspective.up.set(0, 1, 0);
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
    this.lensOn = name === 'standard' || name === 'final';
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
    this.lens?.dispose();
    this.skyLight?.dispose();
    const v = this.view;
    if (this.before) {
      v.scene.environment = this.before.environment;
      v.scene.environmentIntensity = this.before.intensity;
      const { sun } = skyLights(v.scene);
      const b = this.before.sun;
      if (sun && b) {
        const c = sun.shadow.camera;
        [c.left, c.right, c.top, c.bottom, c.near, c.far] = b.slice(0, 6) as [number, number, number, number, number, number];
        c.updateProjectionMatrix();
        sun.target.position.set(b[6], b[7], b[8]);
        sun.target.updateMatrixWorld();
      }
    }
    this.sky?.dispose();
    v.controls.enabled = true;
    v.perspective.fov = this.fov0;
    v.perspective.up.set(0, 1, 0);
    v.perspective.updateProjectionMatrix();
    try {
      v.renderWith(null);
    } catch {
      // The view went first.
    }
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
    if (this.opts.render) return this.opts.render(renderer, scene, camera);
    // The lens needs WebGL and a perspective camera (not the plan view).
    if (this.lastLook && this.lensOn && (renderer as { isWebGLRenderer?: boolean }).isWebGLRenderer && camera.isPerspectiveCamera) {
      this.opts.mirror?.render(renderer, scene, camera, Math.max(0, this.lastLook.interior * 2 - 1));
      this.lens ??= new Lens(renderer);
      this.lens.render(scene, camera, this.lastLook, this.lastSky?.exposure ?? 1, this.focusDistance);
    } else renderer.render(scene, camera);
  }

  /** Light the scene for the look at time t: the environment picture, the sun or the hall's lights, and shadows fitted to the shot. */
  private light(t: number, renderer: WebGLRenderer, camera: PerspectiveCamera, target: { x: number; y: number; z: number }): void {
    const look = (this.lastLook = lookAt(this.lookSpec, t));
    const sky = this.lastSky!;
    const scene = this.view.scene;
    const { sun, hemisphere } = skyLights(scene);
    if (!this.before) {
      const c = sun?.shadow.camera;
      this.before = {
        environment: scene.environment,
        intensity: scene.environmentIntensity,
        sun: sun && c ? [c.left, c.right, c.top, c.bottom, c.near, c.far, sun.target.position.x, sun.target.position.y, sun.target.position.z] : null,
      };
    }
    const k = look.interior;
    const mix = (a: number, b: number) => a + (b - a) * k;
    if ((renderer as { isWebGLRenderer?: boolean }).isWebGLRenderer) {
      this.skyLight ??= new SkyLight(renderer);
      scene.environment = this.skyLight.at(sky, k, this.opts.sky?.seed ?? 1);
      // Night skies light little; a hall's lamps the same day and night.
      scene.environmentIntensity = mix(0.95, 1.0);
      // The hemisphere light would light everything twice: keep a little, for colour in deep shade.
      if (hemisphere) hemisphere.intensity *= mix(0.16, 0.2);
    }
    if (sun) {
      const d = sky.sun.direction;
      const dir = new Vector3(mix(d.x, 0.22), mix(Math.max(0.08, d.y), 1), mix(d.z, 0.3)).normalize();
      // A low sun is warmer the warmer the look; a hall's lamps are nearly white.
      sun.color.lerp(WHITE.set(0xffab58), (1 - k) * Math.min(1, Math.max(0, look.warmth) * 2.4) * Math.min(1, Math.max(0, (0.55 - d.y) / 0.4)));
      sun.color.lerp(WHITE.set(0xfff6ea), k);
      sun.intensity = mix(sun.intensity * 1.75, 1.5);
      // Shadows cover what the shot looks at, sharper the closer it is. The size goes in
      // steps and the middle in whole shadow pixels, so edges don't crawl as the camera moves.
      const dist = camera.position.distanceTo(AT.set(target.x, target.y, target.z));
      const r = Math.min(150, Math.max(12, 12 * Math.pow(1.35, Math.ceil(Math.log(Math.max(1, (dist * 1.25 + 6) / 12)) / Math.log(1.35)))));
      const mid = AT.lerp(camera.position, 0.28);
      mid.y = Math.min(6, Math.max(-1, mid.y));
      const right = new Vector3(0, 1, 0).cross(dir).normalize();
      const up = new Vector3().crossVectors(dir, right);
      const texel = (2 * r) / sun.shadow.mapSize.x;
      const a = Math.round(mid.dot(right) / texel) * texel;
      const b = Math.round(mid.dot(up) / texel) * texel;
      const c = mid.dot(dir);
      mid.set(0, 0, 0).addScaledVector(right, a).addScaledVector(up, b).addScaledVector(dir, c);
      sun.target.position.copy(mid);
      sun.position.copy(mid).addScaledVector(dir, 2 * r + 60);
      sun.target.updateMatrixWorld();
      sun.updateMatrixWorld();
      const cam = sun.shadow.camera;
      cam.left = cam.bottom = -r;
      cam.right = cam.top = r;
      cam.near = 1;
      cam.far = 4 * r + 120;
      cam.updateProjectionMatrix();
      sun.shadow.normalBias = texel * 1.2;
    }
    if (k > 0.5) this.sky!.clearAir();
    const elevation = (sky.sun.elevation * 180) / Math.PI;
    const n = Math.min(1, Math.max(0, (12 - elevation) / 16));
    this.opts.onLook?.(look, n * n * (3 - 2 * n));
  }

  private apply(t: number, renderer: WebGLRenderer, camera: PerspectiveCamera): void {
    this.appliedAt = t;
    for (const a of this.actors) a(t, this);
    this.opts.dollhouse?.update(t);
    const persp = this.view.perspective;
    let target = { x: this.view.controls.target.x, y: this.view.controls.target.y, z: this.view.controls.target.z };
    if (this.path && this.active && camera === persp) {
      const pose = this.path.at(t, { reduced: this.reducedMotion, aspect: persp.aspect });
      persp.position.set(pose.position.x, pose.position.y, pose.position.z);
      if (pose.roll) {
        const up = rollUp(pose.position, pose.target, pose.roll);
        persp.up.set(up.x, up.y, up.z);
      } else persp.up.set(0, 1, 0);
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
    this.focusDistance = Math.hypot(camera.position.x - target.x, camera.position.y - target.y, camera.position.z - target.z);
    if (this.lookSpec && this.sky) this.light(t, renderer, camera, target);
    // A shot with a physical camera sets the depth of field itself: its focus in place of the look's, and with
    // an f-stop the blur of that lens in place of the look's `blur`.
    const shot = this.path && this.active && camera === persp ? this.lastPose : null;
    if (this.lastLook && shot && (shot.focus !== undefined || shot.fStop !== undefined)) this.lastLook = physicalLook(this.lastLook, shot, this.focusDistance, persp.aspect);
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
      s.style.cssText = 'font-weight:400;font-size:15px;line-height:1.4;letter-spacing:0;margin-top:3px;opacity:.92';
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
