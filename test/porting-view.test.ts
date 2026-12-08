// @vitest-environment jsdom
// FlowView warns about model slots it will never draw: unknown names and node:<id> for missing nodes.
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Path, Simulation, Sink, Station, vec3 } from '../src/core/index.js';
import { FlowView, modelLibrary } from '../src/three/index.js';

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

afterEach(() => vi.restoreAllMocks());

describe('FlowView model slot warnings', () => {
  it('setModels warns about node:<id> for a node not in the simulation, with did-you-mean', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sim = new Simulation({ seed: 1 });
    const sink = new Sink(sim, { id: 'sink' });
    const st = new Station(sim, { id: 'station1', position: vec3(5, 0.8, 0), processTime: 3, output: sink });
    sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) }).connect(st);
    const container = document.createElement('div');
    document.body.append(container);
    const g = new Group();
    g.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
    const view = new FlowView({ container, source: sim, renderer: stubRenderer(), autoplay: false, models: modelLibrary({ 'node:station1': { src: g } }) });
    expect(warn).not.toHaveBeenCalled();
    const typo = modelLibrary({ 'node:statoin1': { src: g } });
    warn.mockClear();
    view.setModels(typo);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/"node:statoin1" names node "statoin1", which is not in the scenario \(did you mean "node:station1"\?\)/));
    view.dispose();
  });
});
