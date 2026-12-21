// Stand-ins for a <video> element and RTCPeerConnection, for the cameras
// live-video tests in Node (no browser media here).

export class FakeVideo {
  currentTime = 0;
  readyState = 0;
  videoWidth = 0;
  videoHeight = 0;
  paused = true;
  playbackRate = 1;
  duration = Number.NaN;
  loop = false;
  muted = false;
  playsInline = false;
  autoplay = false;
  crossOrigin: string | null = null;
  src = '';
  srcObject: unknown = null;
  error: { code: number } | null = null;
  plays = 0;
  canPlay = '';
  private ls = new Map<string, Set<() => void>>();
  addEventListener(ev: string, fn: () => void) {
    (this.ls.get(ev) ?? this.ls.set(ev, new Set()).get(ev)!).add(fn);
  }
  removeEventListener(ev: string, fn: () => void) {
    this.ls.get(ev)?.delete(fn);
  }
  emit(ev: string) {
    for (const f of [...(this.ls.get(ev) ?? [])]) f();
  }
  listeners(ev: string) {
    return this.ls.get(ev)?.size ?? 0;
  }
  play() {
    this.plays++;
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  load() {}
  removeAttribute(name: string) {
    if (name === 'src') this.src = '';
  }
  canPlayType() {
    return this.canPlay;
  }
  /** The decoder has a new frame at `t` seconds. */
  frameAt(t: number, w = 640, h = 360) {
    this.readyState = 4;
    this.videoWidth = w;
    this.videoHeight = h;
    this.currentTime = t;
  }
}

export class FakePeer {
  static last: FakePeer | null = null;
  static all: FakePeer[] = [];
  transceivers: { kind: string; init: unknown }[] = [];
  local: { type: string; sdp: string } | null = null;
  remote: { type: string; sdp: string } | null = null;
  iceGatheringState = 'complete';
  connectionState = 'new';
  closed = false;
  ontrack: ((e: unknown) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  constructor(readonly config: unknown) {
    FakePeer.last = this;
    FakePeer.all.push(this);
  }
  addTransceiver(kind: string, init: unknown) {
    this.transceivers.push({ kind, init });
  }
  async createOffer() {
    return { type: 'offer', sdp: 'v=0\r\no=- 7 2 IN IP4 127.0.0.1\r\ns=-\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\n' };
  }
  async setLocalDescription(d: { type: string; sdp: string }) {
    this.local = d;
  }
  get localDescription() {
    return this.local;
  }
  async setRemoteDescription(d: { type: string; sdp: string }) {
    this.remote = d;
  }
  addEventListener() {}
  removeEventListener() {}
  close() {
    this.closed = true;
  }
  /** The gateway's video track arrives. */
  track(stream: unknown) {
    this.ontrack?.({ streams: [stream], track: {} });
  }
  setConnection(s: string) {
    this.connectionState = s;
    this.onconnectionstatechange?.();
  }
}

/** Timers a test moves by hand. */
export class ManualTimers {
  t = 0;
  wallBase = Date.parse('2026-12-01T08:00:00Z');
  private ticks: { every: number; next: number; fn: () => void; dead: boolean }[] = [];
  private frames: (() => void)[] = [];
  now = () => this.t;
  wall = () => this.wallBase + this.t;
  every = (ms: number, fn: () => void) => {
    const tk = { every: ms, next: this.t + ms, fn, dead: false };
    this.ticks.push(tk);
    return () => void (tk.dead = true);
  };
  frame = (cb: () => void) => void this.frames.push(cb);
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      const due = this.ticks.filter((k) => !k.dead && k.next <= end).sort((a, b) => a.next - b.next)[0];
      if (!due) break;
      this.t = due.next;
      due.next += due.every;
      due.fn();
    }
    this.t = end;
    const f = this.frames.splice(0);
    for (const cb of f) cb();
  }
}
