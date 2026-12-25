# Watching together (shared viewing)

`openflow3d/share` lets several people watch one simulation at the same time, each in their own browser: a presenter shows the others round, or everyone looks around on their own while the clock stays shared. **Experimental (v1.x).**

A run is deterministic: the same scenario and seed give the same run on every machine. So the viewers never send each other where the loads are. Each viewer runs the simulation itself, and only the shared state travels:

- the scenario, by its digest (a viewer with another scenario is refused);
- the clock: time, playing or paused, speed;
- who presents, and the presenter's camera, view mode, selected or followed load or rider, heat map and labels;
- each viewer's name, colour and the point they are looking at.

A message is usually a few hundred bytes (at most about 1.2 KB), and a room of viewers sends a few messages a second. A presenter moving the camera sends about 17 a second in a room of 32, within the 20 a second every viewer and the relay allow one sender.

## Two sessions in one program

`ShareSession` is one viewer. It draws nothing: it keeps the clock, the presenter and the look in step, and tells you what to show. This example links two sessions in memory and runs headless in Node:

```ts run
import { scenarioDigest } from 'openflow3d';
import { ShareSession, callbackTransport, type CallbackTransport } from 'openflow3d/share';

const scenario = { version: 1, title: 'Shared viewing example', nodes: [] };
const digest = scenarioDigest(scenario);

// An in-memory network: what one viewer sends reaches the others 5 ms later.
const viewers: CallbackTransport[] = [];
const link = (): CallbackTransport => {
  const t: CallbackTransport = callbackTransport((text) => {
    for (const other of viewers) if (other !== t) setTimeout(() => other.receive(text), 5);
  });
  viewers.push(t);
  return t;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const ana = new ShareSession({ transport: link(), scenario: digest, name: 'Ana', heartbeatMs: 50, start: { time: 300, speed: 10 } });
await sleep(150); // Ana is alone: she keeps the clock
ana.present();
ana.play();
ana.setLook({ view: 'plan', camera: { position: [0, 60, 0], target: [12, 0, 4], zoom: 1.5 }, heat: 'utilisation' });
await sleep(300);

// Ben joins late: he gets the room, the clock and Ana's view.
const ben = new ShareSession({ transport: link(), scenario: digest, name: 'Ben', heartbeatMs: 50 });
await sleep(300);
const gap = Math.abs(ben.time() - ana.time());
console.log(`presenter: ${ben.peers.find((p) => p.presenter)?.name}, gap ${(gap * 1000).toFixed(1)} ms of simulated time`);
if (ben.presenter !== ana.id || !ben.clock.playing || ben.look.heat !== 'utilisation' || gap > 0.1) throw new Error('not in step');
if (ben.play() !== false) throw new Error('only the presenter controls the clock');

// A view that is still at 0 s (the shared clock is past 300 s) is told to jump to the shared time.
const fix = ben.correction(0);
if (fix.action !== 'seek' || Math.abs(fix.target - ana.time()) > 0.1) throw new Error('late joiner should seek');
ana.close();
ben.close();
```

## In the browser

`attachView(session, view)` connects a session to a `FlowView`: the view plays, pauses, seeks and changes speed with the shared clock, glides to the presenter's camera while following, and shows the other viewers as small markers in their colours where they are looking.

<!-- ts-prelude
import type { ScenarioSpec } from 'openflow3d';
import { relayTransport } from 'openflow3d/share';
declare const scenario: ScenarioSpec;
declare const container: HTMLElement;
declare const playButton: HTMLButtonElement, presentButton: HTMLButtonElement, followButton: HTMLButtonElement, bringButton: HTMLButtonElement;
declare const slider: HTMLInputElement;
declare const room: string, token: string;
-->

```ts
import { scenarioDigest, scenarioTimeline } from 'openflow3d';
import { FlowView } from 'openflow3d/three';
import { ShareSession, attachView, broadcastChannelTransport } from 'openflow3d/share';

const view = new FlowView({ container, source: scenarioTimeline(scenario), autoplay: false });
const session = new ShareSession({ transport: broadcastChannelTransport('design-review'), scenario: scenarioDigest(scenario), name: 'Ana' });
attachView(session, view);

playButton.onclick = () => (session.clock.playing ? session.pause() : session.play());
slider.onchange = () => session.seek(Number(slider.value));
presentButton.onclick = () => session.present();
followButton.onclick = () => session.follow();
bringButton.onclick = () => session.bringEveryoneHere();
```

Use a `Timeline` source (`scenarioTimeline`), so a viewer can seek backward as well as forward. Drive the clock through the session (`play`, `pause`, `seek`, `setSpeed`, 0 to 100000; at 0 the clock stays still while it is playing, as a view at speed 0 does); `attachView` also turns the view's own play, pause and speed changes into shared commands. A seek made on the view alone is undone by the shared clock.

`examples/browser/share.html` opens the same scene in two frames that share their state over a `BroadcastChannel`; open it again in another tab, or `share.html?viewer=Cleo` on its own, for a third viewer. Serve it over http (the docs site has it as `share.html`).

## Presenter mode and free mode

- **Free** (the default): everyone controls the shared clock, and everyone looks around on their own. `bringEveryoneHere()` moves everyone's view to yours once.
- **Presenter**: `present()` makes you the presenter (taking over from anyone presenting). Everyone follows your camera, view, selection, heat map and labels, and only you control the clock; the others' `play()` and so on return `false`. A follower who moves the camera by hand stops following and looks around on their own, on the same clock; `follow()` goes back. `bringEveryoneHere()` makes everyone follow again. `handOver(id)` passes presenting on; `stopPresenting()` goes back to free mode. If the presenter leaves, the room goes back to free mode.
- **Presenter lock**: `present({ locked: true })`, or `setLocked(true)` while presenting, stops anyone else from taking over or ending the presentation. As always in presenter mode, only the presenter changes the time, play and pause, and speed. Everyone else's `present()`, `stopPresenting()` and clock calls return `false`, and `session.locked` and `canPresent` say why, so a page can grey its buttons out. Messages sent anyway (an old or modified client) are dropped and counted as `notAllowed`. How far that holds against someone who means harm depends on the transport: see [Who can do what](#who-can-do-what). The presenter can still hand over (the lock goes with it) or unlock. If the presenter leaves, the room is free and unlocked again. The viewer that opens a room can ask for this from the start: `new ShareSession({ ..., present: { locked: true } })` presents, locked, as soon as it has joined, unless someone else already holds a lock.

`session.peers` lists who is there: name, colour, whether they present, keep the clock or follow, and where they look. Listen with `session.on('peers' | 'room' | 'clock' | 'look' | 'refused' | 'drop', fn)`.

## How the clock stays shared

One viewer keeps the clock: the presenter, or in free mode the viewer with the smallest id. The keeper sends the clock every heartbeat (1 s) and at once on every change. Only the keeper's clock is taken: a clock from anyone else is dropped. Everyone else measures how far their clock is from the keeper's with a ping and its answer (every heartbeat until four are measured, then every eight heartbeats), keeping the measurement with the shortest round trip, so machines whose clocks are hours apart, on a network with tens of milliseconds of latency, agree on the shared time to within a few milliseconds (half any difference between the two directions' latency remains).

- **Changes from others** go to the keeper as commands and take effect in the order it receives them, so everyone ends on the same clock, even when two people press buttons at once. The viewer who pressed sees the change at once; if the keeper never answers, the keeper's clock wins after two heartbeats.
- **Late joiners** listen for two heartbeats before they could keep the clock themselves, so they take the room's clock instead of starting their own, and `correction` tells them to seek to the shared time. The others don't count a newcomer as a possible keeper until it has joined (two heartbeats, or its first clock), so a newcomer whose id sorts first takes the clock over from where the room is.
- **Drift.** A view whose playback runs a little fast or slow (a busy machine, a slow frame) is steered back by playing up to 20% faster or slower, so the gap closes in about a second with no jump. The tolerance is stated in milliseconds of playback: within `toleranceMs` (100) a view counts as in step; beyond `seekBeyondMs` (1000), or while paused, it seeks. In the tests, a view that plays 4% fast settles about 40 ms from the shared clock and never seeks.
- **Keeper changes.** When the keeper leaves (or is not heard from for 3.5 heartbeats), the next takes over from the shared time as it stands, so the clock doesn't jump. A new keeper's clock is taken whatever its version; a keeper's own clocks go up by one version with each change.
- **Who presents** is last-writer-wins by a version number, with the larger id breaking a tie, among the changes the sender may make (see below). A version more than 1,000,000 ahead of the room's is refused.

These figures are the defaults (`heartbeatMs`, `timeoutMs`, `toleranceMs`, `seekBeyondMs`, `maxRateChange`, `lookMs`) and can be changed per session.

## Who can do what

Everyone in a room sees who is there and where they look. In free mode everyone may play, pause, seek and change speed, and start presenting. A session judges every change by its sender's id, the `from` of the message:

- In presenter mode only the presenter's room changes are taken (hand over, stop, lock, unlock). Anyone else may only take presenting over for themselves, and not while the room is locked.
- In free mode a viewer may start presenting only for themselves, not make someone else the presenter.
- Only the clock keeper's clock is taken: the presenter's in presenter mode, else the viewer with the smallest id that has joined. Others' commands go to the keeper, which ignores them in presenter mode.

The `by` field of a room message only orders changes; it proves nothing. What proves `from` is the transport:

- **Through the relay**, `from` is proved. Each viewer sends through its own event stream, and only it has that stream's token. In a room an id belongs to one stream: another stream that sends as it gets 409, and so does one that tries for 30 s after the stream ends, unless it is the same viewer reconnecting (`relayTransport` sends its last stream's token as `x-share-resume`). So a room member cannot send as the presenter, and the lock and the clock hold against them.
- **On a `BroadcastChannel` or your own channel (`callbackTransport`)**, nothing proves `from`: any code on the channel can send as the presenter and take the lock or the clock with one message. Use these among parties that trust each other (tabs of one page, say), or tie each connection to one id in your own server, as the relay does.

What the checks don't cover:

- Ids are first come, first served. Someone who joins with the presenter's id before the presenter does (or more than 30 s after the presenter left) has it. Keep the default random ids, or ones nobody can guess.
- A viewer that is still joining (its first two heartbeats) takes the first room it hears. A member who answers it at once with a made-up room (itself presenting, locked) can mislead that newcomer, though not the others, until the member leaves or the newcomer joins again.
- In free mode the keeper is whoever has the smallest id, so a hostile member can be the keeper and ignore others' commands. A presenter you trust, with the lock, keeps control in their hands.
- Every viewer answers a newcomer's hello once, and at most once a heartbeat for all newcomers. The keeper answers at most a fifth of `limits.maxPerSecond` pings a second, and one viewer's at most every half heartbeat. A member who keeps joining with new ids still costs the room a few messages a second.
- Whoever runs the relay sees every message.

## Transports

A transport carries text between the viewers of one room. Three come with the package; any object with `send(text)`, `onMessage(fn)` and `close()` will do.

| Transport | For |
|---|---|
| `broadcastChannelTransport(room)` | Tabs and frames of one browser on one origin |
| `callbackTransport(send)` | Any channel you already have: call `send` for each outgoing message, `receive(text)` with each incoming one. A WebSocket: `const t = callbackTransport((x) => ws.send(x)); ws.onmessage = (e) => t.receive(String(e.data));` |
| `relayTransport({ url, room })` | A room on an `openflow3d-share` relay (below): Server-Sent Events in, POST out, read with `fetch`, so it works in Node too. It reconnects by itself |

## The relay: `openflow3d-share`

```sh
npx -p openflow3d@latest openflow3d-share --port 8787
# http://127.0.0.1:8787
```

```ts
const transport = relayTransport({ url: 'http://127.0.0.1:8787', room: 'k3J9xQ2mVw7pL0aZ' });
```

The relay is a small Node server with no dependencies. It passes each message to the others in the same room and forgets it: it stores nothing and logs nothing but counts (`GET /health`). It checks every message the way a session does and drops bad, oversized and too-fast ones. A stream may only send as the one viewer it first sent as, and no other stream in the room may send as that viewer (see [Who can do what](#who-can-do-what)). It listens on `127.0.0.1` only, unless you say otherwise. `--help` lists its limits.

Anyone who can reach the relay and knows a room name can join that room, see who is there and, in free mode, control the clock. Make room names long and random (they may be up to 64 letters, digits, `-` and `_`), and give the link only to the people you want.

### Access token

To keep the relay to your own people, give it an access token. Every request except a browser's CORS preflight must then carry `Authorization: Bearer <token>`. A missing or wrong token gets 401 and is counted (`dropped.unauthorized` in `/health`, which needs the token too). The token is compared in constant time.

```sh
openssl rand -base64 32 > relay-token && chmod 600 relay-token
openflow3d-share --token-file relay-token
# or: OPENFLOW3D_SHARE_TOKEN="$(cat relay-token)" openflow3d-share
```

The token is never taken on the command line (`--token` is refused), because process lists show command lines to other users. It must be 16 to 1024 visible ASCII characters with no spaces. The relay warns if the token file can be read by other users. Viewers pass it to the transport:

```ts
const transport = relayTransport({ url: 'https://example.com/of3d', room, token });
```

`transport.error` says when the relay refused the token. The transport keeps retrying, every 10 s at most. A token in a web page can be read by whoever opens that page, so a shared token keeps out strangers, not the people you gave the page to. Rotate it by restarting the relay with a new one.

### Behind a real server

Keep the relay on `127.0.0.1` and let your web server add TLS and reach it. Turn off response buffering, so events go out as they happen, and allow long-lived responses.

nginx, with the relay at `https://example.com/of3d/` (started with `--base /of3d --allow-origin https://example.com`):

```text
location /of3d/ {
  proxy_pass http://127.0.0.1:8787;
  proxy_http_version 1.1;
  proxy_set_header Connection "";
  proxy_buffering off;
  proxy_read_timeout 1h;
  client_max_body_size 8k;
}
```

Caddy:

```text
example.com {
  reverse_proxy /of3d/* 127.0.0.1:8787 {
    flush_interval -1
  }
}
```

Run it under a process manager (systemd, a container) that restarts it; viewers reconnect on their own. One relay process handles a few hundred viewers easily (each message is passed on once per viewer in the room); for more, run several and give each room to one of them.

## Limits

A session accepts messages of at most 4096 bytes, 20 a second from one viewer (bursts of 40), and keeps track of at most 64 others (`SHARE_LIMITS`, the `limits` option). `maxMessageBytes` may be set as low as 512, but under about 1300 a look with a long rider can be refused. A ping or pong for someone else isn't counted against its sender's rate. Messages are checked field by field, as the embed protocol's are: unknown keys, `__proto__`, wrong types, numbers out of range, names with control characters and over-long text are refused. A refused message is dropped and counted in `session.stats.dropped` (`invalid`, `oversized`, `mismatch`, `rate`, `notAllowed`, `full`) and reported to `on('drop')`. Everyone in a room is trusted to control playback in free mode; see [Who can do what](#who-can-do-what) and [SECURITY.md](../SECURITY.md).
