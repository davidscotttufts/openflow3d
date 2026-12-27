// @vitest-environment jsdom
// A shot's physical camera on a FlowView: the director gives the view's camera the lens's field of
// view for the picture's shape, rolls it, and sets the look's depth of field from the focus and f-stop.
import { afterEach, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { Timeline, buildScenario } from '../src/core/index.js';
import { FlowView } from '../src/three/index.js';
import { type CinemaScript, type Shot, applyCinemaScript, depthOfFieldLook, rollUp, sensorArea, verticalFov } from '../src/cinema/index.js';
import { filmCentreScript, filmCentreSpec } from '../examples/cinema/film.js';

function stubRenderer() {
  return {
    domElement: document.createElement('canvas'),
    setPixelRatio() {},
    setSize() {},
    render() {},
    dispose() {},
    shadowMap: { enabled: true, type: 0 },
    capabilities: { maxTextureSize: 16384 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 0,
    toneMappingExposure: 1,
  } as never;
}

const views: FlowView[] = [];
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
});

function filmed(shots: Shot[], more: Partial<CinemaScript> = {}) {
  const spec = filmCentreSpec();
  const container = document.createElement('div');
  document.body.append(container);
  const view = new FlowView({ container, source: new Timeline((sim) => buildScenario(sim, spec), { seed: spec.seed, dt: spec.dt, streams: spec.streams }), renderer: stubRenderer(), autoplay: false } as never);
  views.push(view);
  const film = applyCinemaScript(view, { ...filmCentreScript(), camera: { shots }, ...more }, { scenario: spec });
  return { view, film };
}

const hold = (more: Record<string, unknown> = {}): Shot => ({ kind: 'hold', start: 0, end: 10, position: [0, 3, 30], target: [0, 1, 0], ...more }) as Shot;

describe('the director draws a shot\'s physical camera', () => {
  it('gives the camera the lens\'s field of view for the picture\'s shape', () => {
    const { view, film } = filmed([hold({ focalLength: 50, sensor: 'super35' })]);
    film.cinema.renderAt(1);
    const aspect = view.perspective.aspect;
    expect(view.perspective.fov).toBe(verticalFov(50, 'super35', aspect));
    expect(film.cinema.pose!.fov).toBe(view.perspective.fov);
    expect(film.cinema.pose!.focalLength).toBe(50);
  }, 60_000);

  it('rolls the camera clockwise, seen from behind it', () => {
    const level = filmed([hold()]);
    level.film.cinema.renderAt(1);
    const rolled = filmed([hold({ roll: 20 })]);
    rolled.film.cinema.renderAt(1);
    const [a, b] = [level.view.perspective, rolled.view.perspective];
    expect(a.up.toArray()).toEqual([0, 1, 0]);
    const up = rollUp({ x: 0, y: 3, z: 30 }, { x: 0, y: 1, z: 0 }, 20);
    expect(b.up.toArray()).toEqual([up.x, up.y, up.z]);
    // The same place and direction of view; the top of the picture leans 20° to the camera's right.
    expect(b.position.toArray()).toEqual(a.position.toArray());
    const dir = (c: typeof a) => c.getWorldDirection(new Vector3());
    expect(dir(b).distanceTo(dir(a))).toBeLessThan(1e-9);
    const top = (c: typeof a) => new Vector3(0, 1, 0).applyQuaternion(c.quaternion);
    const right = new Vector3(1, 0, 0).applyQuaternion(a.quaternion);
    expect(top(b).angleTo(top(a))).toBeCloseTo((20 * Math.PI) / 180, 9);
    expect(top(b).dot(right)).toBeGreaterThan(0);
    // The next shot without a roll is level again.
    const both = filmed([hold({ roll: 20, end: 5 }), { ...hold(), start: 5 } as Shot]);
    both.film.cinema.renderAt(1);
    expect(both.view.perspective.up.y).toBeLessThan(1);
    both.film.cinema.renderAt(7);
    expect(both.view.perspective.up.toArray()).toEqual([0, 1, 0]);
  }, 60_000);

  it('gives the camera back level: to the viewer, and when the film is taken off', () => {
    const { view, film } = filmed([hold({ roll: 20, focalLength: 85 })]);
    film.cinema.renderAt(1);
    expect(view.perspective.up.y).toBeLessThan(1);
    film.cinema.directing = false;
    expect(view.perspective.up.toArray()).toEqual([0, 1, 0]);
    film.cinema.directing = true;
    film.cinema.renderAt(1);
    expect(view.perspective.up.y).toBeLessThan(1);
    film.dispose();
    expect(view.perspective.up.toArray()).toEqual([0, 1, 0]);
  }, 60_000);

  it('sets the look\'s depth of field from the focus and the f-stop', () => {
    const look = { preset: 'natural' as const, blur: 0.2, focus: 9 };
    const plain = filmed([hold()], { look });
    plain.film.cinema.renderAt(1);
    expect(plain.film.cinema.lookState).toMatchObject({ blur: 0.2, focus: 9 });

    // A focus alone: the shot's focus, the look's blur.
    const pulled = filmed([hold({ focus: [0, 1, 20] })], { look });
    pulled.film.cinema.renderAt(1);
    expect(pulled.film.cinema.lookState!.blur).toBe(0.2);
    expect(pulled.film.cinema.lookState!.focus).toBeCloseTo(Math.hypot(2, 10), 9);

    // An f-stop: the blur of that lens at that focus, on the part of the sensor the picture uses.
    const stopped = filmed([hold({ focalLength: 50, fStop: 4, focus: 6 })], { look });
    stopped.film.cinema.renderAt(1);
    const sensorHeight = sensorArea('full-frame', stopped.view.perspective.aspect)[1];
    expect(stopped.film.cinema.lookState).toMatchObject({ focus: 6, blur: depthOfFieldLook({ focalLength: 50, fStop: 4, focus: 6, sensorHeight }).blur });
    // The rest of the look is the look's.
    const { blur: _b, focus: _f, ...rest } = stopped.film.cinema.lookState!;
    const { blur: _pb, focus: _pf, ...plainRest } = plain.film.cinema.lookState!;
    expect(rest).toEqual(plainRest);

    // No focus on the shot: the look's own.
    const own = filmed([hold({ focalLength: 50, fStop: 4 })], { look });
    own.film.cinema.renderAt(1);
    expect(own.film.cinema.lookState!.focus).toBe(9);
  }, 60_000);

  it('draws the same frame at the same time, whichever way it was reached', () => {
    const shots = [hold({ focalLength: [[0, 35], [10, 85]], fStop: 2.8, focus: [[0, 4], [10, 12]], roll: [[0, -8], [10, 8]] })];
    const { view, film } = filmed(shots, { look: { preset: 'natural' } });
    const frame = (t: number) => {
      film.cinema.renderAt(t);
      return { fov: view.perspective.fov, m: [...view.perspective.matrixWorld.elements], look: { ...film.cinema.lookState! } };
    };
    const a = frame(3);
    frame(8);
    frame(1);
    expect(frame(3)).toEqual(a);
  }, 60_000);
});
