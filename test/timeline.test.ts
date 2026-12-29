// openflow3d/timeline: the timeline file, its checks, values as a pure
// function of time, exact frame times and the edits.
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { EASES, ease } from '../src/cinema/math.js';
import {
  TIMELINE_CURVES,
  TIMELINE_FIELDS,
  TIMELINE_LIMITS,
  TIMELINE_VALUE_KINDS,
  type Timeline,
  type TimelineClip,
  type TimelineCurve,
  type TimelineTrack,
  addClip,
  addKey,
  addTrack,
  assertTimeline,
  bezierEase,
  clipLocalTime,
  curveAt,
  evaluateTimeline,
  evaluateTrack,
  frameAt,
  isTimelineCurve,
  keyIndexAt,
  keysAt,
  moveClip,
  moveKey,
  removeClip,
  removeKey,
  removeTrack,
  setKey,
  snapToFrame,
  timelineColor,
  timelineFrameCount,
  timelineFrames,
  timelineJsonSchema,
  validateTimeline,
} from '../src/timeline/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync, readdirSync } = (await import('node:fs' as string)) as Loose;
const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const numberTrack = (clips: TimelineClip[], target = 'x'): TimelineTrack => ({ target, kind: 'number', clips });
const ramp = (start: number, duration: number, from: number, to: number, more: Partial<TimelineClip> = {}): TimelineClip => ({ start, duration, keys: [{ t: 0, value: from }, { t: duration, value: to }], ...more });

/** A timeline with every value kind, several curves, and clips with offset, speed and loop. */
const sample = (): Timeline => ({
  timeline: 1,
  title: 'Sample',
  duration: 10,
  fps: 24,
  tracks: [
    { target: 'camera.position', kind: 'vector', clips: [{ start: 0, duration: 10, keys: [{ t: 0, value: [0, 2, 10], curve: 'smooth' }, { t: 4, value: [6, 3, 4], curve: { bezier: [0.42, 0, 0.58, 1] } }, { t: 10, value: [12, 2, 0] }] }] },
    { target: 'camera.focalLength', kind: 'number', clips: [ramp(1, 3, 35, 85, { speed: 0.5 }), ramp(6, 2, 85, 50, { offset: 0.5 })] },
    { target: 'look.exposure', kind: 'number', clips: [{ start: 0, duration: 10, loop: 2, keys: [{ t: 0, value: 1, curve: 'in-out' }, { t: 1, value: 1.5, curve: 'out' }, { t: 2, value: 1 }] }] },
    { target: 'light:key.color', kind: 'color', clips: [{ start: 2, duration: 4, keys: [{ t: 0, value: '#ff0000' }, { t: 4, value: 0x0000ff }] }] },
    { target: 'node:lift-1.visible', kind: 'boolean', clips: [{ start: 0, duration: 10, keys: [{ t: 0, value: true }, { t: 5, value: false }, { t: 8, value: true }] }] },
    { target: 'caption.text', kind: 'string', clips: [{ start: 3, duration: 2, after: 'none', before: 'none', keys: [{ t: 0, value: 'Inbound' }, { t: 1, value: 'Storage', curve: 'step' }] }] },
    { target: 'rig:arm.elbow', kind: 'number', muted: true, clips: [ramp(0, 10, 0, 90)] },
  ],
  markers: [{ t: 0, name: 'Start' }, { t: 5, name: 'Lift hides', duration: 3, color: '#f80', note: 'until 8 s' }],
});

describe('validateTimeline', () => {
  it('accepts a valid timeline', () => {
    expect(validateTimeline(sample())).toEqual([]);
    expect(assertTimeline(sample())).toEqual(sample());
    expect(validateTimeline({ timeline: 1, duration: 1, tracks: [] })).toEqual([]);
  });

  it('gives the path of each problem', () => {
    const paths = (t: unknown) => validateTimeline(t).map((i) => i.path);
    expect(validateTimeline(null)).toEqual([{ path: '', message: 'a timeline must be a JSON object' }]);
    expect(validateTimeline([])).toHaveLength(1);
    expect(paths({})).toEqual(['timeline', 'duration', 'tracks']);
    expect(paths({ timeline: 2, duration: 0, fps: 0, tracks: [], markers: {}, extra: 1, title: 3 })).toEqual(['timeline', 'extra', 'title', 'duration', 'fps', 'markers']);

    const bad = sample() as Loose;
    bad.tracks[0].clips[0].keys[1].t = 0; // not after the key before
    bad.tracks[0].clips[0].keys[2].value = [1, 2]; // another size
    bad.tracks[1].clips[0].speed = 0;
    bad.tracks[1].clips[1].duration = -1;
    bad.tracks[1].clips[1].keys[0].value = '35';
    bad.tracks[2].clips[0].loop = 0;
    bad.tracks[2].clips[0].keys[0].curve = 'bounce';
    bad.tracks[2].clips[0].keys[1].curve = { bezier: [1.2, 0, 0.5, 1] };
    bad.tracks[3].clips[0].keys[0].value = '#ff00';
    bad.tracks[4].clips[0].keys[0].curve = 'linear';
    bad.tracks[4].clips[0].after = 'loop';
    bad.tracks[5].target = 'camera.position';
    bad.tracks[5].clips[0].keys = [];
    bad.tracks[6].kind = 'quaternion';
    bad.tracks[6].clips[0].Offset = 1;
    bad.markers[0].name = '';
    bad.markers[1].t = 11;
    bad.markers[1].color = 'orange';
    expect(paths(bad)).toEqual([
      'tracks[0].clips[0].keys[1].t',
      'tracks[0].clips[0].keys[2].value',
      'tracks[1].clips[0].speed',
      'tracks[1].clips[1].duration',
      'tracks[1].clips[1].keys[0].value',
      'tracks[2].clips[0].loop',
      'tracks[2].clips[0].keys[0].curve',
      'tracks[2].clips[0].keys[1].curve',
      'tracks[3].clips[0].keys[0].value',
      'tracks[4].clips[0].after',
      'tracks[4].clips[0].keys[0].curve',
      'tracks[5].target',
      'tracks[5].clips[0].keys',
      'tracks[6].kind',
      'tracks[6].clips[0].Offset',
      'markers[0].name',
      'markers[1].t',
      'markers[1].color',
    ]);
    const messages = validateTimeline(bad).map((i) => `${i.path}: ${i.message}`);
    expect(messages).toContain('tracks[5].target: "camera.position" is already the target of tracks[0]: one track per address');
    expect(messages).toContain('tracks[0].clips[0].keys[2].value: has 2 numbers, but tracks[0].clips[0].keys[0].value has 3: a track\'s vectors must all be the same size');
    expect(messages.find((m) => m.startsWith('tracks[6].clips[0].Offset'))).toContain('did you mean "offset"?');
    expect(() => assertTimeline(bad)).toThrow(/tracks\[1\]\.clips\[0\]\.speed: must be a number > 0, got 0/);
  });

  it('refuses numbers that are not finite, and parts that are not objects', () => {
    const t = (track: unknown) => validateTimeline({ timeline: 1, duration: 1, tracks: [track] }).map((i) => i.path);
    expect(t(3)).toEqual(['tracks[0]']);
    expect(t({ target: 'x', kind: 'number', clips: [null] })).toEqual(['tracks[0].clips[0]']);
    expect(t({ target: 'x', kind: 'number', clips: [{ start: Infinity, duration: 1, keys: [{ t: NaN, value: Infinity }, 7] }] })).toEqual(['tracks[0].clips[0].start', 'tracks[0].clips[0].keys[0].t', 'tracks[0].clips[0].keys[0].value', 'tracks[0].clips[0].keys[1]']);
    expect(t({ target: '', kind: 'number', clips: 'none' })).toEqual(['tracks[0].target', 'tracks[0].clips']);
    expect(validateTimeline({ timeline: 1, duration: Infinity, tracks: [] }).map((i) => i.path)).toEqual(['duration']);
  });

  it('allows overlapping clips: the later one wins, it is not an issue', () => {
    expect(validateTimeline({ timeline: 1, duration: 10, tracks: [numberTrack([ramp(0, 10, 0, 10), ramp(2, 4, 100, 200)])] })).toEqual([]);
  });
});

describe('size limits', () => {
  const L = TIMELINE_LIMITS;
  const paths = (t: unknown) => validateTimeline(t).map((i) => i.path);
  const key = { t: 0, value: 1 };
  const clip = { start: 0, duration: 1, keys: [key] };
  const keys = (n: number) => Array.from({ length: n }, (_, i) => ({ t: i, value: i }));
  const timeline = (more: Record<string, unknown>) => ({ timeline: 1, duration: 1, tracks: [], ...more });

  it('has the caps the schema has', () => {
    const s = timelineJsonSchema as Loose;
    const track = s.properties.tracks.items;
    const c = track.properties.clips.items;
    expect(L).toMatchObject({ maxTracks: 10_000, maxClips: 10_000, maxKeys: 100_000, maxMarkers: 10_000, maxText: 10_000 });
    expect(s.properties.tracks.maxItems).toBe(L.maxTracks);
    expect(s.properties.markers.maxItems).toBe(L.maxMarkers);
    expect(track.properties.clips.maxItems).toBe(L.maxClips);
    expect(c.properties.keys.maxItems).toBe(L.maxKeys);
    const texts = [s.properties.title, s.properties.$schema, track.properties.target, track.properties.name, c.properties.name, s.properties.markers.items.properties.name, s.properties.markers.items.properties.note, c.properties.keys.items.properties.value.anyOf[3]];
    for (const t of texts) expect(t).toMatchObject({ type: 'string', maxLength: L.maxText });
  });

  it('takes a list at its limit and refuses one over it, once', () => {
    expect(paths(timeline({ tracks: [{ target: 'x', kind: 'number', clips: [{ start: 0, duration: 1, keys: keys(L.maxKeys) }] }] }))).toEqual([]);
    expect(validateTimeline(timeline({ tracks: [{ target: 'x', kind: 'number', clips: [{ start: 0, duration: 1, keys: keys(L.maxKeys + 1) }] }] }))).toEqual([{ path: 'tracks[0].clips[0].keys', message: 'has 100001 keys: the most is 100000' }]);
    // Two million keys, none of them a key at all: one issue, and no time spent on each.
    expect(paths(timeline({ tracks: [{ target: 'x', kind: 'number', clips: [{ start: 0, duration: 1, keys: new Array(2_000_000).fill(null) }] }] }))).toEqual(['tracks[0].clips[0].keys']);

    const clips = (n: number) => new Array(n).fill(clip);
    expect(paths(timeline({ tracks: [{ target: 'x', kind: 'number', clips: clips(L.maxClips) }] }))).toEqual([]);
    expect(validateTimeline(timeline({ tracks: [{ target: 'x', kind: 'number', clips: clips(L.maxClips + 1) }] }))).toEqual([{ path: 'tracks[0].clips', message: 'has 10001 clips: the most is 10000' }]);

    const tracks = (n: number) => Array.from({ length: n }, (_, i) => ({ target: `p${i}`, kind: 'number', clips: [] }));
    expect(paths(timeline({ tracks: tracks(L.maxTracks) }))).toEqual([]);
    expect(validateTimeline(timeline({ tracks: tracks(L.maxTracks + 1) }))).toEqual([{ path: 'tracks', message: 'has 10001 tracks: the most is 10000' }]);

    const markers = (n: number) => new Array(n).fill({ t: 0, name: 'm' });
    expect(paths(timeline({ markers: markers(L.maxMarkers) }))).toEqual([]);
    expect(validateTimeline(timeline({ markers: markers(L.maxMarkers + 1) }))).toEqual([{ path: 'markers', message: 'has 10001 markers: the most is 10000' }]);
  }, 60_000);

  it('takes text at its limit and refuses longer text', () => {
    const at = 'x'.repeat(L.maxText);
    const over = `${at}x`;
    const full = (text: string) => timeline({ title: text, $schema: text, tracks: [{ target: text, name: text, kind: 'string', clips: [{ name: text, start: 0, duration: 1, keys: [{ t: 0, value: text }] }] }], markers: [{ t: 0, name: text, note: text }] });
    expect(paths(full(at))).toEqual([]);
    expect(paths(full(over))).toEqual(['$schema', 'title', 'tracks[0].target', 'tracks[0].name', 'tracks[0].clips[0].name', 'tracks[0].clips[0].keys[0].value', 'markers[0].name', 'markers[0].note']);
    expect(validateTimeline(full(over))[1]).toEqual({ path: 'title', message: 'is 10001 characters long: the most is 10000' });
  });
});

describe('the JSON Schema', () => {
  it('is the committed schema/timeline-v1.json', () => {
    expect(JSON.parse(read('schema/timeline-v1.json'))).toEqual(JSON.parse(JSON.stringify(timelineJsonSchema)));
  });

  it('lists the same fields and names as the checks', () => {
    const s = timelineJsonSchema as Loose;
    const track = s.properties.tracks.items;
    const clip = track.properties.clips.items;
    const key = clip.properties.keys.items;
    const fields = (o: Loose) => Object.keys(o.properties).sort();
    expect(fields(s)).toEqual([...TIMELINE_FIELDS.timeline].sort());
    expect(fields(track)).toEqual([...TIMELINE_FIELDS.track].sort());
    expect(fields(clip)).toEqual([...TIMELINE_FIELDS.clip].sort());
    expect(fields(key)).toEqual([...TIMELINE_FIELDS.key].sort());
    expect(fields(s.properties.markers.items)).toEqual([...TIMELINE_FIELDS.marker].sort());
    expect(track.properties.kind.enum).toEqual([...TIMELINE_VALUE_KINDS]);
    expect(key.properties.curve.anyOf[0].enum).toEqual([...TIMELINE_CURVES]);
    for (const o of [s, track, clip, key, s.properties.markers.items]) expect(o.additionalProperties).toBe(false);
  });

  it('takes the cinema\'s ease names', () => {
    expect(TIMELINE_CURVES).toEqual(['step', ...EASES]);
    for (const name of TIMELINE_CURVES) expect(isTimelineCurve(name)).toBe(true);
  });
});

describe('curves', () => {
  const at = (curve: TimelineCurve | undefined, local: number) => keysAt('number', [{ t: 0, value: 10, curve }, { t: 2, value: 30 }], local) as number;

  it('step stays, then jumps at the next key', () => {
    expect(at('step', 0)).toBe(10);
    expect(at('step', 1.999)).toBe(10);
    expect(at('step', 2)).toBe(30);
    expect(at('hold', 1.5)).toBe(10);
  });

  it('linear is the default', () => {
    expect(at(undefined, 0.5)).toBe(15);
    expect(at('linear', 1)).toBe(20);
    expect(at('linear', -1)).toBe(10);
    expect(at('linear', 5)).toBe(30);
  });

  it('named eases give the cinema\'s numbers', () => {
    for (const name of ['in', 'out', 'in-out', 'smooth', 'smoother'] as const) {
      for (const u of [0.1, 0.25, 0.5, 0.8]) {
        expect(curveAt(name, u)).toBe(ease(name, u));
        expect(at(name, 2 * u)).toBe(10 + 20 * ease(name, u));
      }
    }
    expect(at('in', 1)).toBe(10 + 20 * 0.125);
    expect(at('smooth', 1)).toBe(20);
  });

  it('a cubic Bézier follows its handles', () => {
    // Handles on the diagonal are a straight line.
    for (const x of [0, 0.1, 0.37, 0.5, 0.93, 1]) expect(bezierEase([1 / 3, 1 / 3, 2 / 3, 2 / 3], x)).toBeCloseTo(x, 12);
    // CSS "ease-in-out" is symmetric about (0.5, 0.5).
    expect(bezierEase([0.42, 0, 0.58, 1], 0.5)).toBeCloseTo(0.5, 12);
    expect(bezierEase([0.42, 0, 0.58, 1], 0.25) + bezierEase([0.42, 0, 0.58, 1], 0.75)).toBeCloseTo(1, 12);
    // CSS "ease" at x = 0.5, from the curve's own equations (s solves x(s) = 0.5).
    expect(bezierEase([0.25, 0.1, 0.25, 1], 0.5)).toBeCloseTo(0.8024033877, 9);
    // y handles outside 0..1 overshoot.
    expect(bezierEase([0.3, 1.8, 0.6, 1], 0.4)).toBeGreaterThan(1);
    expect(bezierEase([0.3, -0.8, 0.6, 1], 0.1)).toBeLessThan(0);
    expect(at({ bezier: [0.42, 0, 0.58, 1] }, 1)).toBeCloseTo(20, 10);
    expect(bezierEase([0.2, 0.3, 0.4, 0.5], -1)).toBe(0);
    expect(bezierEase([0.2, 0.3, 0.4, 0.5], 2)).toBe(1);
    expect(bezierEase([0.2, 0.3, 0.4, 0.5], NaN)).toBe(0);
  });

  it('solves the Bézier to 1e-10 in x, and y never goes back for handles in 0..1', async () => {
    const unit = fc.double({ min: 0, max: 1, noNaN: true });
    // x(s) and y(s) of the curve itself: pick s, then ask for y at x(s).
    const b = (p1: number, p2: number, s: number) => 3 * (1 - s) * (1 - s) * s * p1 + 3 * (1 - s) * s * s * p2 + s * s * s;
    await fc.assert(
      fc.property(unit, unit, unit, unit, unit, (x1, y1, x2, y2, s) => {
        const x = b(x1, x2, s);
        const slope = 3 * (1 - s) * (1 - s) * x1 + 6 * (1 - s) * s * (x2 - x1) + 3 * s * s * (1 - x2);
        // Where x(s) is nearly flat a tiny error in x is a large one in s: check those through x only.
        const y = bezierEase([x1, y1, x2, y2], x);
        if (slope > 1e-3) expect(Math.abs(y - b(y1, y2, s))).toBeLessThan(1e-9);
        expect(y).toBeGreaterThanOrEqual(-1e-12);
        expect(y).toBeLessThanOrEqual(1 + 1e-12);
      }),
      { numRuns: 500, seed: 7 },
    );
    await fc.assert(
      fc.property(unit, unit, unit, unit, unit, unit, (x1, y1, x2, y2, a, c) => {
        const [lo, hi] = a < c ? [a, c] : [c, a];
        expect(bezierEase([x1, y1, x2, y2], hi)).toBeGreaterThanOrEqual(bezierEase([x1, y1, x2, y2], lo) - 1e-9);
      }),
      { numRuns: 500, seed: 11 },
    );
    // The hard handles: flat starts and ends, and a flat middle.
    for (const h of [[0, 0, 1, 1], [1, 0, 0, 1], [0, 0, 0, 0], [1, 1, 1, 1], [0, 1, 1, 0]] as const) {
      for (let i = 0; i <= 100; i++) {
        const s = i / 100;
        const y = bezierEase(h, b(h[0], h[2], s));
        expect(Number.isFinite(y)).toBe(true);
        // At the flat middle of [1, _, 0, _] every s near 0.5 has the same x: y may be any of theirs.
        if (!(h[0] === 1 && h[2] === 0 && Math.abs(s - 0.5) < 0.02)) expect(Math.abs(y - b(h[1], h[3], s))).toBeLessThan(1e-3);
      }
    }
  });

  it('is exact at a key, whatever the curve', () => {
    const keys = [{ t: 0, value: 0.1, curve: 'smooth' as const }, { t: 0.3, value: 0.7, curve: { bezier: [0.1, 2, 0.9, -1] as const } }, { t: 1.1, value: 0.2 }];
    for (const k of keys) expect(keysAt('number', keys, k.t)).toBe(k.value);
  });

  it('knows a curve from something else', () => {
    for (const c of ['bounce', 3, null, [0, 0, 1, 1], {}, { bezier: [0, 0, 1] }, { bezier: [0, 0, 1, 1], more: 1 }, { bezier: [-0.1, 0, 1, 1] }, { bezier: [0, 0, 1.1, 1] }, { bezier: [0, NaN, 1, 1] }]) expect(isTimelineCurve(c)).toBe(false);
    expect(isTimelineCurve({ bezier: [0, -3, 1, 4] })).toBe(true);
  });
});

describe('value kinds', () => {
  it('mixes vectors part by part and gives a fresh array', () => {
    const keys = [{ t: 0, value: [0, 10, 100, 1] }, { t: 2, value: [2, 20, 200, 0] }];
    expect(keysAt('vector', keys, 1)).toEqual([1, 15, 150, 0.5]);
    const first = keysAt('vector', keys, 0) as number[];
    expect(first).toEqual([0, 10, 100, 1]);
    expect(first).not.toBe(keys[0]!.value);
  });

  it('mixes colours channel by channel and gives "#rrggbb"', () => {
    const keys = [{ t: 0, value: '#f00' }, { t: 4, value: 0x0000ff }];
    expect(keysAt('color', keys, 0)).toBe('#ff0000');
    expect(keysAt('color', keys, 2)).toBe('#800080');
    expect(keysAt('color', keys, 4)).toBe('#0000ff');
    expect(keysAt('color', [{ t: 0, value: '#000000', curve: { bezier: [0.3, 3, 0.6, 1] } }, { t: 1, value: '#ffffff' }], 0.4)).toBe('#ffffff'); // overshoot stops at white
    expect(timelineColor('#AbC')).toBe(0xaabbcc);
    expect(timelineColor(0x123456)).toBe(0x123456);
    for (const c of ['red', '#12345', -1, 0x1000000, 1.5, null, [1, 2, 3]]) expect(timelineColor(c)).toBeNull();
  });

  it('steps booleans and strings', () => {
    const t = sample();
    const at = (time: number) => evaluateTimeline(t, time);
    expect(at(4.999).get('node:lift-1.visible')).toBe(true);
    expect(at(5).get('node:lift-1.visible')).toBe(false);
    expect(at(8).get('node:lift-1.visible')).toBe(true);
    expect(at(3.5).get('caption.text')).toBe('Inbound');
    expect(at(4).get('caption.text')).toBe('Storage');
  });
});

describe('clips', () => {
  it('local time is offset + (t - start) × speed, wrapped by loop', () => {
    expect(clipLocalTime({ start: 2, duration: 4, keys: [] }, 3)).toBe(1);
    expect(clipLocalTime({ start: 2, duration: 4, offset: 0.5, keys: [] }, 3)).toBe(1.5);
    expect(clipLocalTime({ start: 2, duration: 4, speed: 2, keys: [] }, 3)).toBe(2);
    expect(clipLocalTime({ start: 2, duration: 4, offset: 0.5, speed: 2, keys: [] }, 3.5)).toBe(3.5);
    expect(clipLocalTime({ start: 0, duration: 10, loop: 2, keys: [] }, 5)).toBe(1);
    expect(clipLocalTime({ start: 0, duration: 10, loop: 2, keys: [] }, 4)).toBe(0);
    expect(clipLocalTime({ start: 0, duration: 10, loop: 2, offset: 1.5, speed: 0.5, keys: [] }, 3)).toBe(1);
    expect(clipLocalTime({ start: 1, duration: 10, loop: 2, keys: [] }, 0.5)).toBe(1.5); // before the start it still wraps into 0..loop
  });

  it('offset and speed move through the keys', () => {
    const value = (clip: TimelineClip, t: number) => evaluateTrack(numberTrack([clip]), t);
    expect(value(ramp(1, 4, 0, 40), 2)).toBe(10);
    expect(value(ramp(1, 4, 0, 40, { offset: 1 }), 2)).toBe(20);
    expect(value(ramp(1, 4, 0, 40, { speed: 2 }), 2)).toBe(20);
    expect(value(ramp(1, 4, 0, 40, { speed: 2 }), 4)).toBe(40); // past the last key it holds
    expect(value(ramp(1, 4, 0, 40, { speed: 0.5 }), 3)).toBe(10);
    expect(value(ramp(1, 4, 0, 40, { speed: 0.5 }), 9)).toBe(20); // held after the end, at the end's local time 2
  });

  it('loop repeats the keys, and a finished loop holds its end', () => {
    const saw: TimelineClip = { start: 0, duration: 6, loop: 2, keys: [{ t: 0, value: 0 }, { t: 2, value: 8 }] };
    const value = (t: number) => evaluateTrack(numberTrack([saw]), t);
    expect([0, 0.5, 1.5, 2, 2.5, 4.5, 5.5].map(value)).toEqual([0, 2, 6, 0, 2, 2, 6]);
    expect(value(6)).toBe(8); // three whole loops done: the end of the loop, not its start
    expect(value(60)).toBe(8);
    const partial = { ...saw, duration: 5 };
    expect(evaluateTrack(numberTrack([partial]), 9)).toBe(4); // ends half way through a loop
  });

  it('where clips overlap, the later one in the list wins', () => {
    const under = ramp(0, 10, 0, 10);
    const over = ramp(2, 4, 100, 104);
    const value = (clips: TimelineClip[], t: number) => evaluateTrack(numberTrack(clips), t);
    expect(value([under, over], 1)).toBe(1);
    expect(value([under, over], 2)).toBe(100);
    expect(value([under, over], 5.999)).toBeCloseTo(103.999, 9);
    expect(value([under, over], 6)).toBe(6); // the clip covers start up to, not including, its end
    // The order in the list decides, not the start time.
    expect(value([over, under], 3)).toBe(3);
    // After both, the clip that ended last holds.
    expect(value([under, over], 12)).toBe(10);
    expect(value([over, under], 12)).toBe(10);
  });

  it('between clips: the last ended holds, else the next gives its start, else nothing', () => {
    const a = ramp(2, 2, 10, 20);
    const b = ramp(6, 2, 30, 40);
    const value = (clips: TimelineClip[], t: number) => evaluateTrack(numberTrack(clips), t);
    expect(value([a, b], 0)).toBe(10); // before the first clip: its start (before: hold)
    expect(value([a, b], 5)).toBe(20); // the gap: a's end (after: hold)
    expect(value([a, b], 9)).toBe(40);
    expect(value([{ ...a, after: 'none' }, b], 5)).toBe(30); // a lets go, b holds before
    expect(value([{ ...a, after: 'none' }, { ...b, before: 'none' }], 5)).toBeUndefined();
    expect(value([{ ...a, before: 'none' }, b], 0)).toBeUndefined();
    expect(value([a, { ...b, after: 'none' }], 9)).toBeUndefined();
    expect(value([b, a], 5)).toBe(20); // list order does not matter outside overlaps
    expect(value([], 1)).toBeUndefined();
  });

  it('leaves out muted tracks and tracks with no value', () => {
    const t = sample();
    expect([...evaluateTimeline(t, 0).keys()]).toEqual(['camera.position', 'camera.focalLength', 'look.exposure', 'light:key.color', 'node:lift-1.visible']);
    expect([...evaluateTimeline(t, 3).keys()]).toContain('caption.text');
    expect(evaluateTimeline(t, 5).has('caption.text')).toBe(false);
    expect(evaluateTimeline(t, 4).has('rig:arm.elbow')).toBe(false);
    expect(evaluateTimeline({ ...t, tracks: t.tracks.map((x) => ({ ...x, muted: false })) }, 4).get('rig:arm.elbow')).toBe(36);
  });

  it('takes any text as an address, "__proto__" too', () => {
    const t: Timeline = { timeline: 1, duration: 1, tracks: [numberTrack([ramp(0, 1, 1, 2)], '__proto__'), numberTrack([ramp(0, 1, 3, 4)], 'constructor')] };
    expect(validateTimeline(t)).toEqual([]);
    expect([...evaluateTimeline(t, 0)]).toEqual([['__proto__', 1], ['constructor', 3]]);
  });
});

describe('evaluateTimeline is a pure function of t', () => {
  const times = Array.from({ length: 241 }, (_, k) => (k - 20) / 20); // −1 s to 11 s

  it('gives the same values in any order of calls', () => {
    const t = sample();
    const inOrder = times.map((time) => [...evaluateTimeline(t, time)]);
    // A fixed shuffle (multiplying by a number coprime to the count), then backwards.
    const shuffled = times.map((_, i) => (i * 97) % times.length);
    const again = new Array<unknown>(times.length);
    for (const i of shuffled) again[i] = [...evaluateTimeline(t, times[i]!)];
    expect(again).toEqual(inOrder);
    for (let i = times.length - 1; i >= 0; i--) expect([...evaluateTimeline(t, times[i]!)]).toEqual(inOrder[i]);
    // Asking twice, and asking a copy of the file, changes nothing.
    const copy = JSON.parse(JSON.stringify(t)) as Timeline;
    for (const i of [0, 57, 240, 57]) expect([...evaluateTimeline(copy, times[i]!)]).toEqual(inOrder[i]);
  });

  it('refuses a time that is not a finite number', () => {
    const t = sample();
    for (const bad of [NaN, Infinity, -Infinity, '3' as never, undefined as never]) {
      expect(() => evaluateTimeline(t, bad)).toThrow(/evaluateTimeline: t must be a finite number of seconds/);
      expect(() => evaluateTrack(t.tracks[0]!, bad)).toThrow(/evaluateTrack: t must be a finite number of seconds/);
    }
    expect(() => evaluateTimeline(t, NaN)).toThrow(RangeError);
    expect(evaluateTimeline(t, -1e9).get('camera.focalLength')).toBe(35);
    expect(evaluateTimeline(t, 1e9).get('camera.focalLength')).toBe(50);
  });

  it('does not change the timeline, and returns values the caller may change', () => {
    const t = sample();
    const before = JSON.stringify(t);
    const deepFreeze = (o: Loose): Loose => {
      if (o && typeof o === 'object' && !Object.isFrozen(o)) {
        Object.freeze(o);
        Object.values(o).forEach(deepFreeze);
      }
      return o;
    };
    deepFreeze(t);
    for (const time of times) evaluateTimeline(t, time);
    expect(JSON.stringify(t)).toBe(before);
    const fresh = sample();
    (evaluateTimeline(fresh, 0).get('camera.position') as number[])[0] = 999;
    expect(evaluateTimeline(fresh, 0).get('camera.position')).toEqual([0, 2, 10]);
  });

  it('any order, any timeline (property)', async () => {
    const curve = fc.oneof(fc.constantFrom<TimelineCurve>('step', 'linear', 'in', 'out', 'in-out', 'smooth', 'smoother'), fc.tuple(fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: -1, max: 2, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: -1, max: 2, noNaN: true })).map((bezier) => ({ bezier }) as TimelineCurve));
    const clip = fc.record({
      start: fc.integer({ min: -2, max: 8 }),
      duration: fc.constantFrom(0.5, 1, 2.5, 4),
      offset: fc.option(fc.constantFrom(-1, 0.25, 1), { nil: undefined }),
      speed: fc.option(fc.constantFrom(0.5, 2, 3), { nil: undefined }),
      loop: fc.option(fc.constantFrom(0.75, 2), { nil: undefined }),
      before: fc.option(fc.constantFrom<'hold' | 'none'>('hold', 'none'), { nil: undefined }),
      after: fc.option(fc.constantFrom<'hold' | 'none'>('hold', 'none'), { nil: undefined }),
      keys: fc.array(fc.record({ gap: fc.constantFrom(0.1, 0.5, 1), value: fc.integer({ min: -50, max: 50 }), curve: fc.option(curve, { nil: undefined }) }), { minLength: 1, maxLength: 5 }),
    });
    const timeline = fc.array(fc.array(clip, { maxLength: 4 }), { minLength: 1, maxLength: 3 }).map((tracks): Timeline => ({
      timeline: 1,
      duration: 10,
      tracks: tracks.map((clips, i) => ({
        target: `p${i}`,
        kind: 'number' as const,
        clips: clips.map(({ keys, ...c }) => {
          let at = 0;
          const out: TimelineClip = { start: c.start, duration: c.duration, keys: keys.map((k) => ({ t: (at += k.gap), value: k.value, ...(k.curve ? { curve: k.curve } : {}) })) };
          for (const f of ['offset', 'speed', 'loop', 'before', 'after'] as const) if (c[f] !== undefined) (out as Loose)[f] = c[f];
          return out;
        }),
      })),
    }));
    await fc.assert(
      fc.property(timeline, fc.array(fc.double({ min: -3, max: 13, noNaN: true }), { minLength: 2, maxLength: 12 }), (t, ts) => {
        expect(validateTimeline(t)).toEqual([]);
        const forward = ts.map((time) => [...evaluateTimeline(t, time)]);
        const backward = [...ts].reverse().map((time) => [...evaluateTimeline(t, time)]).reverse();
        expect(backward).toEqual(forward);
        for (const row of forward) for (const [, v] of row) expect(Number.isFinite(v)).toBe(true);
      }),
      { numRuns: 300, seed: 3 },
    );
  });
});

describe('frames', () => {
  it('frame k is at exactly k / fps, computed from k', () => {
    const frames = timelineFrames({ duration: 10, fps: 24 });
    expect(frames).toHaveLength(240);
    expect(timelineFrameCount({ duration: 10, fps: 24 })).toBe(240);
    frames.forEach((t, k) => expect(t).toBe(k / 24));
    // Adding up frame lengths drifts; these times do not.
    let sum = 0;
    for (let k = 0; k < 239; k++) sum += 1 / 24;
    expect(frames[239]).toBe(239 / 24);
    expect(sum).not.toBe(239 / 24);
    expect(timelineFrames({ duration: 1, fps: 29.97 })).toHaveLength(30);
    expect(timelineFrames({ duration: 0.01, fps: 24 })).toEqual([0]);
    expect(timelineFrames({ duration: 2, fps: 24 }, 5)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.4, 1.6, 1.8]);
  });

  it('needs an fps and a sensible count', () => {
    expect(() => timelineFrames({ duration: 10 })).toThrow(/fps must be a number/);
    expect(() => timelineFrames({ duration: 10, fps: 0 })).toThrow(RangeError);
    expect(() => timelineFrames({ duration: 10, fps: 5000 })).toThrow(RangeError);
    expect(() => timelineFrames({ duration: 0, fps: 24 })).toThrow(/duration/);
    expect(() => timelineFrames({ duration: 100_000, fps: 60 })).toThrow(/more than 1000000/);
  });

  it('snaps a time to its frame', () => {
    expect(frameAt(1.26, 24)).toBe(30);
    expect(snapToFrame(1.26, 24)).toBe(30 / 24);
    expect(snapToFrame(30 / 24, 24)).toBe(30 / 24);
    for (const t of timelineFrames({ duration: 10, fps: 29.97 })) expect(snapToFrame(t, 29.97)).toBe(t);
  });
});

describe('edits return a new timeline', () => {
  const frozen = (): Timeline => {
    const t = sample();
    const freeze = (o: Loose): Loose => {
      if (o && typeof o === 'object') {
        Object.values(o).forEach(freeze);
        Object.freeze(o);
      }
      return o;
    };
    return freeze(t);
  };

  it('adds a key in time order, replacing one at the same time', () => {
    const t = frozen();
    const a = addKey(t, { track: 0, clip: 0 }, { t: 2, value: [1, 1, 1] });
    expect(a.tracks[0]!.clips[0]!.keys.map((k) => k.t)).toEqual([0, 2, 4, 10]);
    expect(t.tracks[0]!.clips[0]!.keys.map((k) => k.t)).toEqual([0, 4, 10]);
    expect(a.tracks[1]).toBe(t.tracks[1]); // what did not change is shared
    expect(a.markers).toBe(t.markers);
    const b = addKey(a, { track: 0, clip: 0 }, { t: 4, value: [9, 9, 9], curve: 'step' });
    expect(b.tracks[0]!.clips[0]!.keys).toHaveLength(4);
    expect(b.tracks[0]!.clips[0]!.keys[2]).toEqual({ t: 4, value: [9, 9, 9], curve: 'step' });
    expect(addKey(t, { track: 1, clip: 0 }, { t: -1, value: 20 }).tracks[1]!.clips[0]!.keys[0]).toEqual({ t: -1, value: 20 });
    expect(validateTimeline(b)).toEqual([]);
  });

  it('moves a key, keeping its value and curve, and re-sorts', () => {
    const t = frozen();
    const a = moveKey(t, { track: 0, clip: 0, key: 0 }, 6);
    const clip = a.tracks[0]!.clips[0]!;
    expect(clip.keys.map((k) => k.t)).toEqual([4, 6, 10]);
    expect(clip.keys[1]).toEqual({ t: 6, value: [0, 2, 10], curve: 'smooth' });
    expect(keyIndexAt(clip, 6)).toBe(1);
    expect(keyIndexAt(clip, 5)).toBe(-1);
    // Onto another key's time: that key is replaced.
    expect(moveKey(t, { track: 0, clip: 0, key: 0 }, 4).tracks[0]!.clips[0]!.keys.map((k) => k.t)).toEqual([4, 10]);
    expect(validateTimeline(a)).toEqual([]);
  });

  it('sets and removes a key', () => {
    const t = frozen();
    const a = setKey(t, { track: 0, clip: 0, key: 1 }, { value: [7, 7, 7], curve: undefined });
    expect(a.tracks[0]!.clips[0]!.keys[1]).toEqual({ t: 4, value: [7, 7, 7] });
    expect(setKey(t, { track: 0, clip: 0, key: 2 }, { curve: 'in' }).tracks[0]!.clips[0]!.keys[2]).toEqual({ t: 10, value: [12, 2, 0], curve: 'in' });
    expect(setKey(t, { track: 0, clip: 0, key: 1 }, {}).tracks[0]!.clips[0]!.keys[1]).toEqual(t.tracks[0]!.clips[0]!.keys[1]);
    const r = removeKey(t, { track: 0, clip: 0, key: 1 });
    expect(r.tracks[0]!.clips[0]!.keys.map((k) => k.t)).toEqual([0, 10]);
    const one = removeKey(removeKey(t, { track: 0, clip: 0, key: 0 }), { track: 0, clip: 0, key: 0 });
    expect(() => removeKey(one, { track: 0, clip: 0, key: 0 })).toThrow(/tracks\[0\]\.clips\[0\]\.keys\[0\]: a clip needs at least one key/);
  });

  it('moves a clip in time, and to another track of the same kind', () => {
    const t = frozen();
    const a = moveClip(t, { track: 1, clip: 0 }, 2.5);
    expect(a.tracks[1]!.clips[0]!.start).toBe(2.5);
    expect(a.tracks[1]!.clips[0]!.keys).toBe(t.tracks[1]!.clips[0]!.keys); // local times: the keys come along unchanged
    expect(t.tracks[1]!.clips[0]!.start).toBe(1);
    // The same values, later.
    expect(evaluateTrack(a.tracks[1]!, 3.5)).toBe(evaluateTrack(t.tracks[1]!, 2));
    const b = moveClip(t, { track: 1, clip: 0 }, 4, 2);
    expect(b.tracks[1]!.clips).toHaveLength(1);
    expect(b.tracks[2]!.clips).toHaveLength(2);
    expect(b.tracks[2]!.clips[1]!.start).toBe(4); // at the end of the list: it wins the overlap
    expect(evaluateTrack(b.tracks[2]!, 4)).toBe(35);
    expect(moveClip(t, { track: 1, clip: 0 }, 4, 1).tracks[1]!.clips).toHaveLength(2);
    expect(() => moveClip(t, { track: 1, clip: 0 }, 4, 0)).toThrow(/tracks\[0\]\.kind: is "vector", but the clip's track tracks\[1\] is "number"/);
  });

  it('adds and removes clips and tracks', () => {
    const t = frozen();
    const a = addClip(t, 6, ramp(20, 1, 0, 1));
    expect(a.tracks[6]!.clips).toHaveLength(2);
    expect(removeClip(a, { track: 6, clip: 0 }).tracks[6]!.clips[0]!.start).toBe(20);
    const b = addTrack(t, numberTrack([ramp(0, 1, 0, 1)], 'look.contrast'));
    expect(b.tracks).toHaveLength(8);
    expect(t.tracks).toHaveLength(7);
    expect(() => addTrack(t, numberTrack([], 'camera.position'))).toThrow(/"camera.position" is already the target of tracks\[0\]/);
    expect(removeTrack(b, 0).tracks.map((x) => x.target)).not.toContain('camera.position');
    expect(validateTimeline(removeTrack(b, 0))).toEqual([]);
  });

  it('names what is not there', () => {
    const t = frozen();
    expect(() => addKey(t, { track: 9, clip: 0 }, { t: 0, value: 1 })).toThrow(/addKey: tracks\[9\]: no such track/);
    expect(() => addKey(t, { track: 0, clip: 3 }, { t: 0, value: 1 })).toThrow(/addKey: tracks\[0\]\.clips\[3\]: no such clip/);
    expect(() => moveKey(t, { track: 0, clip: 0, key: 7 }, 1)).toThrow(/moveKey: tracks\[0\]\.clips\[0\]\.keys\[7\]: no such key/);
    expect(() => moveKey(t, { track: 0, clip: 0, key: 0 }, NaN)).toThrow(/moveKey: t must be a finite number/);
    expect(() => addKey(t, { track: 0, clip: 0 }, { t: Infinity, value: [0, 0, 0] })).toThrow(/key\.t must be a finite number/);
    expect(() => moveClip(t, { track: 0, clip: 0 }, 1, 12)).toThrow(/tracks\[12\]: no such track/);
    expect(() => removeClip(t, { track: 0, clip: -1 })).toThrow(RangeError);
    expect(() => removeTrack(t, 1.5)).toThrow(RangeError);
    expect(() => setKey(t, { track: 0, clip: 0, key: 3 }, { value: [1, 2, 3] })).toThrow(RangeError);
  });

  it('undo is the timeline from before', () => {
    const history: Timeline[] = [frozen()];
    const edit = (fn: (t: Timeline) => Timeline) => history.push(fn(history[history.length - 1]!));
    const first = JSON.stringify(history[0]);
    edit((t) => addKey(t, { track: 1, clip: 0 }, { t: 1, value: 60 }));
    edit((t) => moveClip(t, { track: 1, clip: 1 }, 7));
    edit((t) => removeKey(t, { track: 0, clip: 0, key: 1 }));
    expect(history).toHaveLength(4);
    expect(JSON.stringify(history[0])).toBe(first);
    expect(evaluateTimeline(history[1]!, 3).get('camera.focalLength')).toBe(60);
    expect(evaluateTimeline(history[0]!, 3).get('camera.focalLength')).toBeCloseTo(35 + 50 / 3, 12);
  });
});

describe('the module stays out of pages and away from three.js', () => {
  it('imports nothing but the cinema\'s math', () => {
    for (const f of readdirSync(new URL('../src/timeline/', import.meta.url)) as string[]) {
      const froms = [...read(`src/timeline/${f}`).matchAll(/from '([^']+)'/g)].map((m) => m[1]!);
      for (const from of froms) expect(from.startsWith('./') || from === '../cinema/math.js', `${f} imports ${from}`).toBe(true);
    }
    expect(read('src/cinema/math.ts')).not.toMatch(/^import /m);
  });

  it('is in no page script', () => {
    for (const f of readdirSync(new URL('../src/standalone/', import.meta.url)) as string[]) expect(read(`src/standalone/${f}`), f).not.toMatch(/timeline\/(index|evaluate|validate|edits|schema|spec|curve)/);
  });
});
