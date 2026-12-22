import { describe, expect, it } from 'vitest';
import { ShareSession } from '../src/share/session.js';
import { callbackTransport } from '../src/share/transports.js';
import { SCENE_A, SCENE_B, World } from './helpers/share-net.js';

/** Largest gap between the viewers' shared times, simulated seconds. */
const spread = (...s: ShareSession[]) => {
  const t = s.map((x) => x.time());
  return Math.max(...t) - Math.min(...t);
};

describe('ShareSession: the shared clock', () => {
  it('a late joiner catches up: it learns the clock and is told to seek to the shared time', () => {
    const w = new World();
    const a = w.join('a', { start: { speed: 10 } });
    w.advance(3000); // alone: a keeps the clock
    expect(a.keeper).toBe('a');
    a.play();
    w.advance(5000);
    expect(a.time()).toBeCloseTo(50, 5);
    const b = w.join('b');
    w.advance(1500);
    expect(b.keeper).toBe('a'); // joined an existing room, did not start its own clock
    expect(b.clock.playing).toBe(true);
    expect(b.clock.speed).toBe(10);
    expect(Math.abs(b.time() - a.time())).toBeLessThan(10 * 0.005); // within 5 ms of playback
    const c = b.correction(0, 0.05); // a view still at 0 s
    expect(c.action).toBe('seek');
    expect(c.target).toBeCloseTo(a.time(), 1);
    a.close();
    b.close();
  });

  it('measures clock offsets: viewers on clocks hours apart, with 80 ms latency, agree within 2 ms of playback', () => {
    const w = new World();
    w.latency = (from, to) => (from === 'a' ? 30 : 50) + (to === 'c' ? 10 : 0); // not even symmetric
    const a = w.join('a', { start: { speed: 20, playing: true } });
    w.advance(2500);
    const b = w.join('b', { offset: 7_200_000 });
    const c = w.join('c', { offset: -123_456.7 });
    w.advance(5000);
    // Uneven latency leaves half the difference as error: (50-30)/2 = 10 ms; we allow 12 ms.
    expect(spread(a, b, c)).toBeLessThan(20 * 0.012);
    // Even latency: the error goes away.
    w.latency = 40;
    w.advance(10_000);
    expect(spread(a, b, c)).toBeLessThan(20 * 0.002);
    for (const s of [a, b, c]) s.close();
  });

  it('commands from others go through the keeper, and everyone ends on the same clock', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    const c = w.join('c');
    w.advance(3000);
    expect([a.keeper, b.keeper, c.keeper]).toEqual(['a', 'a', 'a']);
    expect(b.play()).toBe(true);
    expect(b.clock.playing).toBe(true); // shown at once, before the keeper answers
    w.advance(100);
    expect(a.clock.playing).toBe(true);
    expect(c.clock.playing).toBe(true);
    // Conflicting commands at the same instant: b seeks to 100, c to 200, and c pauses.
    b.seek(100);
    c.seek(200);
    c.pause();
    w.advance(500);
    const v = a.clock.version;
    expect(b.clock.version).toBe(v);
    expect(c.clock.version).toBe(v);
    expect(spread(a, b, c)).toBeLessThan(1e-6);
    // The keeper applied them in the order they came: b's seek, then c's seek and pause.
    expect(a.clock.playing).toBe(false);
    expect(a.time()).toBeCloseTo(200, 6);
    for (const s of [a, b, c]) s.close();
  });

  it('a command the keeper never answers is shown only until the next clock', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    w.advance(3000);
    w.lose = (from, _to, text) => from === 'b' && text.includes('"command"');
    b.seek(500);
    expect(b.time()).toBe(500);
    w.advance(2500); // the keeper's clock (still 0) wins
    expect(b.time()).toBe(0);
    expect(a.time()).toBe(0);
    a.close();
    b.close();
  });

  it('two viewers that start alone at once end on one clock (the keeper\'s: the smaller id)', () => {
    const w = new World();
    w.lose = () => true; // they can't hear each other at first
    const a = w.join('a', { start: { time: 10 } });
    const b = w.join('b', { start: { time: 20 } });
    w.advance(3000);
    expect(a.keeper).toBe('a');
    expect(b.keeper).toBe('b');
    w.lose = () => false;
    w.advance(3000);
    expect(a.keeper).toBe('a');
    expect(b.keeper).toBe('a');
    expect(spread(a, b)).toBeLessThan(1e-6);
    a.close();
    b.close();
  });
});

describe('ShareSession: drift correction', () => {
  it('leaves small errors, nudges the speed for middling ones (never more than ±20%), and seeks for large ones', () => {
    const w = new World();
    const a = w.join('a', { start: { speed: 10, playing: true } });
    w.advance(2500);
    const t = a.time();
    expect(a.correction(t + 0.5).action).toBe('none'); // 50 ms of playback at 10×: within 100 ms
    const ahead = a.correction(t + 3); // 300 ms ahead
    expect(ahead.action).toBe('adjust');
    expect(ahead.speed).toBeLessThan(10);
    expect(ahead.speed).toBeGreaterThanOrEqual(8 - 1e-9);
    const behind = a.correction(t - 3);
    expect(behind.speed).toBeGreaterThan(10);
    expect(behind.speed).toBeLessThanOrEqual(12 + 1e-9);
    expect(a.correction(t - 9.9).speed).toBeCloseTo(12, 9); // capped
    expect(a.correction(t + 10.5).action).toBe('seek'); // over 1 s of playback
    a.pause();
    expect(a.correction(a.time() + 0.04, 0.05).action).toBe('none'); // within one step: a paused view isn't moved
    expect(a.correction(a.time() + 0.2, 0.05).action).toBe('seek');
    a.close();
  });

  it('a viewer whose playback runs 4% fast stays within the stated tolerance, without seeking', () => {
    const w = new World();
    const a = w.join('a', { start: { speed: 5, playing: true } });
    const b = w.join('b', { offset: 50_000 });
    w.advance(3000);
    // b's player: starts at the shared time, then plays at the speed the correction says, but 4% fast.
    let local = b.time();
    let speed = 5;
    let seeks = 0;
    let worst = 0;
    for (let i = 0; i < 600; i++) {
      w.advance(50); // a frame every 50 ms, 30 s in all
      local += (0.05 * speed * 1.04);
      const c = b.correction(local, 0.05);
      if (c.action === 'seek') {
        seeks++;
        local = c.target;
      }
      speed = c.speed;
      if (i > 40) worst = Math.max(worst, Math.abs(c.error) / 5); // in seconds of playback
    }
    expect(seeks).toBe(0);
    // Well inside the stated tolerance (100 ms): it settles where the nudge cancels the 4% (about 38 ms).
    expect(worst).toBeLessThanOrEqual(0.05);
    a.close();
    b.close();
  });
});

describe('ShareSession: keeper and presenter', () => {
  it('when the keeper leaves (with or without a goodbye), the next takes over without a jump', () => {
    const w = new World();
    const a = w.join('a', { start: { speed: 2, playing: true } });
    const b = w.join('b');
    const c = w.join('c');
    w.advance(3000);
    a.close(); // says bye
    w.advance(100);
    expect(b.keeper).toBe('b');
    expect(c.keeper).toBe('b');
    const before = b.time();
    w.advance(1000);
    expect(b.time() - before).toBeCloseTo(2, 2); // still playing at 2×, no jump
    expect(spread(b, c)).toBeLessThan(2 * 0.003);
    // b is cut off without a word: c waits out the timeout, then keeps the clock itself.
    w.dead.add('b');
    const t0 = c.time();
    w.advance(3000);
    expect(c.keeper).toBe('b'); // not yet: 3.5 heartbeats
    w.advance(1500);
    expect(c.keeper).toBe('c');
    expect(c.time() - t0).toBeCloseTo(9, 1);
    b.close();
    c.close();
  });

  it('presenter mode: only the presenter controls; hand-over moves control and the clock; a presenter that leaves frees the room', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    const c = w.join('c');
    w.advance(3000);
    c.present();
    w.advance(100);
    for (const s of [a, b, c]) {
      expect(s.mode).toBe('present');
      expect(s.presenter).toBe('c');
      expect(s.keeper).toBe('c');
    }
    expect(a.play()).toBe(false); // not the presenter
    expect(a.clock.playing).toBe(false);
    expect(c.play()).toBe(true);
    w.advance(100);
    expect(a.clock.playing).toBe(true);
    // A command sent anyway (an old or rogue client) is dropped by the keeper and counted.
    w.transport('x').send(JSON.stringify({ share: 1, type: 'command', from: 'a', scene: SCENE_A, op: 'pause' }));
    w.advance(100);
    expect(c.stats.dropped.notAllowed).toBe(1);
    expect(c.clock.playing).toBe(true);
    // Hand over to b.
    expect(a.handOver('b')).toBe(false);
    expect(() => c.handOver('nobody')).toThrow(/no viewer "nobody"/);
    expect(c.handOver('b')).toBe(true);
    w.advance(100);
    for (const s of [a, b, c]) {
      expect(s.presenter).toBe('b');
      expect(s.keeper).toBe('b');
    }
    expect(c.pause()).toBe(false);
    expect(b.pause()).toBe(true);
    w.advance(100);
    expect(spread(a, b, c)).toBeLessThan(1e-6);
    expect(a.clock.playing).toBe(false);
    // b goes: the room is free again and a (smallest id) keeps the clock.
    b.close();
    w.advance(1100);
    for (const s of [a, c]) {
      expect(s.mode).toBe('free');
      expect(s.keeper).toBe('a');
    }
    expect(a.play()).toBe(true);
    a.close();
    c.close();
  });

  it('two viewers who start presenting at the same instant end with one presenter (the larger id)', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    const c = w.join('c');
    w.advance(3000);
    a.present();
    b.present();
    w.advance(200);
    for (const s of [a, b, c]) {
      expect(s.presenter).toBe('b');
      expect(s.keeper).toBe('b');
    }
    for (const s of [a, b, c]) s.close();
  });

  it('anyone may take over presenting; only the presenter may stop or hand over', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    w.advance(3000);
    a.present();
    w.advance(100);
    expect(b.stopPresenting()).toBe(false);
    b.present();
    w.advance(100);
    expect(a.presenter).toBe('b');
    expect(b.stopPresenting()).toBe(true);
    w.advance(100);
    expect(a.mode).toBe('free');
    // A forged "free" from a non-presenter is dropped.
    b.present();
    w.advance(100);
    w.transport('x').send(JSON.stringify({ share: 1, type: 'room', from: 'a', scene: SCENE_A, v: 99, by: 'a', mode: 'free', presenter: null, locked: false }));
    w.advance(100);
    expect(b.mode).toBe('present');
    expect(b.stats.dropped.notAllowed).toBeGreaterThan(0);
    a.close();
    b.close();
  });

  it('presenter lock: no one else may take over or end presenting; hand-over keeps it; the presenter leaving frees the room', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    const c = w.join('c');
    w.advance(3000);
    const rooms: boolean[] = [];
    b.on('room', (r) => rooms.push(r.locked));
    expect(a.present({ locked: true })).toBe(true);
    w.advance(100);
    for (const s of [a, b, c]) expect(s.locked).toBe(true);
    expect(rooms.at(-1)).toBe(true);
    expect([a.canPresent, b.canPresent]).toEqual([true, false]);
    // b may not take over, stop, lock, or control the clock.
    expect(b.present()).toBe(false);
    expect(b.stopPresenting()).toBe(false);
    expect(b.setLocked(false)).toBe(false);
    expect(b.play()).toBe(false);
    expect(b.seek(30)).toBe(false);
    expect(b.setSpeed(5)).toBe(false);
    w.advance(100);
    expect(a.presenter).toBe('a');
    // A client that sends them anyway: the take-over, the free and the command are all dropped and counted.
    const rogue = w.transport('x');
    rogue.send(JSON.stringify({ share: 1, type: 'room', from: 'b', scene: SCENE_A, v: 50, by: 'b', mode: 'present', presenter: 'b', locked: false }));
    rogue.send(JSON.stringify({ share: 1, type: 'room', from: 'b', scene: SCENE_A, v: 51, by: 'b', mode: 'free', presenter: null, locked: false }));
    rogue.send(JSON.stringify({ share: 1, type: 'command', from: 'b', scene: SCENE_A, op: 'seek', value: 99 }));
    w.advance(100);
    for (const s of [a, c]) {
      expect(s.presenter).toBe('a');
      expect(s.locked).toBe(true);
    }
    expect(a.stats.dropped.notAllowed).toBe(3);
    expect(a.time()).toBe(0);
    // Unlocked, b may take over again.
    expect(a.setLocked(false)).toBe(true);
    w.advance(100);
    expect(b.locked).toBe(false);
    expect(b.present()).toBe(true);
    w.advance(100);
    expect(a.presenter).toBe('b');
    // b locks and hands over: the lock goes with it.
    b.setLocked(true);
    expect(b.handOver('c')).toBe(true);
    w.advance(100);
    for (const s of [a, b, c]) {
      expect(s.presenter).toBe('c');
      expect(s.locked).toBe(true);
    }
    expect(b.present()).toBe(false);
    // The presenter leaves: the room is free and unlocked.
    c.close();
    w.advance(1100);
    expect(a.mode).toBe('free');
    expect(a.locked).toBe(false);
    expect(b.present()).toBe(true);
    a.close();
    b.close();
  });

  it('the viewer that opens a room can present, locked, as soon as it joins; a later one asking the same is refused', () => {
    const w = new World();
    const a = w.join('a', { present: { locked: true } });
    w.advance(3000);
    expect(a.isPresenter).toBe(true);
    expect(a.locked).toBe(true);
    const b = w.join('b', { present: true });
    w.advance(3000);
    expect(b.presenter).toBe('a');
    expect(b.locked).toBe(true);
    expect(a.presenter).toBe('a');
    expect(() => w.join('c', { present: { lock: true } as never })).toThrow(/present must be true, false or \{ locked/);
    expect(() => a.present({ locked: 'yes' as never })).toThrow(/locked must be true or false/);
    a.close();
    b.close();
  });

  it('followers get the presenter look; looking around stops following; "follow" and "bring everyone here" bring them back', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    w.advance(3000);
    const looks: unknown[] = [];
    b.on('look', (e) => looks.push(e.look.camera?.target));
    a.present();
    a.setLook({ camera: { position: [10, 20, 30], target: [1, 2, 3] }, heat: 'congestion', selected: 7 });
    w.advance(200);
    expect(b.look.camera?.target).toEqual([1, 2, 3]);
    expect(b.look.heat).toBe('congestion');
    expect(b.look.selected).toBe(7);
    expect(looks.at(-1)).toEqual([1, 2, 3]);
    b.unfollow();
    b.setLook({ camera: { position: [0, 50, 0], target: [5, 0, 5] } });
    const n = looks.length;
    a.setLook({ camera: { position: [11, 20, 30], target: [2, 2, 3] } });
    w.advance(200);
    expect(looks.length).toBe(n); // not following: no look events
    expect(b.look.camera?.target).toEqual([5, 0, 5]); // its own
    b.follow();
    expect(b.look.camera?.target).toEqual([2, 2, 3]);
    b.unfollow();
    expect(b.bringEveryoneHere()).toBe(false); // not the presenter
    expect(a.bringEveryoneHere()).toBe(true);
    w.advance(100);
    expect(b.following).toBe(true);
    // The presenter's camera moving every frame is sent at most every lookMs (100).
    const sent = w.log.length;
    for (let i = 0; i < 50; i++) {
      a.setLook({ camera: { position: [i, 20, 30], target: [1, 2, 3] } });
      w.advance(10);
    }
    w.advance(200);
    const lookCount = w.log.slice(sent).filter((m) => m.from === 'a' && m.text.includes('"look"')).length;
    expect(lookCount).toBeLessThanOrEqual(7);
    expect(b.look.camera?.position).toEqual([49, 20, 30]); // the last one always goes
    a.close();
    b.close();
  });

  it('a late joiner in presenter mode gets the room, the clock and the presenter look', () => {
    const w = new World();
    const a = w.join('a', { start: { playing: true, speed: 3 } });
    w.advance(3000);
    a.present();
    a.setLook({ view: 'plan', camera: { position: [0, 60, 0], target: [0, 0, 0], zoom: 2 }, labels: true });
    w.advance(5000);
    const b = w.join('b');
    w.advance(300);
    expect(b.mode).toBe('present');
    expect(b.presenter).toBe('a');
    expect(b.look.view).toBe('plan');
    expect(b.look.camera?.zoom).toBe(2);
    expect(b.look.labels).toBe(true);
    expect(Math.abs(b.time() - a.time())).toBeLessThan(3 * 0.005);
    a.close();
    b.close();
  });

  it('in free mode "bring everyone here" moves everyone once and keeps the room free', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    w.advance(3000);
    const got: { summon: boolean; from: string }[] = [];
    a.on('look', (e) => got.push(e));
    b.setLook({ view: 'orbit', camera: { position: [3, 4, 5], target: [0, 0, 0] } });
    expect(b.bringEveryoneHere()).toBe(true);
    w.advance(100);
    expect(got).toEqual([expect.objectContaining({ summon: true, from: 'b' })]);
    expect(a.mode).toBe('free');
    a.close();
    b.close();
  });
});

describe('ShareSession: presence', () => {
  it('lists who is there with names, colours and where they look; leavers drop off', () => {
    const w = new World();
    const a = w.join('a', { name: 'Ana', color: '#FF0000' });
    const b = w.join('b', { name: 'Ben' });
    w.advance(3000);
    b.setLook({ camera: { position: [1, 1, 1], target: [4, 0, 2] } });
    w.advance(1000);
    const seen = a.peers;
    expect(seen[0]).toMatchObject({ id: 'a', name: 'Ana', color: '#ff0000', self: true, keeper: true });
    expect(seen[1]).toMatchObject({ id: 'b', name: 'Ben', self: false, target: [4, 0, 2] });
    expect(seen[1]!.color).toMatch(/^#[0-9a-f]{6}$/);
    b.close();
    w.advance(100);
    expect(a.peers.map((p) => p.id)).toEqual(['a']);
    a.close();
  });

  it('refuses to join a room that shows another scenario', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    w.advance(3000);
    const refused: string[] = [];
    const d = w.join('d', { scenario: SCENE_B });
    d.on('refused', (e) => refused.push(e.message));
    w.advance(500);
    expect(d.refused).toBe(true);
    expect(d.closed).toBe(true);
    expect(refused[0]).toMatch(/another scenario/);
    expect(a.peers.map((p) => p.id)).toEqual(['a', 'b']);
    expect(a.stats.dropped.mismatch).toBeGreaterThan(0);
    // Its messages never changed the room's clock.
    expect(a.clock.version).toBe(b.clock.version);
    a.close();
    b.close();
  });

  it('a viewer that hears only another scenario leaves after joining', () => {
    const w = new World();
    const x = w.join('x', { scenario: SCENE_B });
    w.advance(3000);
    w.lose = (_f, _t, text) => text.includes('"refuse"'); // the refusal is lost
    const y = w.join('y');
    w.advance(3000);
    expect(y.refused).toBe(true);
    x.close();
  });
});

describe('ShareSession: bad input', () => {
  const opts = () => ({ transport: callbackTransport(() => {}), scenario: SCENE_A });
  it('names the problem with each option', () => {
    expect(() => new ShareSession({ ...opts(), scenario: 'abc' })).toThrow(/scenario must be the scenario's digest/);
    expect(() => new ShareSession({ ...opts(), id: 'a b' })).toThrow(/id must be 1 to 32 letters/);
    expect(() => new ShareSession({ ...opts(), name: '' })).toThrow(/name must be 1 to 40/);
    expect(() => new ShareSession({ ...opts(), name: 'a\nb' })).toThrow(/control characters/);
    expect(() => new ShareSession({ ...opts(), color: 'red' })).toThrow(/color must be #rrggbb/);
    expect(() => new ShareSession({ ...opts(), heartbeatMs: 0 })).toThrow(/heartbeatMs must be a number above 0/);
    expect(() => new ShareSession({ ...opts(), heartbeatMs: 1000, timeoutMs: 500 })).toThrow(/timeoutMs \(500\) must be longer/);
    expect(() => new ShareSession({ ...opts(), toleranceMs: 500, seekBeyondMs: 400 })).toThrow(/seekBeyondMs \(400\) must be more/);
    expect(() => new ShareSession({ ...opts(), limits: { maxPeers: 0 } })).toThrow(/limits.maxPeers must be a whole number >= 1/);
    expect(() => new ShareSession({ ...opts(), limits: { maxMessageBytes: 100 } })).toThrow(/at least 512/);
    expect(() => new ShareSession({ ...opts(), limits: { nope: 1 } as never })).toThrow(/unknown key "nope"/);
    expect(() => new ShareSession({ ...opts(), start: { speed: -1 } })).toThrow(/start.speed/);
    expect(() => new ShareSession({ ...opts(), start: { tim: 1 } as never })).toThrow(/start has an unknown key "tim"/);
    expect(() => new ShareSession({ ...opts(), transprt: 1 } as never)).toThrow(/unknown option "transprt"/);
    expect(() => new ShareSession({ scenario: SCENE_A } as never)).toThrow(/transport must have send/);
    const s = new ShareSession(opts());
    expect(() => s.seek(Number.NaN)).toThrow(/seek: time must be a number/);
    expect(() => s.setSpeed(-1)).toThrow(/setSpeed: speed/);
    expect(() => s.setLook({ heat: 'hot' as never })).toThrow(/heat must be one of/);
    expect(() => s.setLook({ camera: { position: [0, 0], target: [0, 0, 0] } as never })).toThrow(/camera.position must be/);
    expect(() => s.setLook({ zoom: 2 } as never)).toThrow(/unknown key "zoom"/);
    expect(() => s.on('nope' as never, () => {})).toThrow(/unknown event "nope"/);
    s.close();
    expect(() => s.play()).toThrow(/closed/);
  });

  it('drops and counts bad, oversized, other-scenario and flooding messages without acting on them', () => {
    const w = new World();
    const a = w.join('a');
    w.advance(3000);
    const v = a.clock.version;
    const raw = w.transport('z');
    const drops: string[] = [];
    a.on('drop', (d) => drops.push(`${d.reason}: ${d.error}`));
    raw.send('not json');
    raw.send(JSON.stringify({ share: 1, type: 'clock', from: 'z', scene: SCENE_A, v: 99, by: 'z', time: '5', playing: true, speed: 1, now: 0 }));
    raw.send(JSON.stringify({ share: 1, type: 'clock', from: 'z', scene: SCENE_A, v: 99, by: 'z', time: 5, playing: true, speed: 1, now: 0, extra: 1 }));
    raw.send(`{"share":1,"type":"bye","from":"z","scene":"${SCENE_A}","__proto__":{"x":1}}`);
    raw.send(JSON.stringify({ share: 1, type: 'hello', from: 'z', scene: SCENE_A, name: 'x'.repeat(5000), color: '#000000' }));
    raw.send(JSON.stringify({ share: 1, type: 'clock', from: 'z', scene: SCENE_B, v: 99, by: 'z', time: 5, playing: true, speed: 1, now: 0 }));
    w.advance(100);
    expect(a.stats.dropped).toMatchObject({ invalid: 4, oversized: 1, mismatch: 1 });
    expect(drops[1]).toMatch(/time must be a finite number/);
    expect(drops[2]).toMatch(/unknown key "extra"/);
    expect(drops[3]).toMatch(/unknown key "__proto__"/);
    expect(a.clock.version).toBe(v);
    expect(a.peers.length).toBe(1);
    // A flood: 200 presences in one instant get at most the burst (40) through.
    for (let i = 0; i < 200; i++) raw.send(JSON.stringify({ share: 1, type: 'presence', from: 'z', scene: SCENE_A, name: 'Z', color: '#000000', following: true, view: 'orbit', target: null }));
    w.advance(50);
    expect(a.stats.dropped.rate).toBeGreaterThanOrEqual(160);
    expect(a.stats.received).toBe(206);
    a.close();
  });

  it('keeps track of at most maxPeers others', () => {
    const w = new World();
    const a = w.join('a', { limits: { maxPeers: 2 } });
    for (const id of ['p', 'q', 'r']) w.join(id);
    w.advance(3000);
    expect(a.peers.length).toBe(3);
    expect(a.stats.dropped.full).toBeGreaterThan(0);
  });
});

describe('ShareSession: a hostile room member', () => {
  const send = (w: World, from: string, body: Record<string, unknown>) => w.transport(`rogue-${from}`).send(JSON.stringify({ share: 1, from, scene: SCENE_A, ...body }));
  const room = (body: Record<string, unknown>) => ({ type: 'room', v: 100, mode: 'present', locked: true, ...body });

  it('cannot take or end a locked presentation by writing the presenter in `by`: the sender (`from`) is what counts', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    const c = w.join('c');
    w.advance(3000);
    expect(a.present({ locked: true })).toBe(true);
    w.advance(100);
    send(w, 'x', room({ by: 'a', presenter: 'x' })); // take it, posing as the presenter's own change
    send(w, 'x', room({ v: 101, by: 'a', mode: 'free', presenter: null, locked: false })); // end it
    send(w, 'x', room({ v: 102, by: 'a', presenter: 'b', locked: false })); // give it to someone else
    w.advance(100);
    for (const s of [a, b, c]) {
      expect(s.presenter).toBe('a');
      expect(s.locked).toBe(true);
    }
    for (const s of [b, c]) expect(s.stats.dropped.notAllowed).toBe(3);
    // The presenter still controls everything.
    expect(a.seek(40)).toBe(true);
    expect(a.handOver('b')).toBe(true);
    w.advance(100);
    for (const s of [a, b, c]) expect(s.presenter).toBe('b');
    expect(Math.abs(c.time() - 40)).toBeLessThan(1e-6);
    for (const s of [a, b, c]) s.close();
  });

  it('cannot make someone else the presenter in free mode', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    w.advance(3000);
    send(w, 'x', room({ v: 5, by: 'b', presenter: 'b', locked: true }));
    w.advance(100);
    expect(a.mode).toBe('free');
    expect(a.stats.dropped.notAllowed).toBe(1);
    a.close();
    b.close();
  });

  it('cannot move the clock: only the keeper\'s (the presenter\'s) clock is taken, whatever its version', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    const c = w.join('c');
    w.advance(3000);
    a.present({ locked: true });
    w.advance(100);
    const clock = (v: number, time: number) => ({ type: 'clock', v, by: 'x', time, playing: true, speed: 1, now: w.t });
    send(w, 'x', clock(Number.MAX_SAFE_INTEGER, 5000));
    send(w, 'x', { ...clock(1e6, 5000), by: 'a' });
    w.advance(100);
    for (const s of [a, b, c]) {
      expect(s.time()).toBe(0);
      expect(s.clock.playing).toBe(false);
    }
    expect(b.stats.dropped.notAllowed).toBe(2);
    // In free mode too: the keeper is a, so x's clock is dropped.
    a.stopPresenting();
    w.advance(100);
    send(w, 'x', clock(Number.MAX_SAFE_INTEGER, 5000));
    w.advance(100);
    expect(b.time()).toBe(0);
    expect(b.stats.dropped.notAllowed).toBe(3);
    // The room stays in step afterwards: a seeks, everyone follows.
    a.present({ locked: true });
    a.seek(7);
    a.play();
    w.advance(2000);
    expect(spread(a, b, c)).toBeLessThan(1e-3);
    expect(b.time()).toBeGreaterThan(8.5);
    for (const s of [a, b, c]) s.close();
  });

  it('cannot split the room with a version near the largest a message may carry', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    w.advance(3000);
    send(w, 'x', { type: 'room', v: Number.MAX_SAFE_INTEGER, by: 'x', mode: 'free', presenter: null, locked: false });
    send(w, 'x', { type: 'room', v: Number.MAX_SAFE_INTEGER, by: 'x', mode: 'present', presenter: 'x', locked: true });
    w.advance(100);
    expect(b.stats.dropped.notAllowed).toBe(2);
    expect(a.present({ locked: true })).toBe(true);
    w.advance(100);
    expect(b.presenter).toBe('a');
    expect(b.locked).toBe(true);
    expect(b.play()).toBe(false);
    expect(b.stats.dropped.invalid).toBe(0);
    a.close();
    b.close();
  });

  it('a keeper that pushed the clock version to the top and left: the next keeper starts again at 1, and everyone takes it', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    w.advance(3000);
    // "0" sorts before "a": once it has sent a clock it keeps the clock in free mode, which anyone may change there.
    send(w, '0', { type: 'clock', v: Number.MAX_SAFE_INTEGER, by: '0', time: 50, playing: false, speed: 1, now: w.t });
    w.advance(100);
    expect(b.keeper).toBe('0');
    expect(b.time()).toBe(50);
    send(w, '0', { type: 'bye' });
    w.advance(100);
    expect(a.keeper).toBe('a');
    expect(a.clock.version).toBe(1);
    expect(b.clock.version).toBe(1);
    expect(b.seek(9)).toBe(true);
    w.advance(200);
    expect(a.time()).toBe(9);
    expect(b.clock.version).toBe(2);
    expect(a.stats.dropped.invalid + b.stats.dropped.invalid).toBe(0);
    a.close();
    b.close();
  });

  it('cannot slow the presenter down: hellos are answered once a heartbeat at most, pings at most once a heartbeat each', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    w.advance(3000);
    a.present();
    w.advance(100);
    const late: number[] = [];
    let t0 = 0;
    b.on('clock', (c) => c.time > 0 && late.push(w.t - t0));
    const start = w.log.length;
    for (let s = 0; s < 10; s++) {
      for (let i = 0; i < 20; i++) {
        // 20 hellos a second (its whole rate at b) and 20 pings to a, which b doesn't count: they aren't for b.
        send(w, 'x', { type: 'hello', name: 'X', color: '#000000' });
        send(w, 'x', { type: 'ping', to: 'a', t0: w.t });
        if (i === 10) {
          t0 = w.t;
          a.seek(s + 1);
        }
        w.advance(50);
      }
    }
    const fromA = w.log.slice(start).filter((m) => m.from === 'a');
    expect(fromA.length / 10).toBeLessThan(10); // a few a second, not one per hello
    expect(fromA.filter((m) => m.text.includes('"pong"')).length).toBeLessThanOrEqual(21);
    // x's hello is answered once, not 200 times: the room goes out with each heartbeat and that one answer.
    expect(fromA.filter((m) => m.text.includes('"room"')).length).toBeLessThanOrEqual(12);
    expect(late.length).toBe(10);
    expect(Math.max(...late)).toBeLessThanOrEqual(w.latency as number);
    expect(b.stats.dropped.rate).toBe(0);
    a.close();
    b.close();
  });

  it('a room of 32 with a presenter dragging the camera stays within everyone\'s rate limit', () => {
    const w = new World();
    const ids = Array.from({ length: 32 }, (_, i) => `v${String(i).padStart(2, '0')}`);
    const s = ids.map((id) => w.join(id));
    w.advance(3000);
    const p = s[0]!;
    p.present();
    w.advance(5000); // everyone measures their offsets
    const start = w.log.length;
    for (let i = 0; i < 600; i++) {
      // 60 frames a second for 10 s, the camera moving every frame.
      p.setLook({ camera: { position: [i, 20, 30], target: [i / 10, 0, 0] } });
      w.advance(1000 / 60);
    }
    w.advance(200);
    const sent = w.log.slice(start).filter((m) => m.from === p.id).length;
    expect(sent / 10).toBeLessThanOrEqual(20);
    for (const x of s) expect(x.stats.dropped.rate).toBe(0);
    expect(s[31]!.look.camera?.target).toEqual([59.9, 0, 0]);
    for (const x of s) x.close();
  });

  it('once its clock offset is measured, a viewer pings the keeper only every 8 heartbeats', () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    w.advance(10_000);
    const start = w.log.length;
    w.advance(16_000);
    const pings = w.log.slice(start).filter((m) => m.from === 'b' && m.text.includes('"ping"')).length;
    expect(pings).toBeLessThanOrEqual(3);
    expect(Math.abs(a.time() - b.time())).toBeLessThan(1e-9);
    a.close();
    b.close();
  });

  it('a newcomer whose id sorts first takes the clock over from where the room is (no split)', () => {
    const w = new World();
    const m = w.join('m', { start: { speed: 2 } });
    w.advance(3000);
    m.play();
    w.advance(5000);
    const a = w.join('a');
    w.advance(4000);
    expect(m.keeper).toBe('a');
    expect(a.keeper).toBe('a');
    expect(spread(a, m)).toBeLessThan(2 * 0.003);
    expect(m.time()).toBeCloseTo(18, 1);
    expect(m.stats.dropped.notAllowed).toBe(0);
    m.close();
    a.close();
  });
});
