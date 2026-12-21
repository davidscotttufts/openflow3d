// Two viewers of one simulation, sharing their state over a BroadcastChannel
// (openflow3d/share). This page shows two frames; each frame is a viewer
// (this page again, with ?viewer=<name>). Open the page in another tab, or
// share.html?viewer=Cleo on its own, to add more viewers to the same room.
// Serve it over http: frames of a file:// page may not share a channel.
import { scenarioDigest, scenarioTimeline } from '../../src/core/index.js';
import { ShareSession, attachView, broadcastChannelTransport } from '../../src/share/index.js';
import { FlowView, formatDuration } from '../../src/three/index.js';
import { goodsToPersonSpec } from '../scenarios/goods-to-person.js';

const q = new URLSearchParams(location.search);
const viewer = q.get('viewer');
const room = q.get('room') ?? 'example-room';

if (!viewer) {
  // The host page: two viewers side by side.
  document.body.className = 'host';
  for (const name of ['Ana', 'Ben']) {
    const f = document.createElement('iframe');
    f.title = `Viewer ${name}`;
    f.src = `${location.pathname}?viewer=${encodeURIComponent(name)}&room=${encodeURIComponent(room)}`;
    document.body.append(f);
  }
} else {
  document.body.innerHTML = `
<div id="view"></div>
<div id="bar" class="panel">
  <div class="group"><button id="play">Play</button><span id="clock">00:00:00</span><input id="seek" type="range" min="0" max="3600" step="1" value="0" aria-label="Time"></div>
  <div class="group"><select id="speed" aria-label="Speed"><option>1</option><option selected>10</option><option>50</option></select></div>
  <div class="group"><button data-heat="">No heat</button><button data-heat="utilisation">Heat</button></div>
  <div class="group"><button id="present">Present</button><button id="stop">Stop presenting</button><button id="lock">Lock</button><button id="follow">Follow the presenter</button><button id="bring">Bring everyone here</button></div>
</div>
<div id="people" class="panel"><h3>Watching</h3><ul id="list"></ul></div>
<div id="status" class="panel"></div>`;
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

  // Everyone builds the same run from the same scenario and seed: only the shared state travels.
  const spec = goodsToPersonSpec();
  const view = new FlowView({ container: $('view'), source: scenarioTimeline(spec), speed: 10, autoplay: false });
  const session = new ShareSession({ transport: broadcastChannelTransport(room), scenario: scenarioDigest(spec), name: viewer, start: { speed: 10 } });
  attachView(session, view);
  session.on('refused', ({ message }) => ($('status').textContent = message));

  $('play').onclick = () => (session.clock.playing ? session.pause() : session.play());
  ($('seek') as HTMLInputElement).onchange = (e) => session.seek(Number((e.target as HTMLInputElement).value));
  ($('speed') as HTMLSelectElement).onchange = (e) => session.setSpeed(Number((e.target as HTMLSelectElement).value));
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-heat]')) b.onclick = () => view.setHeat((b.dataset.heat || null) as 'utilisation' | null);
  $('present').onclick = () => session.present();
  $('stop').onclick = () => session.stopPresenting();
  $('lock').onclick = () => session.setLocked(!session.locked);
  $('follow').onclick = () => session.follow();
  $('bring').onclick = () => session.bringEveryoneHere();

  const draw = () => {
    const c = session.clock;
    $('clock').textContent = formatDuration(c.time);
    $('play').textContent = c.playing ? 'Pause' : 'Play';
    ($('seek') as HTMLInputElement).value = String(Math.round(c.time));
    const presenting = session.mode === 'present';
    for (const id of ['play', 'seek', 'speed']) ($(id) as HTMLButtonElement).disabled = !session.canControl;
    ($('present') as HTMLButtonElement).disabled = session.isPresenter || !session.canPresent;
    $('present').title = session.canPresent ? '' : 'The presenter has locked the room';
    ($('lock') as HTMLButtonElement).disabled = !session.isPresenter;
    $('lock').textContent = session.locked ? 'Unlock' : 'Lock';
    ($('stop') as HTMLButtonElement).disabled = !session.isPresenter;
    ($('follow') as HTMLButtonElement).disabled = !presenting || session.isPresenter || session.following;
    ($('bring') as HTMLButtonElement).disabled = !session.canControl;
    const list = $('list');
    list.replaceChildren(
      ...session.peers.map((p) => {
        const li = document.createElement('li');
        const dot = document.createElement('i');
        dot.style.background = p.color;
        li.append(dot, `${p.name}${p.self ? ' (you)' : ''}${p.presenter ? ', presenting' : ''}${p.keeper ? ', keeps the clock' : ''}`);
        return li;
      }),
    );
    $('status').textContent = (session.locked ? (session.isPresenter ? 'Locked: only you can change the time or hand over. ' : 'Locked by the presenter. ') : '') + (presenting
      ? session.isPresenter
        ? 'You are presenting: everyone sees your view.'
        : session.following
          ? 'Following the presenter. Drag the view to look around on your own.'
          : 'Looking around on your own; the clock is still shared.'
      : 'Free: everyone looks around on their own, on one clock.');
  };
  setInterval(draw, 250);
  draw();
  (globalThis as unknown as { session: ShareSession; view: FlowView }).session = session;
  (globalThis as unknown as { view: FlowView }).view = view;
}
