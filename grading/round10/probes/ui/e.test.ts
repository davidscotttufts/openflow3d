// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { BoxGeometry, Color, Group, Mesh, MeshStandardMaterial } from 'three';
import { Simulation, Timeline, buildScenario, Sink, Path, vec3 } from '../src/core/index.js';
import { FlowView, modelLibrary, exportUSDZ } from '../src/three/index.js';
import { flattenForExport } from '../src/three/usd.js';
import { CameraPath, applyCinemaScript } from '../src/cinema/index.js';
import { filmCentreScript, filmCentreSpec } from '../examples/cinema/film.js';
type Loose = any;
const say = (k: string, v: unknown) => console.log(`## ${k}:`, v);
const stub = () => ({ domElement: document.createElement('canvas'), setPixelRatio() {}, setSize() {}, render() {}, dispose() {}, capabilities: { maxTextureSize: 4096 }, shadowMap: { enabled: true }, info: { render: { calls: 0, triangles: 0 } } }) as Loose;
it('usd: tint false', () => {
  for (const tint of [true, false]) {
    const sim = new Simulation({ seed: 1 });
    const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(9, 0.8, 0)) }).connect(new Sink(sim, { id: 's' }));
    t.accept(sim.createLoad({ kind: 'tote' }));
    const g = new Group(); g.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ color: 0x884400 })));
    const v = new FlowView({ container: document.createElement('div'), source: sim, renderer: stub(), autoplay: false, models: modelLibrary({ load: { src: g, tint } } as Loose) } as Loose);
    v.seek(1);
    const m = v.loads.object.children.find((c: Loose) => c.count) as Loose; const c = new Color(); m.getColorAt(0, c);
    say(`tint ${tint}: on screen ${c.multiply(m.material.color).getHexString()}, exported`, (flattenForExport(v.loads.object).children[0] as Loose).material.color.getHexString());
    v.dispose();
  }
});
it('film: dispose after the view', () => {
  const spec = filmCentreSpec();
  const mk = () => new FlowView({ container: document.createElement('div'), source: new Timeline((sim) => buildScenario(sim, spec), { seed: spec.seed, dt: spec.dt, streams: spec.streams }), renderer: stub(), autoplay: false } as Loose);
  const v = mk(); const film = applyCinemaScript(v, filmCentreScript(), { scenario: spec });
  v.dispose(); try { film.dispose(); say('film.dispose after view.dispose', 'ok'); } catch (e) { say('film.dispose after view.dispose', String(e)); }
  const v2 = mk(); const f2 = applyCinemaScript(v2, filmCentreScript(), { scenario: spec }); f2.dispose(); f2.dispose(); say('twice ok', 1);
  // film camera + cycling views
  const f3 = applyCinemaScript(v2, filmCentreScript(), { scenario: spec });
  f3.cinema.renderAt(60); v2.setView('plan'); say('plan while directing', [v2.view, f3.cinema.directing, v2.controls.enabled]); v2.setView('orbit'); say('back to orbit: directing, controls', [f3.cinema.directing, v2.controls.enabled]);
  v2.select([...v2.sim.loads][0]!.id); f3.cinema.renderAt(61);
  f3.dispose(); v2.dispose();
}, 60000);
it('camera continuity', () => {
  const p = new CameraPath([
    { kind: 'orbit', start: 0, end: 10, around: [0, 0, 0], radius: 10, height: 5, from: 0, to: 90 },
    { kind: 'keys', start: 10, end: 20, keys: [{ at: 0, position: [10, 5, 0], target: [0, 0, 0] }, { at: 5, position: [0, 5, 10], target: [0, 0, 0] }, { at: 10, position: [-10, 5, 0], target: [0, 0, 0] }], transition: { blend: 3, arc: 4 } },
    { kind: 'orbit', start: 11, end: 30, around: 'x', radius: 20, height: 5, from: 350, to: 10, transition: { blend: 3 } },
  ] as Loose);
  let max = 0, at = 0; let prev: Loose = null;
  for (let t = -5; t < 40; t += 0.01) { const q = p.at(t).position; if (prev) { const d = Math.hypot(q.x - prev.x, q.y - prev.y, q.z - prev.z); if (d > max) { max = d; at = t; } } prev = q; }
  say('camera max step per 10 ms', [max, at]);
});
