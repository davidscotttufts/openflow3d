# Timelines: keyframed values on tracks

`openflow3d/timeline` is a small file format for animation, and the functions that read it. A timeline holds
tracks. Each track animates one property, and gives its value at any time. It is the format behind a timeline
panel: a camera move, a part that hides, a light that changes colour.

The module is **experimental (v1.x)**: it may change in a minor release. It has no three.js and no DOM, runs in
Node and the browser, and is in no page bundle. It changes no simulation result.

## What it does and does not do

- It stores values keyed in time, and works out the value at a time.
- It does **not** know what a track's address means. `camera.position` is only text to it. Your code takes the
  values and applies them.
- It keeps no state. `evaluateTimeline(timeline, t)` depends on the timeline and `t` only. You can ask for any
  time, in any order, and get the same answer. Frame 100 of a film is the same whether you render it first or last.

## Quick start

```ts run
import { addKey, assertTimeline, evaluateTimeline, timelineFrames, validateTimeline, type Timeline } from 'openflow3d/timeline';

const timeline: Timeline = {
  timeline: 1,
  title: 'Lift close-up',
  duration: 4,
  fps: 25,
  tracks: [
    {
      target: 'camera.position',
      kind: 'vector',
      clips: [
        {
          start: 0,
          duration: 4,
          keys: [
            { t: 0, value: [10, 6, 14], curve: 'smooth' },
            { t: 4, value: [4, 2, 8] },
          ],
        },
      ],
    },
    {
      target: 'camera.focalLength',
      kind: 'number',
      clips: [{ start: 1, duration: 2, keys: [{ t: 0, value: 35, curve: { bezier: [0.4, 0, 0.2, 1] } }, { t: 2, value: 85 }] }],
    },
    {
      target: 'node:lift-1.visible',
      kind: 'boolean',
      clips: [{ start: 0, duration: 4, keys: [{ t: 0, value: true }, { t: 3, value: false }] }],
    },
  ],
  markers: [{ t: 3, name: 'Lift hides' }],
};

// Check a file before you use it. Each issue has a path.
if (validateTimeline(timeline).length) throw new Error('the timeline is not valid');
assertTimeline(timeline); // the same check, as a throw

// The values at 2 s: a map from address to value.
const at2 = evaluateTimeline(timeline, 2);
const position = at2.get('camera.position') as number[];
if (position.join() !== '7,4,11') throw new Error(`expected the middle of the move, got ${position}`);
if (at2.get('node:lift-1.visible') !== true) throw new Error('the lift is still shown at 2 s');
if (evaluateTimeline(timeline, 3.5).get('node:lift-1.visible') !== false) throw new Error('the lift is hidden after 3 s');

// Frame times, each computed from its index: frame k is at k / fps.
const frames = timelineFrames(timeline);
if (frames.length !== 100 || frames[30] !== 30 / 25) throw new Error('100 frames at 25 fps');

// Edits return a new timeline. The old one is untouched, so keep it for undo.
const edited = addKey(timeline, { track: 0, clip: 0 }, { t: 2, value: [9, 5, 9] });
if (edited === timeline || timeline.tracks[0]!.clips[0]!.keys.length !== 2) throw new Error('the old timeline must not change');
if (edited.tracks[0]!.clips[0]!.keys.length !== 3) throw new Error('the new timeline has the key');
```

## The file

```json
{
  "$schema": "https://github.com/davidscotttufts/openflow3d/schema/timeline-v1.json",
  "timeline": 1,
  "duration": 4,
  "fps": 25,
  "tracks": [
    {
      "target": "look.exposure",
      "kind": "number",
      "clips": [{ "start": 0, "duration": 4, "keys": [{ "t": 0, "value": 1 }, { "t": 4, "value": 1.4 }] }]
    }
  ],
  "markers": [{ "t": 2, "name": "Doors open" }]
}
```

The schema is `schema/timeline-v1.json` (`timelineJsonSchema` in code). Times are seconds.

| Field | Meaning |
|---|---|
| `timeline` | The format version: `1` |
| `duration` | Length in seconds, more than 0 |
| `fps` | Optional frames per second, for snapping and `timelineFrames`. Times need not lie on frames |
| `tracks` | The tracks |
| `markers` | Optional named points: `t`, `name`, and optional `duration`, `color`, `note` |
| `title` | Optional text |

### Tracks

A track has a `target`, a `kind` and `clips`. It may have a `name`, and `muted: true` to give no value.

The `target` is the address of the property. The format does not read it. These are examples, not a list:
`camera.position`, `camera.focalLength`, `node:<id>.visible`, `rig:<name>.<joint>`, `look.exposure`. Two tracks
may not have the same address.

| `kind` | A value is |
|---|---|
| `number` | A number |
| `vector` | A list of 2, 3 or 4 numbers. Every vector on a track has the same size |
| `color` | `"#rrggbb"`, `"#rgb"`, or a whole number 0 to 16777215 (0xRRGGBB) |
| `boolean` | `true` or `false`. Steps only |
| `string` | Text. Steps only |

### Clips

A clip places a list of keys on the track.

| Field | Meaning | Default |
|---|---|---|
| `start` | Timeline time the clip starts | required |
| `duration` | How long it lasts on the timeline, more than 0 | required |
| `offset` | The clip's own time at its start | 0 |
| `speed` | Clip seconds per timeline second, more than 0 | 1 |
| `loop` | Repeat the keys every this many clip seconds | no loop |
| `before` | Before the clip starts: `hold` or `none` | `hold` |
| `after` | After the clip ends: `hold` or `none` | `hold` |
| `keys` | The keys, at least one | required |

A clip has its own time, called local time. At timeline time `t` it is

```
local = offset + (t - start) × speed
```

With `loop`, local time wraps into 0 to `loop`. So `speed: 2` plays the keys twice as fast, `offset: 1` starts one
second into them, and `loop: 2` repeats the first two seconds of them for as long as the clip lasts.
`clipLocalTime(clip, t)` gives this number.

Moving a clip does not change its keys. They are in local time and come with it.

### Which clip gives the value

The rule is fixed, so that two programs always agree:

1. A clip covers the times from `start` up to, but not including, `start + duration`.
2. **Where clips overlap, the later one in the track's `clips` list wins.** Overlap is allowed and is not an
   issue. The order in the list is the order of layers: the last clip is on top.
3. Between clips, the clip that ended last keeps its end value if its `after` is `hold`.
4. Otherwise the next clip to start gives its starting value if its `before` is `hold`.
5. Otherwise the track has no value at that time, and its address is left out of the result.

A looping clip that has just finished holds the end of its loop, not the start.

### Keys and curves

A key is `{ "t": …, "value": …, "curve": … }`. `t` is in the clip's local time. Keys are in time order, and no
two have the same time.

Before the first key the value is the first key's. After the last key it is the last key's. Between two keys the
**earlier** key's `curve` says how the value moves to the next one:

| `curve` | Movement |
|---|---|
| `step` | Stays, then jumps at the next key |
| `linear` | Even speed. The default |
| `in`, `out`, `in-out` | Cubic eases |
| `smooth`, `smoother` | Smoothstep and smootherstep: no speed at either end |
| `hold` | The same as `step` (the name the cinema uses) |
| `{ "bezier": [x1, y1, x2, y2] }` | A cubic Bézier from (0, 0) to (1, 1), as CSS `cubic-bezier()` |

The ease names are those of `openflow3d/cinema` (`EASES`), and give the same numbers.

For a Bézier, `x1` and `x2` must be from 0 to 1, so the curve never goes back in time. `y1` and `y2` may leave
0 to 1: the value then overshoots. The solver finds the point on the curve to about 1e-12, with plain arithmetic
that every machine does alike.

At a key's own time the value is exactly that key's value.

Numbers and vectors are mixed part by part. Colours are mixed channel by channel in sRGB, rounded to whole
numbers, and always come out as `"#rrggbb"`. If you want another colour mix, key a `vector` track and convert it
yourself.

## Checking a timeline

`validateTimeline(json)` returns a list of issues. It is empty when the timeline is valid. Each issue has the
path to the field and a message:

```
tracks[0].clips[1].keys[2].t: keys must be in time order, no two at the same time: 1 is not after 2
tracks[1].target: "camera.fov" is already the target of tracks[0]: one track per address
tracks[2].clips[0].keys[0].curve: a "boolean" track only steps: leave the curve out or use "step", got "linear"
```

It checks more than the JSON Schema can: time order, values against the track's kind, vector sizes, and one
track per address. `assertTimeline(json)` throws a `RangeError` with every issue.

`evaluateTimeline` does not check. Validate a file you did not write before you evaluate it.

## Values at a time

- `evaluateTimeline(timeline, t)` returns a `Map` from address to value, in track order. Tracks with no value at
  `t` are left out.
- `evaluateTrack(track, t)` returns one track's value, or `undefined`.
- `keysAt(kind, keys, local)` returns the value of a list of keys at a local time.
- `curveAt(curve, u)` and `bezierEase(handles, x)` give the curves themselves, for drawing them in a panel.

`t` is not limited to 0 to `duration`. Clips hold beyond the ends. It must be a finite number:
`evaluateTimeline` and `evaluateTrack` throw a `RangeError` for `NaN` or an infinity.

## Frames

`timelineFrames(timeline)` returns the time of every frame. Frame k is at exactly `k / fps`, computed from k.
Frame times are never added up, so there is no drift on a long timeline. There are `round(duration × fps)`
frames. The end of the timeline is not a frame: it is where the next frame would start.

Pass `fps` as a second argument to use another rate than the timeline's. `frameAt(t, fps)` gives the nearest
frame and `snapToFrame(t, fps)` the nearest frame's time.

## Editing

Each edit returns a new timeline. The one you pass in is never changed, and the parts that did not change are
shared. Keep the old timeline on a stack and you have undo.

| Function | What it does |
|---|---|
| `addKey(timeline, { track, clip }, key)` | Adds a key in time order. A key already at that time is replaced |
| `moveKey(timeline, { track, clip, key }, t)` | Moves a key to local time `t`. A key already there is replaced |
| `setKey(timeline, { track, clip, key }, { value, curve })` | Changes a key's value or curve |
| `removeKey(timeline, { track, clip, key })` | Removes a key. A clip keeps at least one |
| `addClip(timeline, track, clip)` | Adds a clip at the end of the list, so it is on top |
| `moveClip(timeline, { track, clip }, start, toTrack?)` | Moves a clip in time, or to another track of the same kind |
| `removeClip(timeline, { track, clip })` | Removes a clip |
| `addTrack(timeline, track)`, `removeTrack(timeline, track)` | Adds or removes a track |

`keyIndexAt(clip, t)` finds a key by its time after a move. The edits throw a `RangeError` with the path when a
track, clip or key is not there. They do not run the full check: call `validateTimeline` on the result when the
values come from a user.

## Limits

- `fps` is from 0.001 to 1000. `timelineFrames` lists at most 1,000,000 frames.
- A timeline holds at most 10,000 tracks, 10,000 clips in a track, 100,000 keys in a clip and 10,000 markers.
  Any text (an address, a name, a title, a note, a string value) is at most 10,000 characters. These are
  `TIMELINE_LIMITS`, and the schema has the same caps. A list over its limit is one issue; it is not looked into.
- `speed` is more than 0: a clip does not play backwards.
- A clip that loops holds its last key until the loop wraps. It does not blend the last key into the first.
- The format has no nested timelines and no expressions.
