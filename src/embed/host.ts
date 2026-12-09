import type { HeatKind } from '../core/monitor.js';
import { type HostMessage, type KpiValue, type SceneMessage, isOf3dMessage } from './protocol.js';

export interface SceneFrame {
  time: number;
  playing: boolean;
  speed: number;
  kpis: KpiValue[];
  selected: number | null;
}

export interface SceneInfo {
  title: string;
  duration: number;
  kpis: string[];
}

const VIEWS = ['orbit', 'plan', 'ride', 'walk'] as const;
const HEATS: readonly (HeatKind | null)[] = ['congestion', 'utilisation', null];
const finite = (what: string, v: unknown): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new RangeError(`connectScene.${what} must be a finite number, got ${String(v)}`);
  return v;
};

export interface SceneConnection {
  /** Resolves with the scene's title, duration and KPI names once it has first started. */
  ready: Promise<SceneInfo>;
  /** The latest scene's title, duration and KPI names (updated when the frame reloads), or null before the first `ready`. */
  readonly info: SceneInfo | null;
  /**
   * Called each time a scene becomes ready: the first one, and again whenever the
   * iframe reloads or navigates to another scene. Returns an unsubscribe function.
   */
  onReady(fn: (info: SceneInfo) => void): () => void;
  play(): void;
  pause(): void;
  /** Jump to `time` seconds (finite, else RangeError). */
  seek(time: number): void;
  /** Playback speed: a finite number >= 0 (else RangeError). */
  setSpeed(speed: number): void;
  /** One of 'orbit', 'plan', 'ride', 'walk' (else RangeError). */
  setView(view: 'orbit' | 'plan' | 'ride' | 'walk'): void;
  /** 'congestion', 'utilisation' or null (else RangeError). */
  setHeat(heat: HeatKind | null): void;
  /** A load id (whole number >= 0) or null (else RangeError). */
  select(id: number | null): void;
  /** Show or hide the scene's own controls (a boolean, else TypeError). */
  showControls(show: boolean): void;
  /**
   * Draw exactly `time`; resolves when the frame is drawn, rejects if the scene
   * reports an error for it, if `time` isn't finite, if the frame reloads before
   * answering, or on disconnect.
   */
  render(time: number): Promise<void>;
  /**
   * Frame updates (time, KPIs) for this subscriber about every `ms` (a positive
   * number, default 250), never more often than that less one animation frame
   * (16 ms). With several subscribers the scene sends at the smallest interval
   * and each gets frames at its own; when one goes, the interval is recomputed
   * from those left. Returns an unsubscribe function.
   */
  onFrame(fn: (f: SceneFrame) => void, ms?: number): () => void;
  onError(fn: (message: string) => void): () => void;
  /** Stop listening; pending `render` promises reject (later ones reject at once). */
  disconnect(): void;
}

/**
 * Control a scene page in an iframe from the host page. Works with sandboxed
 * iframes (`sandbox="allow-scripts"`, opaque origin): messages are matched by
 * their source window, not by origin.
 */
export function connectScene(iframe: HTMLIFrameElement): SceneConnection {
  /** Frame subscribers, each with its own interval and the time it was last called. */
  const frameFns = new Map<(f: SceneFrame) => void, { ms: number; last: number }>();
  const errorFns = new Set<(m: string) => void>();
  const readyFns = new Set<(i: SceneInfo) => void>();
  const pending = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
  let nextId = 1;
  let interval = 0;
  let resolveReady!: (v: SceneInfo) => void;
  const ready = new Promise<SceneInfo>((r) => (resolveReady = r));
  let info: SceneInfo | null = null;
  /** True while the current page has said it is ready (false again after the frame reloads). */
  let isReady = false;
  /** The ready scene's per-page `session`, to tell a reload from an answer to `hello`. */
  let session: string | undefined;
  let closed = false;
  const queue: HostMessage[] = [];

  const post = (m: HostMessage) => iframe.contentWindow?.postMessage(m, '*');
  const send = (m: HostMessage) => {
    if (!isReady) {
      queue.push(m);
      return;
    }
    // Opaque-origin (sandboxed) frames need '*'; the content is the host's own page.
    post(m);
  };
  const onMessage = (e: MessageEvent) => {
    if (e.source !== iframe.contentWindow || !isOf3dMessage(e.data)) return;
    const m = e.data as SceneMessage;
    switch (m.type) {
      case 'ready': {
        // A new page: the first one, a scene with another session id, or (for a
        // scene that sends no session) any ready after the frame reloaded.
        const fresh = info === null || (m.session !== undefined ? m.session !== session : !isReady);
        session = m.session;
        info = { title: m.title, duration: m.duration, kpis: m.kpis };
        if (fresh && pending.size) {
          // Renders already posted to the old page will never be answered.
          const queued = new Set(queue.flatMap((q) => (q.type === 'render' ? [q.id] : [])));
          const err = new Error('openflow3d: the scene reloaded before the render finished');
          for (const [id, p] of pending) {
            if (queued.has(id)) continue;
            p.reject(err);
            pending.delete(id);
          }
        }
        isReady = true;
        for (const q of queue.splice(0)) post(q);
        if (!fresh) break; // a repeat, in answer to a later hello
        if (interval) post({ of3d: 1, type: 'subscribe', ms: interval });
        resolveReady(info);
        for (const f of readyFns) f(info);
        break;
      }
      case 'frame': {
        // The scene sends at the fastest subscriber's interval; slower ones get a frame once
        // their `ms` has passed since the last one they got, less one animation frame (16 ms)
        // of slack, because the scene can only send on a frame.
        const now = performance.now();
        for (const [f, sub] of frameFns) {
          if (now - sub.last < sub.ms - 16) continue;
          sub.last = now;
          f(m);
        }
        break;
      }
      case 'rendered':
        pending.get(m.id)?.resolve();
        pending.delete(m.id);
        break;
      case 'error':
        if (m.id !== undefined && pending.has(m.id)) {
          pending.get(m.id)!.reject(new Error(m.message));
          pending.delete(m.id);
        }
        for (const f of errorFns) f(m.message);
        break;
    }
  };
  window.addEventListener('message', onMessage);
  // The scene may have posted `ready` before this listener existed: ask it to say so again.
  const hello = () => {
    if (!closed && !isReady) post({ of3d: 1, type: 'hello' });
  };
  // A load means a (possibly new) page: queue commands until it says it is ready.
  const onLoad = () => {
    isReady = false;
    hello();
  };
  hello();
  iframe.addEventListener?.('load', onLoad);

  return {
    ready,
    get info() {
      return info;
    },
    onReady(fn) {
      readyFns.add(fn);
      return () => readyFns.delete(fn);
    },
    play: () => send({ of3d: 1, type: 'play' }),
    pause: () => send({ of3d: 1, type: 'pause' }),
    seek: (time) => send({ of3d: 1, type: 'seek', time: finite('seek: time', time) }),
    setSpeed(speed) {
      if (finite('setSpeed: speed', speed) < 0) throw new RangeError(`connectScene.setSpeed: speed must be >= 0, got ${speed}`);
      send({ of3d: 1, type: 'speed', speed });
    },
    setView(view) {
      if (!VIEWS.includes(view)) throw new RangeError(`connectScene.setView: view must be one of ${VIEWS.join(', ')}, got ${String(view)}`);
      send({ of3d: 1, type: 'view', view });
    },
    setHeat(heat) {
      if (!HEATS.includes(heat)) throw new RangeError(`connectScene.setHeat: heat must be null, 'congestion' or 'utilisation', got ${String(heat)}`);
      send({ of3d: 1, type: 'heat', heat });
    },
    select(id) {
      if (id !== null && !(Number.isInteger(id) && id >= 0)) throw new RangeError(`connectScene.select: id must be a load id (a whole number >= 0) or null, got ${String(id)}`);
      send({ of3d: 1, type: 'select', id });
    },
    showControls(show) {
      if (typeof show !== 'boolean') throw new TypeError(`connectScene.showControls: show must be true or false, got ${String(show)}`);
      send({ of3d: 1, type: 'controls', show });
    },
    render(time) {
      const id = nextId++;
      if (closed) return Promise.reject(new Error('openflow3d: scene disconnected'));
      if (typeof time !== 'number' || !Number.isFinite(time)) return Promise.reject(new RangeError(`connectScene.render: time must be a finite number, got ${String(time)}`));
      return new Promise<void>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ of3d: 1, type: 'render', time, id });
      });
    },
    onFrame(fn, ms = 250) {
      if (typeof ms !== 'number' || !(ms > 0) || ms === Infinity) throw new RangeError(`connectScene.onFrame: ms must be a positive number, got ${String(ms)}`);
      frameFns.set(fn, { ms, last: -Infinity });
      // The scene sends at the smallest interval any subscriber asked for.
      const resubscribe = () => {
        const next = frameFns.size ? Math.min(...[...frameFns.values()].map((s) => s.ms)) : 0;
        if (next === interval) return;
        interval = next;
        // Before ready, the ready handler sends the subscription (once).
        if (isReady) post({ of3d: 1, type: 'subscribe', ms: interval });
      };
      resubscribe();
      return () => {
        if (frameFns.delete(fn)) resubscribe();
      };
    },
    onError(fn) {
      errorFns.add(fn);
      return () => errorFns.delete(fn);
    },
    disconnect() {
      if (closed) return;
      closed = true;
      window.removeEventListener('message', onMessage);
      iframe.removeEventListener?.('load', onLoad);
      frameFns.clear();
      errorFns.clear();
      readyFns.clear();
      const err = new Error('openflow3d: scene disconnected');
      for (const p of pending.values()) p.reject(err);
      pending.clear();
      queue.length = 0;
    },
  };
}
