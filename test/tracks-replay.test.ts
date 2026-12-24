// Tracks replayed in a view: markers at the view's time, a trail, a camera that follows a tag, and a player clock for recordings with no simulation.
import { describe, expect, it } from 'vitest';
import { TracksPlayer, type TracksRecording } from '../src/tracks/index.js';
import { TracksLayer, attachTracks } from '../src/tracks/three.js';
import { breathe } from './helpers/yielding.js';

const rec: TracksRecording = { tracks: 1, points: { A: [[0, 0, 0], [10, 10, 0]], B: [[0, 5, 5], [10, 5, 15]] } };

function fakeView(t: number) {
  const frames: (() => void)[] = [];
  const view = {
    time: t,
    camera: { position: { x: 0, y: 20, z: 20 } },
    controls: { target: { x: 0, y: 0, z: 0 } },
    setCamera(p: { x: number; y: number; z: number }, q: { x: number; y: number; z: number }) {
      Object.assign(view.camera.position, p);
      Object.assign(view.controls.target, q);
    },
    on: (_e: 'frame', fn: () => void) => {
      frames.push(fn);
      return () => void frames.splice(frames.indexOf(fn), 1);
    },
    frame: () => frames.forEach((f) => f()),
    frames,
  };
  return view;
}

describe('attachTracks', () => {
  it('moves markers to the view time, draws a trail, follows a tag keeping the camera offset', () => {
    const view = fakeView(5);
    const layer = new TracksLayer();
    const r = attachTracks(view, layer, rec, { trail: 4, follow: 'A' });
    const pos = (n: string) => layer.group.getObjectByName(n)!.position;
    expect([pos('tag:A').x, pos('tag:A').z]).toEqual([5, 0]);
    expect([pos('tag:B').x, pos('tag:B').z]).toEqual([5, 10]);
    expect(layer.group.getObjectByName('path:A')).toBeTruthy();
    // The camera kept its offset (0, 20, 20) from the target, now on A at (5, 0).
    expect(view.camera.position).toEqual({ x: 5, y: 20, z: 20 });
    expect(view.controls.target).toEqual({ x: 5, y: 0, z: 0 });
    view.time = 8;
    view.frame();
    expect(pos('tag:A').x).toBe(8);
    expect(view.camera.position).toEqual({ x: 8, y: 20, z: 20 });
    r.follow(null);
    view.time = 9;
    view.frame();
    expect(view.camera.position.x).toBe(8);
    expect(() => r.follow('nope')).toThrow(/no tag "nope"/);
    r.detach();
    expect(view.frames.length).toBe(0);
  });

  it('takes its time from a clock, with tags past their last position hidden', () => {
    const view = fakeView(0);
    const layer = new TracksLayer();
    const clock = { time: 12 };
    attachTracks(view, layer, rec, { clock });
    expect(layer.group.getObjectByName('tag:A')).toBeUndefined();
  });
});

describe('TracksPlayer', () => {
  it('plays, pauses, changes speed and seeks, held within the recording', async () => {
    await breathe();
    let wall = 0;
    const p = new TracksPlayer(rec, () => wall);
    expect([p.from, p.to, p.time, p.playing]).toEqual([0, 10, 0, false]);
    p.play(2);
    wall = 1500;
    expect(p.time).toBe(3);
    p.pause();
    wall = 5000;
    expect(p.time).toBe(3);
    p.seek(9);
    p.play(1);
    wall = 9000;
    expect(p.time).toBe(10);
    expect(p.playing).toBe(false);
    p.play(); // at the end: starts again from the beginning
    expect(p.time).toBe(0);
    expect(() => p.play(0)).toThrow(/speed/);
  });
});

// A FlowView is a TracksViewLike (checked by the compiler).
import type { FlowView } from '../src/three/view.js';
import type { TracksViewLike } from '../src/tracks/three.js';
export const _fits: (v: FlowView) => TracksViewLike = (v) => v;
