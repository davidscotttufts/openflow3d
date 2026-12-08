import type { HeatKind } from '../core/monitor.js';
import { type HostMessage, type KpiValue, type SceneMessage, isOf3dMessage } from './protocol.js';

export interface SceneFrame {
  time: number;
  playing: boolean;
  speed: number;
  kpis: KpiValue[];
  selected: number | null;
}

export interface SceneConnection {
  /** Resolves with the scene's title, duration and KPI names once it has started. */
  ready: Promise<{ title: string; duration: number; kpis: string[] }>;
  play(): void;
  pause(): void;
  seek(time: number): void;
  setSpeed(speed: number): void;
  setView(view: 'orbit' | 'plan' | 'ride'): void;
  setHeat(heat: HeatKind | null): void;
  select(id: number | null): void;
  /** Show or hide the scene's own controls. */
  showControls(show: boolean): void;
  /** Draw exactly `time`; resolves when the frame is drawn, rejects if the scene reports an error for it or on disconnect. */
  render(time: number): Promise<void>;
  /** Frame updates (time, KPIs), at most every `ms`. Returns an unsubscribe function. */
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
  const frameFns = new Set<(f: SceneFrame) => void>();
  const errorFns = new Set<(m: string) => void>();
  const pending = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
  let nextId = 1;
  let interval = 0;
  let resolveReady!: (v: { title: string; duration: number; kpis: string[] }) => void;
  const ready = new Promise<{ title: string; duration: number; kpis: string[] }>((r) => (resolveReady = r));
  let isReady = false;
  let closed = false;
  const queue: HostMessage[] = [];

  const send = (m: HostMessage) => {
    if (!isReady) {
      queue.push(m);
      return;
    }
    // Opaque-origin (sandboxed) frames need '*'; the content is the host's own page.
    iframe.contentWindow?.postMessage(m, '*');
  };
  const onMessage = (e: MessageEvent) => {
    if (e.source !== iframe.contentWindow || !isOf3dMessage(e.data)) return;
    const m = e.data as SceneMessage;
    switch (m.type) {
      case 'ready':
        if (isReady) break; // a repeat, in answer to a later hello
        isReady = true;
        resolveReady({ title: m.title, duration: m.duration, kpis: m.kpis });
        for (const q of queue.splice(0)) send(q);
        if (interval) send({ of3d: 1, type: 'subscribe', ms: interval });
        break;
      case 'frame':
        for (const f of frameFns) f(m);
        break;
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
    if (!closed && !isReady) iframe.contentWindow?.postMessage({ of3d: 1, type: 'hello' } satisfies HostMessage, '*');
  };
  hello();
  iframe.addEventListener?.('load', hello);

  return {
    ready,
    play: () => send({ of3d: 1, type: 'play' }),
    pause: () => send({ of3d: 1, type: 'pause' }),
    seek: (time) => send({ of3d: 1, type: 'seek', time }),
    setSpeed: (speed) => send({ of3d: 1, type: 'speed', speed }),
    setView: (view) => send({ of3d: 1, type: 'view', view }),
    setHeat: (heat) => send({ of3d: 1, type: 'heat', heat }),
    select: (id) => send({ of3d: 1, type: 'select', id }),
    showControls: (show) => send({ of3d: 1, type: 'controls', show }),
    render(time) {
      const id = nextId++;
      if (closed) return Promise.reject(new Error('openflow3d: scene disconnected'));
      return new Promise<void>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ of3d: 1, type: 'render', time, id });
      });
    },
    onFrame(fn, ms = 250) {
      frameFns.add(fn);
      interval = interval ? Math.min(interval, ms) : ms;
      send({ of3d: 1, type: 'subscribe', ms: interval });
      return () => {
        frameFns.delete(fn);
        if (!frameFns.size) {
          interval = 0;
          send({ of3d: 1, type: 'subscribe', ms: 0 });
        }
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
      iframe.removeEventListener?.('load', hello);
      frameFns.clear();
      errorFns.clear();
      const err = new Error('openflow3d: scene disconnected');
      for (const p of pending.values()) p.reject(err);
      pending.clear();
      queue.length = 0;
    },
  };
}
