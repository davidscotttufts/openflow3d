// A built page's cinema script: puts it on the view, installs the render
// contract through it, and adds the Camera control (Film or Free) to the bar.
import type { FlowView } from '../three/view.js';
import type { RenderHookOptions } from '../three/render-hook.js';
import { type AppliedScript, applyCinemaScript } from '../cinema/apply.js';
import { type CinemaAssets, loadCinemaAssets } from '../cinema/assets.js';
import type { DockLoaderOptions } from '../cinema/loader.js';
import { playEdit } from '../cinema/playback.js';
import { needsAssets } from '../cinema/script.js';
import { el } from './mount.js';
import type { SceneData } from './scene-data.js';

/** Put `data.cinema` on the view, once its models and pictures are read. Returns a function that adds its camera control to the toolbar. */
export function showFilm(data: SceneData, view: FlowView, o: { capture: boolean; hook: RenderHookOptions; ready: Promise<unknown>; build?: DockLoaderOptions['build'] }): (bar: HTMLElement) => void {
  const script = data.cinema!;
  let film: AppliedScript | null = null;
  let bar: HTMLElement | null = null;
  const apply = (assets: CinemaAssets | null) => {
    film = applyCinemaScript(view, script, { scenario: data.scenario, build: o.build, capture: o.capture, assets });
    const { cinema, edit } = film;
    cinema.installRenderHook(o.hook);
    Object.assign(globalThis, { cinema, filmEdit: edit });
    if (edit && !o.capture) playEdit(view, edit, { on: () => cinema.directing });
    if (bar) controls(bar, film);
  };
  // A film with files waits for them, with the scene hidden: it would show in the wrong clothes first.
  if (needsAssets(script) || Object.keys(data.models ?? {}).length) {
    const play = view.playing;
    view.pause();
    const box = document.getElementById('view')!;
    box.style.visibility = 'hidden';
    const files = new Map<string, ArrayBuffer>();
    const file = (name: string) => {
      let b = files.get(name);
      const b64 = data.files?.[`film:${name}`];
      if (!b && b64) files.set(name, (b = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer));
      return b ?? name;
    };
    void o.ready
      .then(() => loadCinemaAssets(script, { file, meshopt: !!data.meshopt }))
      .catch((e) => (console.error('openflow3d: the film\'s files failed to load; built-in shapes stand in', e), null))
      .then((assets) => {
        apply(assets);
        box.style.visibility = '';
        if (play) view.play();
      })
      .catch((e) => console.error('openflow3d: the film failed to start', e));
  } else apply(null);
  return (to) => {
    bar = to;
    if (film) controls(to, film);
  };
}

/** The camera control, and the credits of the models in use. */
function controls(bar: HTMLElement, { cinema, credits }: AppliedScript): void {
  const view = cinema.view;
  if (credits.length) {
    const box = el('details', { id: 'credits' });
    box.append(el('summary', {}, view.strings.modelCredits), ...[...new Set(credits.map((c) => c.credit))].map((c) => el('p', {}, c)));
    document.body.append(box);
  }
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
}
