// @vitest-environment jsdom
// The panel of area figures and the tool that draws an area on the floor.
import { describe, expect, it } from 'vitest';
import { PerspectiveCamera } from 'three';
import { AreasEditor, LiveAreas, areaPanel, type AreasFile } from '../src/areas/index.js';
import { areaDrawTool } from '../src/areas/three.js';

describe('areaPanel', () => {
  it('lists each area with its figures, status, age and a history chart, and updates', () => {
    const file: AreasFile = { areas: 1, list: [{ id: 'pack', name: 'Pack <1>', polygon: [[0, 0], [4, 0], [4, 4]], figures: { oee: { label: 'OEE', unit: '%', good: 85, bad: 65 } } }, { id: 'yard', polygon: [[9, 0], [12, 0], [12, 4]] }] };
    const live = new LiveAreas(file);
    const host = document.createElement('div');
    let now = 0;
    const stop = areaPanel(host, live, { now: () => now });
    expect(host.querySelector('[data-area=pack] h3')!.textContent).toBe('Pack <1>');
    expect(host.querySelector('[data-area=yard] p')!.textContent).toBe('No figures');
    live.set('pack', 'oee', 0, 90);
    now = 120;
    live.set('pack', 'oee', 60, 70);
    const cells = [...host.querySelectorAll('[data-figure=oee] th, [data-figure=oee] td')].map((c) => c.textContent);
    expect(cells).toEqual(['OEE', '70.0 %', 'Warning', '', '1 min ago']);
    expect(host.querySelector('[data-figure=oee] svg path')).toBeTruthy();
    stop();
    expect(host.children.length).toBe(0);
  });
});

describe('areaDrawTool', () => {
  it('adds an area from clicked corners, closing on the first corner; Escape drops a draft', () => {
    const canvas = document.createElement('div');
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON: () => ({}) });
    const cam = new PerspectiveCamera(90, 1, 0.1, 1000);
    cam.position.set(0, 10, 0.0001);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    const ed = new AreasEditor();
    const drafts: number[] = [];
    const stop = areaDrawTool(canvas, cam, ed, { snap: 1, onDraft: (c) => void drafts.push(c.length) });
    const click = (x: number, y: number) => canvas.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y }));
    click(100, 100); // (0, 0)
    click(150, 100); // (5, 0)
    click(150, 150); // (5, 5)
    click(100, 100); // back on the first corner: closes
    expect(ed.value.list).toEqual([{ id: 'area-1', polygon: [[0, 0], [5, 0], [5, 5]] }]);
    click(120, 120);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(drafts).toEqual([1, 2, 3, 0, 1, 0]);
    stop();
  });

  it('takes the camera shown now from a function, and corners from the host with floorAt', () => {
    const canvas = document.createElement('div');
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON: () => ({}) });
    const cam = new PerspectiveCamera(90, 1, 0.1, 1000);
    cam.position.set(0, 10, 0.0001);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    let asked = 0;
    const ed = new AreasEditor();
    const stop = areaDrawTool(canvas, () => (asked++, cam), ed, { snap: 1 });
    const click = (x: number, y: number) => canvas.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y }));
    click(100, 100);
    click(150, 100);
    click(150, 150);
    click(100, 100);
    expect(asked).toBe(4);
    expect(ed.value.list[0]!.polygon).toEqual([[0, 0], [5, 0], [5, 5]]);
    stop();
    const corners: [number, number][] = [[10, 0], [14, 0], [14, 3], [10, 0]];
    const stop2 = areaDrawTool(canvas, cam, ed, { floorAt: () => { const c = corners.shift()!; return { x: c[0], z: c[1] }; } });
    for (let i = 0; i < 4; i++) click(0, 0);
    expect(ed.value.list[1]).toEqual({ id: 'area-2', polygon: [[10, 0], [14, 0], [14, 3]] });
    stop2();
  });
});

