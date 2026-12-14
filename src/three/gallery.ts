import {
  ACESFilmicToneMapping,
  Box3,
  Color,
  DirectionalLight,
  type Group,
  HemisphereLight,
  type Object3D,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { Theme } from './theme.js';

/** Text the gallery shows, for translation (`Strings.gallery*`). */
export interface GalleryText {
  close: string;
  reset: string;
  help: string;
}

export interface GalleryOptions {
  /** The page to show the dialog over. Default `document.body`. */
  container?: HTMLElement;
  /** The asset alone, in world coordinates; the gallery owns it from now on. */
  object: Object3D;
  title: string;
  /** A second line under the title, e.g. the equipment type. */
  subtitle?: string;
  theme: Theme;
  text: GalleryText;
  /** Free the object's own geometry on close (not shared materials or a model library's resources). */
  free?: (object: Object3D) => void;
  onClose?: () => void;
  reducedMotion?: boolean;
  /** Use this renderer instead of creating one (it is disposed on close). */
  renderer?: WebGLRenderer;
}

/**
 * A dialog with one asset on its own: rotate, pan and zoom it, reset the view,
 * close with the button, Escape or a click outside. Its own small renderer, so
 * the plant view keeps running behind it.
 */
export class Gallery {
  readonly element: HTMLDivElement;
  readonly renderer: WebGLRenderer;
  readonly camera = new PerspectiveCamera(35, 1, 0.01, 500);
  readonly controls: OrbitControls;
  private readonly scene = new Scene();
  private readonly holder: Group | Object3D;
  private readonly home = { position: new Vector3(), target: new Vector3() };
  private raf = 0;
  private closed = false;
  private readonly resizeObserver: ResizeObserver | null;
  private readonly before: Element | null;

  constructor(private readonly opts: GalleryOptions) {
    if (!opts || typeof opts !== 'object') throw new TypeError('Gallery: options must be an object');
    if ((opts.object as { isObject3D?: unknown } | null)?.isObject3D !== true) throw new TypeError('Gallery: object must be a three.js Object3D');
    if (typeof opts.title !== 'string') throw new TypeError('Gallery: title must be text');
    if (!opts.text || ['close', 'reset', 'help'].some((k) => typeof (opts.text as unknown as Record<string, unknown>)[k] !== 'string')) throw new TypeError('Gallery: text must be { close, reset, help } strings');
    if (!opts.theme || typeof opts.theme !== 'object') throw new TypeError('Gallery: theme must be a Theme (defaultTheme or darkTheme)');
    const t = opts.theme;
    this.before = document.activeElement;
    // The backdrop and the dialog.
    const back = document.createElement('div');
    back.className = 'of3d-gallery';
    Object.assign(back.style, {
      position: 'fixed',
      inset: '0',
      // Over the page's own panels and toolbars, whatever their stacking.
      zIndex: '2147483000',
      display: 'grid',
      placeItems: 'center',
      background: 'rgba(15, 20, 28, 0.55)',
      font: '14px/1.4 system-ui, -apple-system, Segoe UI, sans-serif',
    });
    const box = document.createElement('div');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    Object.assign(box.style, {
      position: 'relative',
      width: 'min(92%, 960px)',
      height: 'min(86%, 680px)',
      display: 'grid',
      gridTemplateRows: 'auto 1fr auto',
      background: `#${new Color(t.background).getHexString()}`,
      color: t.labelText,
      borderRadius: '12px',
      overflow: 'hidden',
      boxShadow: '0 20px 60px rgba(0,0,0,0.35)',
    });
    const head = document.createElement('div');
    Object.assign(head.style, { display: 'flex', alignItems: 'center', gap: '12px', padding: '12px 16px', background: t.labelBackground });
    const titles = document.createElement('div');
    titles.style.flex = '1';
    titles.style.minWidth = '0';
    const h = document.createElement('h2');
    h.id = `of3d-gallery-title-${++galleryCount}`;
    h.textContent = opts.title;
    Object.assign(h.style, { margin: '0', font: '600 16px/1.3 system-ui, -apple-system, Segoe UI, sans-serif', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
    titles.append(h);
    if (opts.subtitle) {
      const sub = document.createElement('div');
      sub.textContent = opts.subtitle;
      Object.assign(sub.style, { opacity: '0.7', fontSize: '13px', whiteSpace: 'pre-line' });
      titles.append(sub);
    }
    box.setAttribute('aria-labelledby', h.id);
    const button = (label: string, on: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      Object.assign(b.style, { minHeight: '36px', padding: '0 14px', borderRadius: '8px', border: '1px solid rgba(0,0,0,0.15)', background: 'white', color: '#1a1f27', font: 'inherit', cursor: 'pointer' });
      b.onclick = on;
      return b;
    };
    const reset = button(opts.text.reset, () => this.resetView());
    const close = button(opts.text.close, () => this.close());
    close.setAttribute('aria-label', opts.text.close);
    head.append(titles, reset, close);
    const stage = document.createElement('div');
    Object.assign(stage.style, { position: 'relative', minHeight: '0' });
    const help = document.createElement('div');
    help.textContent = opts.text.help;
    Object.assign(help.style, { padding: '8px 16px', fontSize: '12px', opacity: '0.75', background: t.labelBackground });
    box.append(head, stage, help);
    back.append(box);
    this.element = back;
    back.addEventListener('pointerdown', (e) => {
      if (e.target === back) this.close();
    });
    back.addEventListener('keydown', this.onKey);

    // Its own renderer and scene.
    this.renderer = opts.renderer ?? new WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, globalThis.devicePixelRatio ?? 1));
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    const canvas = this.renderer.domElement;
    Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%', touchAction: 'none' });
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', `${opts.title}. ${opts.text.help}`);
    stage.append(canvas);
    this.scene.background = new Color(t.background);
    if (!opts.renderer) {
      // Soft studio reflections for metal and plastic.
      const pmrem = new PMREMGenerator(this.renderer);
      this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      pmrem.dispose();
    }
    this.scene.add(new HemisphereLight(0xffffff, 0x8a8f99, 0.8));
    const sun = new DirectionalLight(0xffffff, 1.6);
    sun.position.set(4, 8, 5);
    this.scene.add(sun);
    this.holder = opts.object;
    this.scene.add(this.holder);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = !opts.reducedMotion;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener('change', () => this.render());

    (opts.container ?? document.body).append(back);
    this.frame();
    this.resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => this.resize()) : null;
    this.resizeObserver?.observe(stage);
    this.resize();
    close.focus();
    const loop = () => {
      if (this.closed) return;
      this.controls.update();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private readonly onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    } else if (e.key === 'Tab') {
      // Keep focus inside the dialog.
      const items = [...this.element.querySelectorAll<HTMLElement>('button, canvas')];
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next = i < 0 ? items[e.shiftKey ? items.length - 1 : 0] : items[(i + (e.shiftKey ? items.length - 1 : 1)) % items.length];
      if (next) {
        e.preventDefault();
        next.focus();
      }
    }
  };

  /** Frame the asset: a three-quarter view from the front, filling most of the stage. */
  private frame(): void {
    const b = new Box3().setFromObject(this.holder);
    if (b.isEmpty()) b.set(new Vector3(-1, 0, -1), new Vector3(1, 2, 1));
    const c = b.getCenter(new Vector3());
    const r = Math.max(b.getSize(new Vector3()).length() / 2, 0.2);
    const dist = r / Math.sin((this.camera.fov * Math.PI) / 360) * 1.05;
    this.home.target.copy(c);
    this.home.position.copy(c).add(new Vector3(0.75, 0.45, 0.85).normalize().multiplyScalar(dist));
    this.camera.near = Math.max(0.005, r / 200);
    this.camera.far = dist + r * 20;
    this.camera.updateProjectionMatrix();
    this.controls.minDistance = r * 0.15;
    this.controls.maxDistance = dist * 6;
    this.resetView();
  }

  /** Back to the first view of the asset. */
  resetView(): void {
    this.camera.position.copy(this.home.position);
    this.controls.target.copy(this.home.target);
    this.controls.update();
    this.render();
  }

  private resize(): void {
    const el = this.renderer.domElement.parentElement;
    const w = el?.clientWidth || 1;
    const h = el?.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  render(): void {
    if (!this.closed) this.renderer.render(this.scene, this.camera);
  }

  get open(): boolean {
    return !this.closed;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver?.disconnect();
    this.controls.dispose();
    this.scene.remove(this.holder);
    this.opts.free?.(this.holder);
    this.scene.environment?.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss?.();
    this.element.remove();
    if (this.before instanceof HTMLElement) this.before.focus();
    this.opts.onClose?.();
  }
}

let galleryCount = 0;

