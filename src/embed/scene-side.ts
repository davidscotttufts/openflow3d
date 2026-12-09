import type { KpiDef } from '../core/export.js';
import type { FlowView } from '../three/view.js';
import { type HostMessage, type SceneMessage, isOf3dMessage } from './protocol.js';

/**
 * Answer a host's messages inside an embedded scene (the scene side of
 * `connectScene`). Does nothing when the page is not in a frame.
 */
export function serveEmbed(view: FlowView, info: { title: string; duration: number; kpis: KpiDef[]; ready?: Promise<unknown> }): () => void {
  const parent = window.parent;
  if (!parent || parent === window) return () => {};
  const post = (m: SceneMessage) => parent.postMessage(m, '*');
  let every = 0;
  let last = 0;
  const offFrame = view.on('frame', () => {
    if (!every) return;
    const now = performance.now();
    if (now - last < every) return;
    last = now;
    const sim = view.sim;
    post({
      of3d: 1,
      type: 'frame',
      time: sim.time,
      playing: view.playing,
      speed: view.speed,
      kpis: info.kpis.map((k) => {
        const value = kpiValue(k, sim);
        return k.unit ? { name: k.name, value, unit: k.unit } : { name: k.name, value };
      }),
      selected: view.selected?.id ?? null,
    });
  });
  /** A KPI's value, or NaN when it throws: the scene plays on and the host gets one `error` per KPI. */
  const failed = new Set<string>();
  const kpiValue = (k: KpiDef, sim: FlowView['sim']): number => {
    try {
      return k.value(sim);
    } catch (err) {
      if (!failed.has(k.name)) {
        failed.add(k.name);
        console.error(`openflow3d: KPI "${k.name}" failed`, err);
        post({ of3d: 1, type: 'error', message: `KPI "${k.name}" failed: ${err instanceof Error ? err.message : String(err)}` });
      }
      return Number.NaN;
    }
  };
  let isReady = false;
  const session = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const announce = () => post({ of3d: 1, type: 'ready', title: info.title, duration: info.duration, kpis: info.kpis.map((k) => k.name), session });
  /** A time from the host: finite, clamped to [0, duration]. */
  const timeOf = (v: unknown): number => {
    const t = typeof v === 'number' ? v : Number.NaN;
    if (!Number.isFinite(t)) throw new RangeError(`openflow3d: time must be a finite number of seconds, got ${String(v)}`);
    return Math.min(Math.max(0, t), info.duration);
  };
  /** A value from a message, for an error: strings quoted, objects by kind. */
  const shown = (v: unknown): string => (typeof v === 'string' ? JSON.stringify(v) : v === null ? 'null' : typeof v === 'object' ? (Array.isArray(v) ? 'a list' : 'an object') : String(v));
  const onMessage = async (e: MessageEvent) => {
    if (e.source !== parent || !isOf3dMessage(e.data)) return;
    const m = e.data as HostMessage;
    try {
      switch (m.type) {
        case 'play':
          view.play();
          break;
        case 'pause':
          view.pause();
          break;
        case 'seek':
          view.seek(timeOf(m.time));
          break;
        case 'speed':
          // No coercion: "7" is as wrong here as it is for seek.
          if (typeof m.speed !== 'number' || !Number.isFinite(m.speed) || m.speed < 0)
            throw new RangeError(`openflow3d: speed must be a finite number >= 0, got ${shown(m.speed)}`);
          view.speed = m.speed;
          break;
        case 'view':
          view.setView(m.view);
          break;
        case 'heat':
          view.setHeat(m.heat);
          break;
        case 'select':
          if (m.id !== null && !(Number.isInteger(m.id) && m.id >= 0))
            throw new RangeError(`openflow3d: select needs a load id (a whole number >= 0) or null, got ${shown(m.id)}`);
          view.select(m.id);
          break;
        case 'controls':
          if (typeof m.show !== 'boolean') throw new TypeError(`openflow3d: controls needs show: true or false, got ${shown(m.show)}`);
          document.body.classList.toggle('capture', !m.show);
          break;
        case 'subscribe':
          if (typeof m.ms !== 'number' || !(m.ms >= 0) || m.ms === Infinity)
            throw new RangeError(`openflow3d: subscribe needs ms, a finite number >= 0 (0 stops frames), got ${shown(m.ms)}`);
          every = m.ms;
          last = 0;
          break;
        case 'render': {
          if (!(Number.isInteger(m.id) && m.id >= 0)) throw new RangeError(`openflow3d: render needs id, a whole number >= 0 to match the answer, got ${shown(m.id)}`);
          const t = timeOf(m.time);
          await info.ready;
          if (view.playing) view.pause();
          view.renderAt(t);
          post({ of3d: 1, type: 'rendered', id: m.id, time: view.sim.time });
          break;
        }
        case 'hello':
          if (isReady) announce();
          break;
        default:
          throw new Error(`openflow3d: unknown message type ${JSON.stringify((m as { type: string }).type)}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      post(m.type === 'render' && typeof m.id === 'number' ? { of3d: 1, type: 'error', message, id: m.id } : { of3d: 1, type: 'error', message });
    }
  };
  window.addEventListener('message', onMessage);
  Promise.resolve(info.ready).then(() => {
    isReady = true;
    announce();
  });
  return () => {
    offFrame();
    window.removeEventListener('message', onMessage);
  };
}
