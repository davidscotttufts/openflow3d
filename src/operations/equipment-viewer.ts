import { AmbientLight, Box3, Color, DirectionalLight, Group, HemisphereLight, type Mesh, type Object3D, PerspectiveCamera, Raycaster, SRGBColorSpace, Scene, Vector3, WebGLRenderer } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Fleet } from '../core/equipment/fleet.js';
import { assertKnownKeys } from '../core/keys.js';
import type { Simulation } from '../core/simulation.js';
import { type EquipmentRenderer, defaultRenderers, materialCache } from '../three/equipment.js';
import type { ModelLibrary } from '../three/models.js';
import { type Theme, defaultTheme } from '../three/theme.js';
import type { BuiltOperations } from './build.js';

export interface EquipmentModelOptions {
  /** Your own models, as given to the view. */
  models?: ModelLibrary | null;
  theme?: Partial<Theme>;
  /** Renderers of your own, before the usual ones. */
  renderers?: EquipmentRenderer[];
}

/**
 * One vehicle (`forklifts/vehicle/0`) or piece of equipment on its own,
 * standing at the origin with its front along +x: for `EquipmentViewer`, or a
 * scene of yours. It looks as it does in the view. `free` gives its memory back.
 */
export function equipmentModel(site: BuiltOperations, what: string, opts: EquipmentModelOptions = {}): { object: Object3D; free: () => void } {
  assertKnownKeys(opts, ['models', 'theme', 'renderers'], 'equipmentModel');
  if (typeof what !== 'string') throw new TypeError(`equipmentModel: name a vehicle or a piece of equipment, got ${String(what)}`);
  const materials = materialCache();
  const ctx = { theme: { ...defaultTheme, ...opts.theme }, material: materials, models: opts.models ?? null };
  const vehicle = /^(.+)\/vehicle\/(\d+)$/.exec(what);
  let node = site.nodes.get(vehicle ? vehicle[1]! : what);
  if (vehicle) {
    if (!(node instanceof Fleet) || !node.vehicles[Number(vehicle[2])]) throw new Error(`equipmentModel: there is no vehicle "${what}"`);
    // The fleet with this one vehicle and no lanes: all of a fleet look the same.
    const alone = { ...node.vehicles[Number(vehicle[2])]!, pos: { x: 0, y: 0, z: 0 }, yaw: 0, state: 'idle', down: false };
    node = Object.create(node, { vehicles: { value: [alone] }, lanes: { value: [] } }) as Fleet;
  }
  if (!node) throw new Error(`equipmentModel: there is no equipment "${what}"`);
  for (const r of [...(opts.renderers ?? []), ...defaultRenderers]) {
    const v = r(node, ctx);
    if (!v) continue;
    v.update?.(node, (node as unknown as { sim: Simulation }).sim);
    // Turned back to face +x, and moved to the origin.
    const turned = new Group();
    turned.add(v.object);
    const frame = (node as { frame?: { yaw: number } }).frame;
    if (frame) turned.rotation.y = frame.yaw;
    const object = new Group();
    object.add(turned);
    const b = boxOf(object);
    const c = b.getCenter(new Vector3());
    turned.position.set(-c.x, -b.min.y, -c.z);
    object.updateMatrixWorld(true);
    return {
      object,
      free: () => {
        object.traverse((o) => {
          // A model library keeps its own.
          if ((o as Mesh).isMesh && !opts.models) (o as Mesh).geometry.dispose();
        });
        materials.dispose();
      },
    };
  }
  throw new Error(`equipmentModel: nothing draws "${what}"`);
}

/** Of what can be seen, without the children that have nothing in them. */
function boxOf(o: Object3D): Box3 {
  o.updateMatrixWorld(true);
  const b = new Box3();
  const part = new Box3();
  o.traverseVisible((x) => {
    const m = x as Mesh & { count?: number };
    if (m.isMesh && m.count !== 0 && !part.setFromObject(m).isEmpty()) b.union(part);
  });
  return b.isEmpty() ? new Box3(new Vector3(-0.5, 0, -0.5), new Vector3(0.5, 1, 0.5)) : b;
}

/** A numbered point on a model. */
export interface EquipmentPoint {
  /**
   * Where, as shares of the model's size from 0 to 1: along it (1 is the
   * front), up, and across (1 is the right-hand side, looking forward).
   */
  at: readonly [along: number, up: number, across: number];
  /** What it is. */
  text: string;
}

/** What a check of a point found. */
export type PointMark = 'ok' | 'fault';

/** Colours of the numbers. */
export const POINT_COLORS = { none: 0x11161c, ok: 0x1e7b4a, fault: 0xc2310c } as const;

export interface EquipmentViewerOptions {
  /** Element the view is added to. It should have a size; the view follows it. */
  container: HTMLElement;
  /** The model alone, such as from `equipmentModel`. Yours to free afterwards. */
  object: Object3D;
  points?: readonly EquipmentPoint[];
  /** Called when a number is clicked. */
  onPoint?: (index: number) => void;
  theme?: Partial<Theme>;
  /** What the view is, for who can't see it. */
  label?: string;
  reducedMotion?: boolean;
  /** Use this renderer instead of making one. It is yours to dispose of. */
  renderer?: WebGLRenderer;
}

/** One model to turn and zoom, with numbers on it that can be clicked. A number on the far side is faint. */
export class EquipmentViewer {
  readonly renderer: WebGLRenderer;
  readonly camera = new PerspectiveCamera(35, 1, 0.01, 500);
  readonly controls: OrbitControls;
  private readonly scene = new Scene();
  private readonly box: Box3;
  private readonly layer = document.createElement('div');
  private readonly dots: { el: HTMLButtonElement; at: Vector3 }[] = [];
  private readonly ray = new Raycaster();
  private readonly observer: ResizeObserver | null;
  private readonly still: boolean;
  private raf = 0;
  private gone = false;
  private flight: { from: Vector3; to: Vector3; start: number } | null = null;
  private chosen = -1;

  constructor(private readonly opts: EquipmentViewerOptions) {
    const who = 'EquipmentViewer';
    assertKnownKeys(opts, ['container', 'object', 'points', 'onPoint', 'theme', 'label', 'reducedMotion', 'renderer'], who);
    if (typeof opts.container?.append !== 'function') throw new TypeError(`${who}: container must be an HTML element`);
    if (opts.object?.isObject3D !== true) throw new TypeError(`${who}: object must be a three.js Object3D`);
    const points = opts.points ?? [];
    points.forEach((p, i) => {
      if (!Array.isArray(p?.at) || p.at.length !== 3 || !p.at.every((x: unknown) => typeof x === 'number' && x >= 0 && x <= 1)) throw new RangeError(`${who}: points[${i}].at must be three shares of the model's size from 0 to 1: along, up and across`);
      if (typeof p.text !== 'string') throw new TypeError(`${who}: points[${i}].text must be text`);
    });
    const theme = { ...defaultTheme, ...opts.theme };
    this.still = opts.reducedMotion ?? !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this.renderer = opts.renderer ?? new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, globalThis.devicePixelRatio ?? 1));
    this.renderer.outputColorSpace = SRGBColorSpace;
    const canvas = this.renderer.domElement;
    canvas.style.cssText += ';display:block;width:100%;height:100%;touch-action:none';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', opts.label ?? '3D');
    this.layer.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden';
    this.layer.append(canvas);
    opts.container.append(this.layer);

    this.scene.background = new Color(theme.background);
    const sun = new DirectionalLight(0xffffff, 2);
    sun.position.set(4, 8, 5);
    this.scene.add(opts.object, new HemisphereLight(0xffffff, 0x8a8f99, 1.2), new AmbientLight(0xffffff, 0.4), sun);
    this.box = boxOf(opts.object);
    const size = this.box.getSize(new Vector3());
    points.forEach((p, i) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.textContent = String(i + 1);
      el.title = p.text;
      el.setAttribute('aria-label', `${i + 1}: ${p.text}`);
      el.style.cssText = 'position:absolute;left:0;top:0;width:26px;height:26px;padding:0;border-radius:50%;border:2px solid #fff;color:#fff;font:700 12px/1 system-ui,sans-serif;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.4)';
      el.onclick = () => opts.onPoint?.(i);
      this.layer.append(el);
      this.dots.push({ el, at: new Vector3(...p.at).multiply(size).add(this.box.min) });
      this.mark(i, undefined);
    });

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = !this.still;
    this.controls.addEventListener('start', () => (this.flight = null));
    this.controls.addEventListener('change', () => this.render());
    this.reset();
    this.observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.resize());
    this.observer?.observe(this.layer);
    this.resize();
    const loop = (t: number) => {
      if (this.gone) return;
      this.fly(t);
      this.controls.update();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private get radius(): number {
    return Math.max(0.2, this.box.getSize(new Vector3()).length() / 2);
  }

  /** The whole model, from the front and to the right. */
  reset(): void {
    this.flight = null;
    const r = this.radius;
    const far = (r / Math.sin((this.camera.fov * Math.PI) / 360)) * 1.05;
    this.camera.near = r / 100;
    this.camera.far = far + r * 20;
    this.controls.minDistance = r * 0.3;
    this.controls.maxDistance = far * 4;
    this.controls.target.copy(this.box.getCenter(new Vector3()));
    this.camera.position.copy(this.controls.target).add(new Vector3(0.75, 0.45, 0.85).normalize().multiplyScalar(far));
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.render();
  }

  /** Make this number stand out and turn the model so that it can be seen. -1 for none. */
  look(index: number): void {
    const dot = this.dots[index];
    if (index !== -1 && !dot) throw new RangeError(`EquipmentViewer: there is no point ${index}`);
    this.chosen = index;
    this.dots.forEach(({ el }, i) => {
      el.style.outline = i === index ? '3px solid #2f6fd6' : 'none';
      if (i === index) el.setAttribute('aria-current', 'true');
      else el.removeAttribute('aria-current');
    });
    if (!dot) {
      this.render();
      return;
    }
    // From the side of the model that the point is on, as far away as now, and somewhat above it.
    const c = this.controls.target;
    const size = this.box.getSize(new Vector3());
    const out = dot.at.clone().sub(c).divide(size).setY(0);
    if (out.length() < 0.15) out.copy(this.camera.position).sub(c).setY(0);
    out.normalize().setY(0.35 + Math.max(0, (dot.at.y - c.y) / size.y) * 0.5);
    const to = out.normalize().multiplyScalar(this.camera.position.distanceTo(c)).add(c);
    if (this.still) {
      this.camera.position.copy(to);
      this.controls.update();
      this.render();
    } else this.flight = { from: this.camera.position.clone(), to, start: performance.now() };
  }

  private fly(t: number): void {
    const f = this.flight;
    if (!f) return;
    const k = Math.min(1, Math.max(0, (t - f.start) / 500));
    const c = this.controls.target;
    const far = f.from.distanceTo(c);
    // Round the model, not through it.
    const at = f.from.clone().lerp(f.to, k * k * (3 - 2 * k)).sub(c);
    if (at.length() < 0.2 * far) at.add(new Vector3(0, 0.5 * far, 0));
    this.camera.position.copy(at.setLength(far).add(c));
    if (k === 1) this.flight = null;
  }

  /** Colour a number by what the check found. */
  mark(index: number, found: PointMark | undefined): void {
    const dot = this.dots[index];
    if (!dot) throw new RangeError(`EquipmentViewer: there is no point ${index}`);
    dot.el.style.background = `#${POINT_COLORS[found ?? 'none'].toString(16).padStart(6, '0')}`;
  }

  private resize(): void {
    const w = this.layer.clientWidth || 1;
    const h = this.layer.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  render(): void {
    if (this.gone) return;
    this.renderer.render(this.scene, this.camera);
    this.camera.updateMatrixWorld();
    const w = this.layer.clientWidth;
    const h = this.layer.clientHeight;
    const p = new Vector3();
    this.dots.forEach(({ el, at }, i) => {
      p.copy(at).project(this.camera);
      el.style.transform = `translate(${((p.x + 1) / 2) * w - 13}px, ${((1 - p.y) / 2) * h - 13}px)`;
      el.style.visibility = p.z < 1 ? 'visible' : 'hidden';
      const far = at.distanceTo(this.camera.position);
      this.ray.set(this.camera.position, p.copy(at).sub(this.camera.position).normalize());
      this.ray.far = far - this.radius * 0.06;
      const hidden = this.ray.intersectObject(this.opts.object, true).length > 0;
      el.style.opacity = hidden && i !== this.chosen ? '0.35' : '1';
      el.style.zIndex = i === this.chosen ? '2' : hidden ? '0' : '1';
    });
  }

  dispose(): void {
    if (this.gone) return;
    this.gone = true;
    cancelAnimationFrame(this.raf);
    this.observer?.disconnect();
    this.controls.dispose();
    this.scene.remove(this.opts.object);
    if (!this.opts.renderer) {
      this.renderer.dispose();
      this.renderer.forceContextLoss?.();
    }
    this.layer.remove();
  }
}
