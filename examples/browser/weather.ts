// Rain by day and lamps at night (openflow3d/cinema, experimental): the
// invented distribution centre in the open under the film sky, with the hour,
// rain and cloud set from the panel and pole lamps round the plant (sky.lamps).
// The cinema is attached again on each change; the simulation keeps running.
// `npm run demo` builds it into site/weather.html.
import { scenarioTimeline } from '../../src/core/index.js';
import { type Cinema, type EnvironmentSpec, attachCinema } from '../../src/cinema/index.js';
import { FlowView } from '../../src/three/index.js';
import dc from '../scenarios/distribution-centre.json';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const view = new FlowView({ container: $('view'), source: scenarioTimeline(dc), speed: 2, lighting: 'daylight' });
view.setCamera({ x: -18, y: 16, z: 42 }, { x: 14, y: 0, z: 8 });
Object.assign(globalThis, { view });

const presets: [string, number, number, number, boolean][] = [
  ['Clear midday', 13, 0, 0.1, true],
  ['Rain by day', 14, 0.8, 0.85, true],
  ['Dusk', 20.5, 0, 0.3, true],
  ['Night, lamps on', 23, 0, 0.2, true],
  ['Rainy night', 23.5, 0.7, 0.8, true],
  ['Night, no lamps', 23, 0, 0.2, false],
];
const input = (id: string) => $<HTMLInputElement>(id);
let cinema: Cinema | null = null;

function spec(): EnvironmentSpec {
  const s: EnvironmentSpec = { hour: Number(input('hour').value), seed: 3, weather: { rain: Number(input('rain').value), cloud: Number(input('cloud').value) } };
  if (input('lamps').checked) s.lamps = { spacing: 18, height: 8, lights: 8 };
  return s;
}
const hh = (h: number) => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;

function apply(): void {
  cinema?.dispose();
  const sky = spec();
  cinema = attachCinema(view, { sky, captions: false });
  $('hour-out').textContent = hh(Number(input('hour').value));
  $('rain-out').textContent = `${Math.round(Number(input('rain').value) * 100)}%`;
  $('cloud-out').textContent = `${Math.round(Number(input('cloud').value) * 100)}%`;
  $('spec').textContent = `"sky": ${JSON.stringify(sky)}`;
  if (!view.playing) view.renderAt(view.time);
  setTimeout(say, 200);
}
function say(): void {
  const s = cinema?.skyState;
  if (!s) return;
  const sun = (s.sun.elevation * 180) / Math.PI;
  const lamps = !input('lamps').checked ? 'no lamps' : (s.lamps ?? 0) > 0.5 ? 'lamps lit' : (s.lamps ?? 0) > 0 ? 'lamps coming on' : 'lamps standing unlit by day';
  const text = `${hh(s.hour)}: the sun ${sun >= 0 ? `${Math.round(sun)}° up` : `${Math.round(-sun)}° below the horizon`}, ${s.weather.rain > 0.05 ? 'raining' : 'dry'}, ${lamps}.`;
  if ($('state').textContent !== text) $('state').textContent = text;
}

for (const [name, hour, rain, cloud, lamps] of presets) {
  const b = Object.assign(document.createElement('button'), { type: 'button', textContent: name });
  b.setAttribute('aria-pressed', 'false');
  b.onclick = () => {
    input('hour').value = String(hour);
    input('rain').value = String(rain);
    input('cloud').value = String(cloud);
    input('lamps').checked = lamps;
    for (const o of $('presets').querySelectorAll('button')) o.setAttribute('aria-pressed', String(o === b));
    apply();
  };
  $('presets').append(b);
}
let pending: ReturnType<typeof setTimeout> | undefined;
for (const id of ['hour', 'rain', 'cloud', 'lamps'])
  input(id).addEventListener('input', () => {
    for (const o of $('presets').querySelectorAll('button')) o.setAttribute('aria-pressed', 'false');
    clearTimeout(pending);
    pending = setTimeout(apply, 120);
  });
setInterval(say, 1000);
($('presets').children[1] as HTMLButtonElement).click();
