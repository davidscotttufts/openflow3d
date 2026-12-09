// @vitest-environment jsdom
// Fifth grading round: the AI view overlays (agentMarkers, decisionMarkers)
// drawn by a real FlowView. Each marker sits on screen where its vehicle or
// person is, follows it as the run goes on, is hidden when off screen, and
// shows what the recording says.
import { afterEach, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { agentMarkers, combineMarkers, decisionMarkers, emptyLog, recordPolicy } from '../src/ai/index.js';
import { Crew, Fleet, Simulation, Sink, Source, fleetNearestIdle, vec3 } from '../src/core/index.js';
import { FlowView } from '../src/three/index.js';

const W = 800;
const H = 600;

function stubRenderer() {
  const canvas = document.createElement('canvas');
  return {
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render() {},
    dispose() {},
    shadowMap: { enabled: false, type: 0 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 0,
  } as never;
}

const views: FlowView[] = [];
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  document.body.innerHTML = '';
});

function scene() {
  const sim = new Simulation({ seed: 1, dt: 0.05 });
  const crew = new Crew(sim, { id: 'crew', home: vec3(10, 0, 6), size: 1 });
  const log = emptyLog();
  const fleet = new Fleet(sim, { id: 'amr', vehicles: 1, speed: 1, handlingTime: 1, waypoints: { a: vec3(0, 0, 0), b: vec3(20, 0, 0) }, lanes: [['a', 'b']], homes: ['a'], policy: recordPolicy(fleetNearestIdle, log) });
  const out = new Sink(sim, { id: 'out' });
  const pick = fleet.addPickup({ id: 'pick', at: 'b' });
  fleet.addDropoff({ id: 'drop', at: 'a', output: out });
  new Source(sim, { id: 'src', output: pick, interval: 1e9, limit: 1 });
  const container = document.createElement('div');
  // jsdom lays nothing out: give the container a size, as a page would.
  Object.defineProperty(container, 'clientWidth', { value: W });
  Object.defineProperty(container, 'clientHeight', { value: H });
  document.body.append(container);
  const v = new FlowView({ container, source: sim, renderer: stubRenderer(), autoplay: false });
  views.push(v);
  return { sim, v, container, fleet, crew, log };
}

/** The screen point a marker element was moved to. */
function placed(el: HTMLElement): { x: number; y: number } {
  const m = /translate\((-?\d+)px, (-?\d+)px\)/.exec(el.style.transform);
  if (!m) throw new Error(`no position in "${el.style.transform}"`);
  return { x: Number(m[1]), y: Number(m[2]) };
}

const markerEls = (c: HTMLElement) => [...c.querySelectorAll('.of3d-marker')] as HTMLElement[];

describe('view overlays in a FlowView', () => {
  it('a vehicle marker is drawn where the vehicle is, and follows it', () => {
    const { v, container, fleet, sim } = scene();
    v.setMarkers(agentMarkers([fleet], { height: 2 }));
    // Look straight at the point the marker is pinned to: it must be at the centre of the view.
    const at = { ...fleet.vehicles[0]!.pos };
    v.setCamera({ x: at.x, y: at.y + 12, z: at.z + 12 }, { x: at.x, y: at.y + 2, z: at.z });
    v.seek(sim.time); // redraw the markers for this camera
    const [el] = markerEls(container);
    expect(el!.textContent).toBe('amr/0 · idle');
    expect(el!.style.visibility).toBe('visible');
    const c = placed(el!);
    expect(Math.abs(c.x - W / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(c.y - H / 2)).toBeLessThanOrEqual(1);
    // Run on: the vehicle drives towards b (+x), so its marker moves right on screen, and says what it does.
    v.seek(8);
    expect(fleet.vehicles[0]!.pos.x).toBeGreaterThan(at.x + 2);
    const later = placed(markerEls(container)[0]!);
    expect(later.x).toBeGreaterThan(c.x + 20);
    expect(markerEls(container)[0]!.textContent).toMatch(/^amr\/0 · \w+/);
    // And the screen point matches projecting the vehicle's position with the view's own camera.
    const p = fleet.vehicles[0]!.pos;
    const ndc = new Vector3(p.x, p.y + 2, p.z).project(v.camera);
    expect(Math.abs(later.x - (ndc.x * 0.5 + 0.5) * W)).toBeLessThanOrEqual(1);
    expect(Math.abs(later.y - (-ndc.y * 0.5 + 0.5) * H)).toBeLessThanOrEqual(1);
  });

  it('a marker behind the camera or off screen is hidden, and comes back', () => {
    const { v, container, crew, sim } = scene();
    v.setMarkers(agentMarkers([crew]));
    const home = crew.members[0]!.pos;
    // Looking away from the person (they are behind the camera).
    v.setCamera({ x: home.x, y: 2, z: home.z - 5 }, { x: home.x, y: 2, z: home.z - 30 });
    v.seek(sim.time);
    expect(markerEls(container)[0]!.style.visibility).toBe('hidden');
    v.setCamera({ x: home.x, y: 10, z: home.z + 15 }, { x: home.x, y: 2, z: home.z });
    v.seek(sim.time);
    expect(markerEls(container)[0]!.style.visibility).toBe('visible');
    expect(markerEls(container)[0]!.textContent).toBe('crew/0 · idle');
  });

  it('decision markers show the latest recorded assign over the vehicle, and none before the first decision', () => {
    const { v, container, fleet, log } = scene();
    v.setMarkers(combineMarkers(agentMarkers([fleet]), decisionMarkers(fleet, log, { color: 0x00aa00 })));
    v.seek(5);
    expect(log.records.some((r) => r.point === 'assign')).toBe(true);
    const texts = markerEls(container)
      .filter((e) => e.style.display === 'block')
      .map((e) => e.textContent);
    expect(texts).toHaveLength(2);
    expect(texts[1]).toMatch(/^→ pick \(\d+ s ago\)$/);
    const deco = markerEls(container)[1]!;
    expect(deco.style.borderLeft).toMatch(/solid/);
    expect(deco.style.borderLeft.replace(/\s/g, '')).toMatch(/3pxsolid(#00aa00|rgb\(0,170,0\))/);
    v.setMarkers(null);
    expect(markerEls(container).every((e) => e.style.display === 'none')).toBe(true);
    // The same run (same seed) before its first decision: nothing decided yet, so only the vehicle's marker.
    expect(log.records.find((r) => r.point === 'assign')!.t).toBeGreaterThan(0);
    const b = scene();
    b.v.setMarkers(combineMarkers(agentMarkers([b.fleet]), decisionMarkers(b.fleet, b.log)));
    expect(markerEls(b.container).filter((e) => e.style.display === 'block').map((e) => e.textContent)).toEqual(['amr/0 · idle']);
    b.v.setMarkers(null);
    expect(markerEls(b.container).every((e) => e.style.display === 'none')).toBe(true);
  });
});
