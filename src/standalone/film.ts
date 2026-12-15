// A built page's cinema script: puts it on the view, installs the render
// contract through it, and adds the Camera control (Film or Free) to the bar.
import type { FlowView } from '../three/view.js';
import type { RenderHookOptions } from '../three/render-hook.js';
import { applyCinemaScript } from '../cinema/apply.js';
import { el } from './mount.js';
import type { SceneData } from './scene-data.js';

/** Put `data.cinema` on the view. Returns a function that adds its camera control to the toolbar. */
export function showFilm(data: SceneData, view: FlowView, o: { capture: boolean; hook: RenderHookOptions }): (bar: HTMLElement) => void {
  const { cinema } = applyCinemaScript(view, data.cinema!, { scenario: data.scenario, capture: o.capture });
  cinema.installRenderHook(o.hook);
  (globalThis as unknown as { cinema: typeof cinema }).cinema = cinema;
  return (bar) => {
    if (!cinema.path) return;
    const t = view.strings;
    const g = el('span', { class: 'group', role: 'group', 'aria-label': t.cameraGroup });
    const film = el('button', { type: 'button' }, t.cameraFilm);
    const free = el('button', { type: 'button' }, t.cameraFree);
    const sync = () => {
      film.classList.toggle('on', cinema.directing);
      free.classList.toggle('on', !cinema.directing);
      film.setAttribute('aria-pressed', String(cinema.directing));
      free.setAttribute('aria-pressed', String(!cinema.directing));
    };
    film.onclick = () => ((cinema.directing = true), sync());
    free.onclick = () => ((cinema.directing = false), sync());
    cinema.onYield(sync);
    sync();
    g.append(el('span', { class: 'label' }, t.cameraGroup), film, free);
    bar.append(g);
    // The extra group can wrap the bar on to a second line: keep the figures under it.
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => {
        const kpis = document.getElementById('kpis');
        if (kpis) kpis.style.top = `${Math.max(70, bar.getBoundingClientRect().bottom + 8)}px`;
      }).observe(bar);
    }
  };
}
