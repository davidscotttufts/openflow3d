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
      kpis: info.kpis.map((k) => ({ name: k.name, value: k.value(sim) })),
      selected: view.selected?.id ?? null,
    });
  });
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
          view.seek(Number(m.time));
          break;
        case 'speed':
          view.speed = Number(m.speed);
          break;
        case 'view':
          view.setView(m.view);
          break;
        case 'heat':
          view.setHeat(m.heat);
          break;
        case 'select':
          view.select(m.id);
          break;
        case 'controls':
          document.body.classList.toggle('capture', !m.show);
          break;
        case 'subscribe':
          every = Math.max(0, Number(m.ms) || 0);
          last = 0;
          break;
        case 'render':
          await info.ready;
          if (view.playing) view.pause();
          view.renderAt(Number(m.time));
          post({ of3d: 1, type: 'rendered', id: m.id, time: view.sim.time });
          break;
      }
    } catch (err) {
      post({ of3d: 1, type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  };
  window.addEventListener('message', onMessage);
  Promise.resolve(info.ready).then(() => post({ of3d: 1, type: 'ready', title: info.title, duration: info.duration, kpis: info.kpis.map((k) => k.name) }));
  return () => {
    offFrame();
    window.removeEventListener('message', onMessage);
  };
}
