// @vitest-environment jsdom
// Round 15 grading fixes in the page: the area draw tool, the layer bar and the building modes.
import { describe, expect, it } from 'vitest';
import { Mesh, BoxGeometry, MeshStandardMaterial, Group, PerspectiveCamera } from 'three';
import { AreasEditor } from '../src/areas/index.js';
import { areaDrawTool } from '../src/areas/three.js';
import { LayerSet, layerBar, setBuildingMode } from '../src/layers/index.js';

const setup = () => {
  const canvas = document.createElement('div');
  document.body.append(canvas);
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON: () => ({}) });
  const cam = new PerspectiveCamera(90, 1, 0.1, 1000);
  cam.position.set(0, 10, 0.0001);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld(true);
  const click = (x: number, y: number) => canvas.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y }));
  return { canvas, cam, click };
};

describe('areaDrawTool', () => {
  it('leaves keys typed into a field elsewhere on the page alone', () => {
    const { canvas, cam, click } = setup();
    const ed = new AreasEditor();
    const drafts: number[] = [];
    const stop = areaDrawTool(canvas, cam, ed, { snap: 1, onDraft: (c) => void drafts.push(c.length) });
    click(100, 100);
    click(150, 100);
    const field = document.createElement('input');
    document.body.append(field);
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(drafts).toEqual([1, 2]);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    expect(drafts).toEqual([1, 2, 1]);
    stop();
  });

  it('keeps the draft and reports an area the editor refuses', () => {
    const { canvas, cam, click } = setup();
    const ed = new AreasEditor();
    const errors: string[] = [];
    const drafts: number[] = [];
    const stop = areaDrawTool(canvas, cam, ed, { snap: 1, onDraft: (c) => void drafts.push(c.length), onError: (e) => void errors.push(e.message) });
    // Three corners in a line: not an area.
    click(100, 100);
    click(120, 100);
    click(140, 100);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(errors.length).toBe(1);
    expect(ed.value.list).toEqual([]);
    expect(drafts.at(-1)).toBe(3);
    stop();
  });
});

describe('layerBar', () => {
  it('follows layers added and removed after it is made', () => {
    const set = new LayerSet().add('a', 'A', new Group());
    const host = document.createElement('div');
    const remove = layerBar(host, set);
    set.add('b', 'B', new Group());
    expect([...host.querySelectorAll('button')].map((b) => b.dataset.layer)).toEqual(['a', 'b']);
    set.remove('a');
    expect([...host.querySelectorAll('button')].map((b) => b.dataset.layer)).toEqual(['b']);
    remove();
  });
});

describe('setBuildingMode', () => {
  it('reuses its solid and see-through materials instead of making new ones each call', () => {
    const m = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    setBuildingMode([m], 'transparent');
    const glass = m.material;
    setBuildingMode([m], 'solid');
    setBuildingMode([m], 'transparent');
    expect(m.material).toBe(glass);
    setBuildingMode([m], 'color');
    expect(m.material).toBeInstanceOf(MeshStandardMaterial);
  });
});
