// @vitest-environment jsdom
// Placing, dragging and aiming cameras on the layout editor's plan
// (openflow3d/cameras attachCameraEditor), and its export without sensitive cameras.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type LayoutEditor, mountLayoutEditor } from '../src/editor/three.js';
import { attachCameraEditor, type CameraEditor, type CamerasFile } from '../src/cameras/index.js';
import { siteCameras, siteScenario } from './helpers/cameras-site.js';

let host: HTMLDivElement;
let ed: LayoutEditor | null = null;
let cams: CameraEditor | null = null;
// jsdom (31 on) throws from setPointerCapture for a pointer no real input made active, as the
// synthetic events here are; a browser's pointerdown always has one.
beforeEach(() => {
  vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  cams?.dispose();
  ed?.dispose();
  cams = null;
  ed = null;
  host?.remove();
});

function mount(file: CamerasFile = siteCameras(), opts: Parameters<typeof attachCameraEditor>[2] = {}) {
  host = document.createElement('div');
  document.body.append(host);
  ed = mountLayoutEditor(host, { preview: false, settle: 0, scenario: siteScenario() } as never);
  cams = attachCameraEditor(ed, host, { cameras: file, ...opts });
  return { ed, cams, vp: ed.viewport };
}
const fire = (el: Element, type: string, x: number, y: number) => el.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true }));

describe('camera editor on the plan', () => {
  it('draws each camera with a move dot and an aim handle, named for the keyboard', () => {
    mount();
    const items = [...host.querySelectorAll('svg.of3d-cam-ed [data-camera]')];
    // The attached camera rides its vehicle: it isn't drawn on the plan.
    expect(items.map((i) => i.getAttribute('data-camera'))).toEqual(['sec-south', 'trk-front', 'insp-pick']);
    expect(items[0]!.getAttribute('aria-label')).toBe('South wall (Security camera)');
    expect(items[0]!.querySelector('[data-part=move]')).toBeTruthy();
    expect(items[0]!.querySelector('[data-part=aim]')).toBeTruthy();
  });

  it('places a camera where the plan is clicked, then drags it and aims it in one undo step each', () => {
    const { cams, vp } = mount();
    const stage = host.querySelector('.of3d-ed-stage')!;
    const place = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Place camera')!;
    place.click();
    expect(place.getAttribute('aria-pressed')).toBe('true');
    const [sx, sy] = vp.toScreen([5, 3]);
    fire(stage, 'pointerdown', sx, sy);
    expect(cams.placing).toBe(false);
    const placed = cams.edits.cameras.at(-1)!;
    expect(placed).toMatchObject({ kind: 'security', position: [expect.closeTo(5, 9), 4, expect.closeTo(3, 9)] });
    const id = placed.id;
    // Drag the dot to (6, 2).
    const dot = host.querySelector(`[data-camera="${id}"] [data-part=move]`)!;
    fire(dot, 'pointerdown', sx, sy);
    const svg = host.querySelector('svg.of3d-cam-ed')!;
    for (const [x, z] of [[5.5, 2.5], [6, 2]] as const) fire(svg, 'pointermove', ...vp.toScreen([x, z]));
    fire(svg, 'pointerup', 0, 0);
    expect(cams.edits.cameras.find((c) => c.id === id)!.position).toEqual([expect.closeTo(6, 9), 4, expect.closeTo(2, 9)]);
    // Aim at (6, 8).
    const handle = host.querySelector(`[data-camera="${id}"] [data-part=aim]`)!;
    fire(handle, 'pointerdown', 0, 0);
    fire(svg, 'pointermove', ...vp.toScreen([6, 8]));
    fire(svg, 'pointerup', 0, 0);
    expect(cams.edits.aimOf(id).pan).toBeCloseTo(90, 6);
    // One undo per drag: aim, then move, then place.
    cams.edits.undo();
    // (Placed, it looked 6 m ahead along +x.)
    expect(cams.edits.cameras.find((c) => c.id === id)!.target).toEqual([expect.closeTo(11, 9), 0, expect.closeTo(3, 9)]);
    cams.edits.undo();
    expect(cams.edits.cameras.find((c) => c.id === id)!.position).toEqual([expect.closeTo(5, 9), 4, expect.closeTo(3, 9)]);
    cams.edits.undo();
    expect(cams.edits.cameras.some((c) => c.id === id)).toBe(false);
  });

  it('moves, turns and removes a camera from the keyboard', () => {
    const { cams } = mount();
    const item = host.querySelector('[data-camera="trk-front"]')!;
    item.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(cams.edits.cameras.find((c) => c.id === 'trk-front')!.position![0]).toBeCloseTo(-1.4, 9);
    const pan0 = cams.edits.aimOf('trk-front').pan;
    host.querySelector('[data-camera="trk-front"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
    expect(cams.edits.aimOf('trk-front').pan).toBeCloseTo(pan0 + 5, 9);
    host.querySelector('[data-camera="trk-front"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(cams.edits.cameras.some((c) => c.id === 'trk-front')).toBe(false);
  });

  it('exports the cameras file without sensitive cameras unless the host allows them', () => {
    const out: string[] = [];
    mount(siteCameras(), { onExport: (j) => out.push(j) });
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Export cameras')!.click();
    expect(JSON.parse(out[0]!).list.map((c: { id: string }) => c.id)).toEqual(['trk-front', 'insp-pick', 'amr-cam']);
    cams!.dispose();
    ed!.dispose();
    host.remove();
    mount(siteCameras(), { onExport: (j) => out.push(j), includeSensitive: true });
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Export cameras')!.click();
    expect(JSON.parse(out[1]!).list).toHaveLength(4);
  });

  it('checks what it is given', () => {
    host = document.createElement('div');
    document.body.append(host);
    ed = mountLayoutEditor(host, { preview: false, settle: 0 } as never);
    expect(() => attachCameraEditor({} as never, host)).toThrow(/mounted layout editor/);
    expect(() => attachCameraEditor(ed!, document.createElement('div'))).toThrow(/no \.of3d-ed-stage/);
    expect(() => attachCameraEditor(ed!, host, { heigth: 3 } as never)).toThrow(/unknown option "heigth"/);
  });
});
