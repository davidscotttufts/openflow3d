// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { BoxGeometry, Color, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, MeshBasicMaterial } from 'three';
import { Simulation, Timeline, buildScenario, Sink, Station, Path, vec3 } from '../src/core/index.js';
import { FlowView, modelLibrary } from '../src/three/index.js';
import { flattenForExport } from '../src/three/usd.js';
import { CameraPath, filmEdit, validateCinema } from '../src/cinema/index.js';
type Loose = any;
const say = (k: string, v: unknown) => console.log(`## ${k}:`, v);
const stub = () => ({ domElement: document.createElement('canvas'), setPixelRatio() {}, setSize() {}, render() {}, dispose() {}, shadowMap: {}, info: { render: { calls: 0, triangles: 0 } } }) as Loose;
it('usd of a modelled load keeps its colour', () => {
  const sim = new Simulation({ seed: 1 });
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(9, 0.8, 0)) }).connect(new Sink(sim, { id: 's' }));
  t.accept(sim.createLoad({ kind: 'tote' }));
  const g = new Group(); g.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ color: 0x884400 })));
  const v = new FlowView({ container: document.createElement('div'), source: sim, renderer: stub(), autoplay: false, models: modelLibrary({ load: { src: g } }) } as Loose);
  v.seek(1);
  const f = flattenForExport(v.loads.object);
  say('model colour 884400, exported', f.children.map((c: Loose) => [c.name, c.material.color.getHexString()]));
  const inst = new InstancedMesh(new BoxGeometry(), new MeshStandardMaterial({ color: 0x808080 }), 1); inst.setMatrixAt(0, new Matrix4()); inst.setColorAt(0, new Color(0xff0000));
  say('808080 x ff0000', (flattenForExport(inst).children[0] as Loose).material.color.getHexString());
  v.dispose();
});
it('camera random', () => {
  const shots: Loose = [
    { kind: 'orbit', start: 0, end: 10, around: [0, 0, 0], radius: 10, height: 5, from: 0, to: 90 },
    { kind: 'keys', start: 10, end: 20, keys: [{ t: 10, position: [10, 5, 0], target: [0, 0, 0] }, { t: 15, position: [0, 5, 10], target: [0, 0, 0] }, { t: 20, position: [-10, 5, 0], target: [0, 0, 0] }], transition: { blend: 3, arc: 4 } },
    { kind: 'crane', start: 25, end: 30, at: [5, 5], from: 1, to: 9, lookAt: [0, 0, 0] },
  ];
  let p: Loose; try { p = new CameraPath(shots); } catch (e) { say('camera', String(e)); return; }
  let max = 0; let prev: Loose = null; const bad: number[] = [];
  for (let t = -5; t < 40; t += 0.01) { const q = p.at(t); const v = [q.position.x, q.position.y, q.position.z]; if (!v.every(Number.isFinite)) bad.push(t); if (prev) { const d = Math.hypot(...v.map((x: number, i: number) => x - prev[i])); if (d > 0.5) say('jump', [t.toFixed(2), d]); max = Math.max(max, d); } prev = v; }
  say('camera max step, bad', [max, bad.length]);
});
it('film edit edges', () => {
  const e = filmEdit([{ from: 10, to: 20, rate: 2 }, { from: 100, to: 103 }]);
  say('edit', [-1, 0, 4.999, 5, 8, 99, NaN].map((s) => e.simTime(s)));
});
it('pause-play realtime in view: speed 0, huge dt, seek NaN', () => {
  const tl = new Timeline((s) => { new Sink(s, { id: 'k' }); }, { seed: 1 });
  const v = new FlowView({ container: document.createElement('div'), source: tl, renderer: stub(), autoplay: false } as Loose);
  for (const t of [NaN, Infinity, '5']) { try { v.seek(t as Loose); say('no throw', t); } catch (e) { say('seek', String(e)); } }
  v.seek(-5); say('t', v.time);
  v.dispose(); v.dispose();
  for (const f of ['play', 'pause', 'summary', 'announce'] as const) { try { (v as Loose)[f]('x'); } catch (e) { say(f + ' after dispose', String(e)); } }
});
