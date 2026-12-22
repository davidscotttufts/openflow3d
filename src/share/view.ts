// Connects a ShareSession to a FlowView. Type-only imports: no three.js is
// loaded by this file (the view brings its own).
import type { FlowView, ViewMarker } from '../three/view.js';
import type { ShareCamera, ShareLook, Vec3 } from './protocol.js';
import type { ShareSession } from './session.js';

export interface AttachViewOptions {
  /** Show the other viewers as small markers where they are looking, in their colours. Default true. */
  markers?: boolean;
  /** More markers of your own, shown with the viewers' (the session uses `view.setMarkers`). */
  extraMarkers?: (sim: FlowView['sim']) => readonly ViewMarker[];
  /** Your labels switch: read it, and set it when the presenter turns labels on or off. */
  labels?: { get(): boolean; set(on: boolean): void };
  /** How often the clock is checked, ms. Default 100. */
  checkMs?: number;
  /** How fast the camera glides to the presenter's, in seconds to cover most of the way. Default 0.25 (0 jumps). */
  glide?: number;
  /**
   * Share your camera while you look through a sensitive camera of
   * openflow3d/cameras (a security camera, by default). Default false: the
   * others keep seeing where you were before, so its place is not sent.
   */
  sensitiveCameras?: boolean;
}

/** What openflow3d/cameras puts on a FlowView while a camera's view is shown (read here without loading it). */
const CAMERA_VIEW = Symbol.for('openflow3d.cameraView');
type CameraViewInfo = { camera: string; sensitive: boolean; previous: { view: 'orbit' | 'plan' | 'ride' | 'walk'; position: Vec3; target: Vec3; zoom?: number } } | null;

const shown = (v: unknown): string => (typeof v === 'string' ? JSON.stringify(v) : v === null ? 'null' : typeof v === 'object' ? 'an object' : String(v));
const mm = (v: number) => Math.max(-1e6, Math.min(1e6, Math.round(v * 1000) / 1000));
const vec = (p: { x: number; y: number; z: number }): Vec3 => [mm(p.x), mm(p.y), mm(p.z)];
const near = (a: readonly number[], b: readonly number[], eps: number) => a.every((x, i) => Math.abs(x - b[i]!) <= eps);

/**
 * Keep a `FlowView` in step with a `ShareSession`: the view plays, pauses,
 * seeks and changes speed with the shared clock (catching up smoothly within
 * the session's tolerance), shows the presenter's camera, view, selection,
 * heat map and labels while following, and draws the others as markers.
 *
 * The other way round, the view's own play, pause and speed buttons become
 * shared commands (undone when this viewer may not control the clock), and
 * moving the camera by hand while following the presenter stops following
 * (`session.follow()` goes back). Seek through `session.seek(t)`: a seek made
 * on the view alone is undone by the shared clock.
 *
 * Returns a function that detaches the view (the session stays open).
 */
export function attachView(session: ShareSession, view: FlowView, options: AttachViewOptions = {}): () => void {
  const W = 'attachView';
  if (!session || typeof session.correction !== 'function' || typeof session.on !== 'function') throw new TypeError(`${W}: session must be a ShareSession, got ${shown(session)}`);
  if (!view || typeof view.seek !== 'function' || typeof view.on !== 'function') throw new TypeError(`${W}: view must be a FlowView, got ${shown(view)}`);
  if (!options || typeof options !== 'object') throw new TypeError(`${W}: options must be an object, got ${shown(options)}`);
  for (const k of Object.keys(options))
    if (!['markers', 'extraMarkers', 'labels', 'checkMs', 'glide', 'sensitiveCameras'].includes(k)) throw new RangeError(`${W}: unknown option ${shown(k)} (options: markers, extraMarkers, labels, checkMs, glide, sensitiveCameras)`);
  const { markers = true, extraMarkers, labels, checkMs = 100, glide = 0.25, sensitiveCameras = false } = options;
  if (typeof sensitiveCameras !== 'boolean') throw new TypeError(`${W}: sensitiveCameras must be true or false, got ${shown(sensitiveCameras)}`);
  if (typeof markers !== 'boolean') throw new TypeError(`${W}: markers must be true or false, got ${shown(markers)}`);
  if (extraMarkers !== undefined && typeof extraMarkers !== 'function') throw new TypeError(`${W}: extraMarkers must be a function, got ${shown(extraMarkers)}`);
  if (labels !== undefined && (!labels || typeof labels.get !== 'function' || typeof labels.set !== 'function')) throw new TypeError(`${W}: labels must be { get(), set(on) }, got ${shown(labels)}`);
  if (typeof checkMs !== 'number' || !(checkMs >= 10) || checkMs > 10_000) throw new RangeError(`${W}: checkMs must be a number from 10 to 10000, got ${shown(checkMs)}`);
  if (typeof glide !== 'number' || !(glide >= 0) || glide > 10) throw new RangeError(`${W}: glide must be a number from 0 to 10 seconds, got ${shown(glide)}`);

  /** True while this adapter changes the view, so its own changes aren't taken for the user's. */
  let applying = false;
  let lastPlaying = view.playing;
  let lastSpeed = view.speed;
  /** The camera the view is gliding to (the presenter's), or null. */
  let goal: ShareCamera | null = null;
  let lastFrame = performance.now();
  let lastReport = -Infinity;
  let lastLook: ShareLook | null = null;
  let detached = false;

  const quietly = (fn: () => void) => {
    const was = applying;
    applying = true;
    try {
      fn();
    } finally {
      applying = was;
      lastPlaying = view.playing;
    }
  };

  const applyClock = () => {
    if (detached) return;
    const c = session.correction(view.time, view.sim.dt);
    quietly(() => {
      if (c.action === 'seek') view.seek(c.target);
      if (c.playing !== view.playing) c.playing ? view.play() : view.pause();
      if (view.speed !== c.speed) view.speed = c.speed;
      lastSpeed = view.speed;
    });
  };

  const applyLook = (look: ShareLook, jump: boolean) => {
    if (detached) return;
    quietly(() => {
      if (view.heat !== look.heat) view.setHeat(look.heat);
      if (look.rider !== null) {
        if (view.rider?.id !== look.rider)
          try {
            view.selectRider(look.rider);
          } catch {
            /* a rider this view doesn't have (it may not be drawn yet) */
          }
      } else if ((view.selected?.id ?? null) !== look.selected) view.select(look.selected);
      const mode = look.view === 'ride' && !look.selected && !look.rider ? 'orbit' : look.view;
      if (view.view !== mode) view.setView(mode);
      if (labels && labels.get() !== look.labels) labels.set(look.labels);
      goal = look.view === 'ride' ? null : look.camera;
      if (goal && (jump || glide === 0)) moveCamera(1);
    });
  };

  /** Move the camera `alpha` of the way to the goal (1: all the way). */
  const moveCamera = (alpha: number) => {
    if (!goal) return;
    const cam = view.view === 'plan' ? view.plan : view.perspective;
    const p = cam.position;
    const t = view.controls.target;
    const lerp = (a: number, b: number) => a + (b - a) * alpha;
    p.set(lerp(p.x, goal.position[0]), lerp(p.y, goal.position[1]), lerp(p.z, goal.position[2]));
    t.set(lerp(t.x, goal.target[0]), lerp(t.y, goal.target[1]), lerp(t.z, goal.target[2]));
    if (view.view === 'plan' && goal.zoom !== undefined) {
      view.plan.zoom = lerp(view.plan.zoom, goal.zoom);
      view.plan.updateProjectionMatrix();
    }
    view.controls.update();
    if (alpha >= 1 || (near(vec(p), goal.position, 0.002) && near(vec(t), goal.target, 0.002))) goal = null;
  };

  /** What this view shows now, for the session (the presenter's goes to everyone; everyone's target goes into presence). */
  const ownLook = (): Partial<ShareLook> => {
    const cams = (view as unknown as Record<symbol, (() => CameraViewInfo) | undefined>)[CAMERA_VIEW]?.() ?? null;
    if (cams) {
      const base: Partial<ShareLook> = { selected: view.selected?.id ?? null, rider: view.rider?.id ?? null, heat: view.heat };
      if (labels) base.labels = labels.get();
      if (cams.sensitive && !sensitiveCameras) {
        // Where this viewer was before the camera: a sensitive camera's place never leaves the page.
        const p = cams.previous;
        const camera: ShareCamera = { position: p.position.map((x) => mm(x)) as unknown as Vec3, target: p.target.map((x) => mm(x)) as unknown as Vec3 };
        if (p.view === 'plan' && p.zoom !== undefined) camera.zoom = Math.max(1e-3, Math.min(1e4, p.zoom));
        return { ...base, view: p.view === 'walk' ? 'orbit' : p.view, camera };
      }
      // A camera that may be shared: its place, looking along its line of sight.
      const cam = view.perspective;
      const ahead = cam.getWorldDirection(cam.position.clone()).multiplyScalar(10).add(cam.position);
      return { ...base, view: 'orbit', camera: { position: vec(cam.position), target: vec(ahead) } };
    }
    const mode = view.view === 'walk' ? 'orbit' : view.view;
    const cam = view.view === 'plan' ? view.plan : view.perspective;
    const camera: ShareCamera = { position: vec(cam.position), target: vec(view.controls.target) };
    if (view.view === 'plan') camera.zoom = Math.max(1e-3, Math.min(1e4, view.plan.zoom));
    const look: Partial<ShareLook> = { view: mode, camera, selected: view.selected?.id ?? null, rider: view.rider?.id ?? null, heat: view.heat };
    if (labels) look.labels = labels.get();
    return look;
  };

  const report = () => {
    const now = performance.now();
    if (now - lastReport < checkMs) return;
    lastReport = now;
    const look = ownLook();
    const prev = lastLook;
    const same =
      prev &&
      prev.view === look.view &&
      prev.selected === look.selected &&
      prev.rider === look.rider &&
      prev.heat === look.heat &&
      (look.labels === undefined || prev.labels === look.labels) &&
      !!prev.camera &&
      near(prev.camera.position, look.camera!.position, 0.01) &&
      near(prev.camera.target, look.camera!.target, 0.01) &&
      prev.camera.zoom === look.camera!.zoom;
    if (same || session.closed) return;
    session.setLook(look);
    lastLook = session.ownView;
  };

  const offFrame = view.on('frame', () => {
    if (detached) return;
    const now = performance.now();
    const dt = Math.min(0.25, (now - lastFrame) / 1000);
    lastFrame = now;
    if (!applying) {
      // The view's own buttons: make them shared commands.
      if (view.playing !== lastPlaying) {
        lastPlaying = view.playing;
        const ok = view.playing ? session.play() : session.pause();
        if (!ok) applyClock();
      }
      if (view.speed !== lastSpeed) {
        lastSpeed = view.speed;
        if (!session.setSpeed(view.speed)) applyClock();
      }
    }
    if (goal) quietly(() => moveCamera(glide === 0 ? 1 : 1 - Math.exp(-dt / (glide / 3))));
    if (!session.closed) report();
  });

  // Moving the camera by hand while following: look around on your own.
  const onStart = () => {
    if (applying || session.closed) return;
    goal = null;
    if (session.mode === 'present' && !session.isPresenter && session.following) session.unfollow();
  };
  view.controls.addEventListener('start', onStart);

  const offs = [
    offFrame,
    () => view.controls.removeEventListener('start', onStart),
    session.on('clock', applyClock),
    session.on('look', ({ look, summon }) => applyLook(look, summon)),
    session.on('room', ({ following, mode }) => {
      if (following && mode === 'present' && !session.isPresenter) applyLook(session.look, false);
    }),
  ];
  const timer = setInterval(applyClock, checkMs);
  offs.push(() => clearInterval(timer));

  if (markers || extraMarkers) {
    const hex = (c: string) => Number.parseInt(c.slice(1), 16);
    view.setMarkers((sim) => [
      ...(markers
        ? session.peers.flatMap((p): ViewMarker[] => (p.self || !p.target ? [] : [{ at: { x: p.target[0], y: p.target[1], z: p.target[2] }, text: p.presenter ? `${p.name} (presenting)` : p.name, color: hex(p.color) }]))
        : []),
      ...(extraMarkers ? extraMarkers(sim) : []),
    ]);
    offs.push(() => {
      try {
        view.setMarkers(null);
      } catch {
        /* a disposed view */
      }
    });
  }

  applyClock();
  if (session.mode === 'present' && !session.isPresenter && session.following) applyLook(session.look, true);

  return () => {
    if (detached) return;
    detached = true;
    for (const off of offs) off();
    // Leave the view at the shared speed, not a catch-up speed.
    try {
      const s = session.clock.speed;
      if (view.speed !== s) view.speed = s;
    } catch {
      /* a disposed view */
    }
  };
}
