// @vitest-environment jsdom
// openflow3d/layers in a page: the layer bar's buttons follow the layers, and the measuring tool measures two clicks.
import { describe, expect, it } from 'vitest';
import { Group, PerspectiveCamera } from 'three';
import { LayerSet, layerBar, measureTool } from '../src/layers/index.js';

describe('layer bar', () => {
  it('has a pressed button per layer, toggles, and follows changes made elsewhere', () => {
    const host = document.createElement('div');
    const set = new LayerSet().add('tracks', 'Tracks', new Group()).add('areas', 'Areas', new Group());
    const remove = layerBar(host, set);
    const buttons = [...host.querySelectorAll('button')];
    expect(host.querySelector('[role=toolbar]')!.getAttribute('aria-label')).toBe('Layers');
    expect(buttons.map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['Tracks', 'true'], ['Areas', 'true']]);
    buttons[0]!.click();
    expect(set.shown('tracks')).toBe(false);
    expect(buttons[0]!.getAttribute('aria-pressed')).toBe('false');
    set.show('areas', false);
    expect(buttons[1]!.getAttribute('aria-pressed')).toBe('false');
    remove();
    expect(host.children.length).toBe(0);
  });
});

describe('measuring tool', () => {
  it('measures between two clicks on the floor, and clears on Escape', () => {
    const canvas = document.createElement('div');
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON: () => ({}) });
    const cam = new PerspectiveCamera(90, 1, 0.1, 1000);
    cam.position.set(0, 10, 0.0001);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    const got: (number | null)[] = [];
    const stop = measureTool(canvas, cam, (m) => void got.push(m ? Math.round(m.floor * 1000) / 1000 : null));
    const click = (x: number, y: number) => canvas.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y }));
    click(100, 100); // centre: under the camera
    click(200, 100); // right edge: 90° field, 10 m up, so 10 m to the side
    expect(got).toEqual([null, 10]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(got.at(-1)).toBeNull();
    stop();
    click(100, 100);
    expect(got.length).toBe(3);
  });
});
