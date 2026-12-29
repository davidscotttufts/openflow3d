// @vitest-environment jsdom
// The layout editor in a page (openflow3d/editor/three and /react): toolbar,
// palette, item list, properties panel, problems, keyboard, pointer, Run and
// back, with a stand-in for the 3D view (jsdom has no WebGL).
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LayoutModel, emptyLayout } from '../src/editor/index.js';
import { type EditorView, type LayoutEditor as Handle, mountLayoutEditor } from '../src/editor/three.js';
import { LayoutEditor } from '../src/editor/react/index.js';
import type { FlowViewOptions } from '../src/three/index.js';
import type { StationSpec } from '../src/core/index.js';

/** A stand-in FlowView: records what the editor asks of it. */
function fakeViews() {
  const made: { opts: FlowViewOptions; view: EditorView; disposed: boolean; modes: string[]; frame: (() => void) | null; orbit: Set<() => void> }[] = [];
  const createView = (opts: FlowViewOptions): EditorView => {
    // Views share one canvas: the old one must be gone first (its dispose puts back the canvas style the new one sets).
    if (made.some((r) => !r.disposed)) throw new Error('a view was made while another was still live');
    const rec = { opts, view: null as unknown as EditorView, disposed: false, modes: [] as string[], frame: null as (() => void) | null, orbit: new Set<() => void>() };
    const v3 = () => ({ x: 0, y: 50, z: 0, set(x: number, y: number, z: number) { Object.assign(this, { x, y, z }); } });
    rec.view = {
      plan: { left: -1, right: 1, top: 1, bottom: -1, zoom: 1, position: v3(), lookAt() {}, updateProjectionMatrix() {} },
      controls: { target: v3(), update() {}, addEventListener: (_: string, f: () => void) => rec.orbit.add(f), removeEventListener: (_: string, f: () => void) => rec.orbit.delete(f) },
      renderAt() {},
      setView(this: { view: string }, m: string) { rec.modes.push(m); this.view = m; },
      dispose() { rec.disposed = true; },
      play(this: { playing: boolean }) { this.playing = true; },
      pause(this: { playing: boolean }) { this.playing = false; },
      on(_: string, fn: () => void) { rec.frame = fn; return () => (rec.frame = null); },
      playing: !!opts.autoplay,
      speed: 1,
      view: 'orbit',
      time: 0,
    } as unknown as EditorView;
    made.push(rec);
    return rec.view;
  };
  return { made, createView };
}

let host: HTMLDivElement;
let ed: Handle | null = null;
const mount = (opts: Parameters<typeof mountLayoutEditor>[1] = {}) => {
  host = document.createElement('div');
  document.body.append(host);
  ed = mountLayoutEditor(host, { preview: false, settle: 0, ...opts });
  return ed;
};
afterEach(() => {
  ed?.dispose();
  ed = null;
  host?.remove();
  cleanup();
});
const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel)!;
const byText = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!;
const live = () => q('[role=status]').textContent;
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(q('svg'), { key: k, ...init });

describe('layout editor in a page', () => {
  it('has a named toolbar, palette, drawing area, items, properties and problems', () => {
    mount();
    expect(q('[role=toolbar]').getAttribute('aria-label')).toBe('Layout tools');
    const svg = q('svg');
    expect(svg.getAttribute('role')).toBe('application');
    expect(svg.getAttribute('tabindex')).toBe('0');
    expect(document.getElementById(svg.getAttribute('aria-describedby')!)!.textContent).toMatch(/Arrow keys move the selection/);
    expect([...host.querySelectorAll('[data-kind]')].map((b) => b.getAttribute('data-kind'))).toEqual(['track', 'source', 'sink', 'station', 'aisle', 'workstation', 'sorter', 'palletizer', 'depalletizer', 'dock', 'fleet', 'crew']);
    expect([...host.querySelectorAll('[data-id]')].map((b) => b.textContent)).toEqual(['in (Source)', 'track-1 (Track)', 'out (Sink)']);
    expect(host.textContent).toMatch(/Select an item to see its properties/);
    expect(host.textContent).toMatch(/No problems: the scenario is valid/);
  });

  it('has no axe-core violations with an item selected and a problem shown', async () => {
    const e = mount();
    e.model.select('track-1');
    e.model.setField('track-1', 'speed', -1);
    const axe = (await import('axe-core')).default;
    const result = await axe.run(host, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] }, rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`)).toEqual([]);
  });

  it('has no axe-core violations while running, with the run controls showing', async () => {
    const { createView } = fakeViews();
    const e = mount({ createView, preview: true });
    e.run();
    const axe = (await import('axe-core')).default;
    const result = await axe.run(host, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] }, rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`)).toEqual([]);
  });

  it('places equipment from the palette, selects it, and shows its fields from the schema', () => {
    const e = mount();
    fireEvent.click(q('[data-kind=station]'));
    expect(e.model.selection).toBe('station-1');
    expect(live()).toBe('Added station-1');
    expect(q('[data-id="station-1"]').getAttribute('aria-current')).toBe('true');
    const cap = host.querySelector<HTMLInputElement>('[id$="-f-capacity"]')!;
    expect(cap.type).toBe('number');
    expect(cap.getAttribute('step')).toBe('1');
    expect(cap.getAttribute('min')).toBe('1');
    const op = host.querySelector<HTMLSelectElement>('[id$="-f-operator"]')!;
    expect([...op.options].map((o) => o.value)).toEqual(['', 'human', 'none']);
    expect(host.querySelector('legend')!.textContent).toBe('position *');
    fireEvent.change(cap, { target: { value: '3' } });
    expect((e.model.node('station-1') as StationSpec).capacity).toBe(3);
  });

  it('a bad value is marked on its field and listed as a problem; Run refuses until it is fixed', () => {
    const { made, createView } = fakeViews();
    const e = mount({ createView });
    e.model.select('out');
    fireEvent.click(q('[data-kind=station]'));
    const pt = host.querySelector<HTMLTextAreaElement>('[id$="-f-processTime"]')!;
    pt.focus();
    fireEvent.change(pt, { target: { value: 'soon' } });
    const again = host.querySelector<HTMLTextAreaElement>('[id$="-f-processTime"]')!;
    expect(again.getAttribute('aria-invalid')).toBe('true');
    const notes = again.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)!.textContent);
    expect(notes.join(' ')).toMatch(/distribution|number/);
    // Focus stays on the field after the redraw.
    expect(document.activeElement).toBe(again);
    expect(q('[aria-labelledby$="-probs"]').textContent).toMatch(/1 error/);
    expect(e.run()).toBe(false);
    expect(live()).toBe('Fix 1 error first');
    expect(made).toHaveLength(0);
    // The problem's button selects the item and focuses the field.
    e.model.select(null);
    fireEvent.click([...host.querySelectorAll<HTMLButtonElement>('.of3d-ed-err')].find((b) => /processTime/.test(b.textContent!))!);
    expect(e.model.selection).toBe('station-1');
    fireEvent.change(host.querySelector('[id$="-f-processTime"]')!, { target: { value: '30' } });
    expect(e.run()).toBe(true);
  });

  it('keyboard: arrows nudge by the grid, R turns, Delete removes, Ctrl+Z and Shift+Ctrl+Z undo and redo', () => {
    const e = mount({ grid: 1 });
    fireEvent.click(q('[data-id="out"]'));
    expect(live()).toBe('out selected (Sink)');
    key('ArrowRight');
    expect(e.model.node('out')).toMatchObject({ position: [7.6, 0.8, 0] });
    expect(live()).toBe('out at x 7.6, z 0');
    key('ArrowDown', { shiftKey: true });
    expect(e.model.node('out')).toMatchObject({ position: [7.6, 0.8, 10] });
    key('z', { ctrlKey: true });
    key('z', { metaKey: true });
    expect(e.model.node('out')).toMatchObject({ position: [6.6, 0.8, 0] });
    key('Z', { ctrlKey: true, shiftKey: true });
    expect(e.model.node('out')).toMatchObject({ position: [7.6, 0.8, 0] });
    key('y', { ctrlKey: true });
    expect(e.model.node('out')).toMatchObject({ position: [7.6, 0.8, 10] });
    e.model.select('track-1');
    key('r');
    expect(e.model.node('track-1')).toMatchObject({ path: { heading: 15 } });
    key('R', { shiftKey: true });
    expect(e.model.node('track-1')).toMatchObject({ path: { heading: 105 } });
    key('d', { ctrlKey: true });
    expect(e.model.selection).toBe('track-2');
    key('Delete');
    expect(e.model.node('track-2')).toBeUndefined();
    expect(live()).toBe('Deleted track-2');
    key('Escape');
    expect(e.model.selection).toBeNull();
    // Keys typed in a field are the field's.
    e.model.select('out');
    const x = host.querySelector<HTMLInputElement>('[id$="-f-position-x"]')!;
    fireEvent.keyDown(x, { key: 'Delete' });
    expect(e.model.node('out')).toBeDefined();
  });

  it('buttons: undo and redo follow the history; delete and duplicate need a selection', () => {
    const e = mount();
    expect(byText('Undo').disabled).toBe(true);
    expect(byText('Delete').disabled).toBe(true);
    e.model.select('out');
    expect(byText('Delete').disabled).toBe(false);
    fireEvent.click(byText('Duplicate'));
    expect(byText('Undo').title).toBe('Duplicate out');
    fireEvent.click(byText('Undo'));
    expect(live()).toBe('Undone: Duplicate out');
    expect(byText('Redo').disabled).toBe(false);
    fireEvent.click(byText('Redo'));
    expect(e.model.node('out-1')).toBeDefined();
  });

  it('renames through the id field and connects through the exits list', () => {
    const e = mount();
    e.model.select('track-1');
    fireEvent.change(host.querySelector('[id$="-f-id"]')!, { target: { value: 'belt' } });
    expect(e.model.selection).toBe('belt');
    expect(e.model.node('in')).toMatchObject({ output: 'belt' });
    // A taken id is refused, with the reason announced.
    fireEvent.change(host.querySelector('[id$="-f-id"]')!, { target: { value: 'out' } });
    expect(live()).toMatch(/"out" is already used/);
    expect(e.model.node('belt')).toBeDefined();
    fireEvent.click(q('[data-kind=sink]'));
    e.model.select('belt');
    const pick = host.querySelector<HTMLSelectElement>('select[aria-label="Add exit"]')!;
    fireEvent.change(pick, { target: { value: 'sink-1' } });
    fireEvent.click(byText('Add exit'));
    expect(e.model.node('belt')).toMatchObject({ exits: ['out', 'sink-1'] });
    fireEvent.click(q('button[aria-label="Remove exit out"]'));
    expect(e.model.node('belt')).toMatchObject({ exits: ['sink-1'] });
  });

  it('pointer: drag an item to move it (snapped, one undo step); drag a track end onto a start to connect', () => {
    const e = mount({ grid: 0.5 });
    const vp = e.viewport;
    const at = (p: [number, number]) => vp.toScreen(p);
    const ptr = (type: string, p: [number, number], init: MouseEventInit = {}) => q('svg').dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: p[0], clientY: p[1], ...init }));
    ptr('pointerdown', at([6.6, 0]));
    ptr('pointermove', at([7.7, 1.1]));
    ptr('pointermove', at([8.6, 2.1]));
    ptr('pointerup', at([8.6, 2.1]));
    expect(e.model.node('out')).toMatchObject({ position: [8.5, 0.8, 2] });
    expect(e.model.history).toHaveLength(1);
    expect(live()).toBe('out at x 8.5, z 2');
    e.model.undo();
    // A new track, then the first one's end dragged onto its start.
    e.model.drawTrack([10, 4], [{ to: [14, 4] }]);
    ptr('pointerdown', at([6, 0]));
    ptr('pointermove', at([9.8, 3.9]));
    ptr('pointerup', at([9.8, 3.9]));
    expect(e.model.node('track-1')).toMatchObject({ exits: ['out', 'track-2'] });
    expect(live()).toBe('track-1 leads into track-2');
    // Merge and divert markers are drawn with a title.
    expect([...host.querySelectorAll('svg title')].map((x) => x.textContent)).toEqual(['divert: out, track-2']);
    // A click on empty floor clears the selection.
    ptr('pointerdown', at([30, 30]));
    ptr('pointerup', at([30, 30]));
    expect(e.model.selection).toBeNull();
  });

  it('pointer: an end dragged over a port and let go elsewhere joins nothing, and says nothing of a join', () => {
    const e = mount({ grid: 0.5 });
    const at = (p: [number, number]) => e.viewport.toScreen(p);
    const ptr = (type: string, p: [number, number]) => q('svg').dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: p[0], clientY: p[1] }));
    e.model.drawTrack([10, 4], [{ to: [14, 4] }]);
    ptr('pointerdown', at([6, 0]));
    ptr('pointermove', at([9.9, 3.9]));
    ptr('pointermove', at([8, 6]));
    ptr('pointerup', at([8, 6]));
    expect(e.model.node('track-1')).toMatchObject({ exits: ['out'] });
    expect(live()).not.toMatch(/leads into/);
    expect(e.model.history).toHaveLength(2);
  });

  it('draws a track with clicks; Shift makes an arc; Enter finishes; Escape stops', () => {
    const e = mount({ grid: 1 });
    e.setTool('track');
    expect(byText('Draw track').getAttribute('aria-pressed')).toBe('true');
    const at = (p: [number, number]) => e.viewport.toScreen(p);
    const click = (p: [number, number], shiftKey = false) => q('svg').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: at(p)[0], clientY: at(p)[1], detail: 1, shiftKey }));
    click([6, 0]);
    click([8, 2], true);
    click([8, 5]);
    key('Enter');
    const id = e.model.selection!;
    expect(e.model.node(id)).toMatchObject({ path: { start: [6, 0.8, 0], segments: [{ arc: [2, 90] }, { straight: 3 }] } });
    expect(e.model.node('track-1')).toMatchObject({ exits: ['out', id] });
    click([20, 20]);
    click([25, 20]);
    key('Escape');
    expect(e.model.scenario.nodes).toHaveLength(4);
    key('Escape');
    expect(e.tool).toBe('select');
  });

  it('Run plays the edited layout in the same place and comes back', () => {
    const { made, createView } = fakeViews();
    const e = mount({ createView, preview: true });
    // The 3D plan under the editor: a paused view in plan view.
    expect(made).toHaveLength(1);
    expect(made[0]!.opts).toMatchObject({ autoplay: false, keyboard: false });
    expect(made[0]!.modes).toEqual(['plan']);
    const [hw] = e.viewport.halfSize();
    expect(made[0]!.view.plan.right).toBeCloseTo(hw, 9);
    expect(e.run()).toBe(true);
    expect(e.mode).toBe('run');
    expect(host.querySelector('.of3d-ed')!.getAttribute('data-mode')).toBe('run');
    expect(made).toHaveLength(2);
    expect(made[0]!.disposed).toBe(true);
    expect(made[1]!.opts).toMatchObject({ autoplay: true, keyboard: true });
    expect(byText('Back to editing')).toBeDefined();
    expect(live()).toBe('Running the edited layout');
    // Edits wait while it runs.
    key('Delete');
    fireEvent.click(byText('Back to editing'));
    expect(e.mode).toBe('edit');
    expect(made[1]!.disposed).toBe(true);
    expect(made).toHaveLength(3);
    // After an edit (and the settle time), the plan view is rebuilt.
    e.model.move('out', [1, 0]);
    e.flush();
    expect(made).toHaveLength(4);
    e.dispose();
    expect(made[3]!.disposed).toBe(true);
    expect(host.children).toHaveLength(0);
  });

  it('view controls: zoom buttons, Fit and 3D look are named, reachable and show their keys', () => {
    const { made, createView } = fakeViews();
    const e = mount({ createView, preview: true });
    const zin = q<HTMLButtonElement>('[aria-label="Zoom in"]');
    const zout = q<HTMLButtonElement>('[aria-label="Zoom out"]');
    const look = byText('3D look') as HTMLButtonElement;
    for (const b of [zin, zout, byText('Fit'), look]) {
      expect(b.tagName).toBe('BUTTON');
      expect(b.tabIndex).toBe(0);
      expect(b.disabled).toBe(false);
      expect(b.closest('[role=toolbar]')).not.toBeNull();
    }
    expect(zin.title).toBe('Zoom in (+)');
    expect(zout.title).toBe('Zoom out (−)');
    expect(byText('Fit').title).toBe('Fit (F)');
    expect(look.title).toBe('3D look (V)');
    expect(look.getAttribute('aria-pressed')).toBe('false');
    // The zoom buttons zoom the plan about its middle, and the 3D plan follows.
    const s0 = e.viewport.scale;
    fireEvent.click(zin);
    expect(e.viewport.scale).toBeCloseTo(s0 * 1.25, 9);
    expect(made[0]!.view.plan.right).toBeCloseTo(e.viewport.halfSize()[0], 9);
    fireEvent.click(zout);
    fireEvent.click(zout);
    expect(e.viewport.scale).toBeCloseTo(s0 * 0.8, 9);
    // F fits again.
    key('f');
    expect(e.viewport.scale).toBeCloseTo(s0, 9);
  });

  it('3D look: the preview turns to an orbit view, the plan and edit tools wait, and it comes back to the plan', () => {
    const { made, createView } = fakeViews();
    const e = mount({ createView, preview: true });
    const look = byText('3D look') as HTMLButtonElement;
    fireEvent.click(look);
    expect(made[0]!.modes).toEqual(['plan', 'orbit']);
    expect(look.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('.of3d-ed')!.hasAttribute('data-look')).toBe(true);
    expect(live()).toMatch(/^The layout in 3D/);
    for (const name of ['Select', 'Draw track', 'Fit', 'Open scenario']) expect((byText(name) as HTMLButtonElement).disabled).toBe(true);
    expect(q<HTMLButtonElement>('[aria-label="Zoom in"]').disabled).toBe(true);
    expect(q('.of3d-ed-pal').hasAttribute('inert')).toBe(true);
    expect(q('.of3d-ed-side').hasAttribute('inert')).toBe(true);
    // The orbit redraws the paused view as it moves.
    expect(made[0]!.orbit.size).toBe(1);
    // Edit keys wait; nothing moves or goes.
    e.model.select('in');
    key('Delete');
    expect(e.model.node('in')).toBeDefined();
    // Escape (or V, or the button) returns to the plan, also from the 3D view after a drag on it (the stage keeps focus).
    expect(q('.of3d-ed-stage').tabIndex).toBe(-1);
    fireEvent.keyDown(q('.of3d-ed-stage'), { key: 'Escape' });
    expect(made[0]!.modes).toEqual(['plan', 'orbit', 'plan']);
    expect(look.getAttribute('aria-pressed')).toBe('false');
    expect(made[0]!.orbit.size).toBe(0);
    expect((byText('Fit') as HTMLButtonElement).disabled).toBe(false);
    expect(q('.of3d-ed-pal').hasAttribute('inert')).toBe(false);
    key('v');
    expect(made[0]!.modes.at(-1)).toBe('orbit');
    // Run leaves the 3D look first.
    expect(e.run()).toBe(true);
    expect(made[0]!.modes.at(-1)).toBe('plan');
    expect(host.querySelector('.of3d-ed')!.hasAttribute('data-look')).toBe(false);
  });

  it('3D look from the host: look(on), looking and onLook, the same as the V key', () => {
    const { made, createView } = fakeViews();
    const seen: boolean[] = [];
    const e = mount({ createView, preview: true, onLook: (on) => seen.push(on) });
    expect(e.looking).toBe(false);
    e.look(true);
    expect(e.looking).toBe(true);
    expect(made[0]!.modes.at(-1)).toBe('orbit');
    expect(q('.of3d-ed').hasAttribute('data-look')).toBe(true);
    e.look(true); // already on: nothing more
    key('v');
    expect(e.looking).toBe(false);
    e.look(true);
    expect(e.run()).toBe(true); // Run ends the look, and says so
    expect(e.looking).toBe(false);
    e.look(true); // not while running
    expect(e.looking).toBe(false);
    expect(seen).toEqual([true, false, true, false]);
  });

  it('onViewDispose: called with each view before it is freed, while it still works', () => {
    const { made, createView } = fakeViews();
    const before: { live: boolean; index: number }[] = [];
    const e = mount({ createView, preview: true, onViewDispose: (v) => before.push({ live: !made.find((r) => r.view === v)!.disposed, index: made.findIndex((r) => r.view === v) }) });
    expect(made.length).toBe(1);
    e.run(); // the preview goes, the run's view comes
    e.restart();
    e.edit();
    e.dispose();
    expect(before.map((b) => b.index)).toEqual(made.map((_, i) => i));
    expect(before.every((b) => b.live)).toBe(true);
    expect(made.every((r) => r.disposed)).toBe(true);
  });

  it('3D look needs the 3D view under the plan', () => {
    mount({ preview: false });
    const look = byText('3D look') as HTMLButtonElement;
    expect(look.disabled).toBe(true);
    key('v');
    expect(look.getAttribute('aria-pressed')).toBe('false');
  });

  it('running: play and pause, speed, clock, restart and the view switch drive the view', () => {
    const { made, createView } = fakeViews();
    const e = mount({ createView, preview: true });
    e.run();
    const v = made[1]!.view as EditorView & { playing: boolean; speed: number; time: number; view: string };
    const play = byText('Pause');
    expect(play.title).toBe('Play / Pause (Space)');
    fireEvent.click(play);
    expect(v.playing).toBe(false);
    expect(play.textContent).toBe('Play');
    fireEvent.click(play);
    expect(v.playing).toBe(true);
    expect(play.textContent).toBe('Pause');
    const speed = q<HTMLSelectElement>('select');
    expect(speed.closest('label')!.textContent).toMatch(/^Speed/);
    fireEvent.change(speed, { target: { value: '20' } });
    expect(v.speed).toBe(20);
    // The view's own keys change it too: the controls follow its frames.
    v.speed = 100;
    v.time = 3725;
    made[1]!.frame!();
    expect(speed.value).toBe('100');
    expect(q('[role=timer]').textContent).toBe('01:02:05');
    expect(q('[role=timer]').getAttribute('aria-label')).toBe('Time');
    const group = q('[role=group][aria-label=View]');
    const [plan, orbit, walk] = [...group.querySelectorAll('button')];
    expect([plan, orbit, walk].map((b) => b!.textContent)).toEqual(['Plan', '3D', 'Walk']);
    expect(plan!.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(orbit!);
    expect(made[1]!.modes.at(-1)).toBe('orbit');
    expect(orbit!.getAttribute('aria-pressed')).toBe('true');
    expect(plan!.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(walk!);
    expect(made[1]!.modes.at(-1)).toBe('walk');
    // Restart builds the run again from 0, keeping the view and the speed.
    fireEvent.click(byText('Restart'));
    expect(made[1]!.disposed).toBe(true);
    expect(made[1]!.frame).toBeNull();
    expect(made).toHaveLength(3);
    expect(made[2]!.modes).toEqual(['plan', 'walk']);
    expect((made[2]!.view as unknown as { speed: number }).speed).toBe(100);
    expect(q('[role=timer]').textContent).toBe('00:00:00');
    // The run controls show only while running.
    fireEvent.click(byText('Back to editing'));
    expect(getComputedStyle(byText('Restart')).display).toBe('none');
  });

  it('running with reduced motion starts paused', () => {
    const { made, createView } = fakeViews();
    const e = mount({ createView, preview: true, viewOptions: { reducedMotion: true } });
    e.run();
    expect(made[1]!.opts).toMatchObject({ autoplay: false, keyboard: true });
    expect(byText('Play')).toBeDefined();
  });

  it('view controls take their text from the strings', () => {
    const { createView } = fakeViews();
    const e = mount({ createView, preview: true, strings: { zoomIn: 'Vergrößern', look: '3D-Ansicht', play: 'Abspielen', pause: 'Anhalten', restart: 'Neu starten', viewGroup: 'Ansicht', viewPlan: 'Grundriss', viewWalk: 'Gehen', speed: 'Tempo', time: 'Zeit' } });
    expect(q('[aria-label="Vergrößern"]').title).toBe('Vergrößern (+)');
    expect(byText('3D-Ansicht')).toBeDefined();
    e.run();
    expect(byText('Anhalten')).toBeDefined();
    expect(byText('Neu starten')).toBeDefined();
    expect(byText('Grundriss')).toBeDefined();
    expect(byText('Gehen')).toBeDefined();
    expect(q('[role=group][aria-label=Ansicht]')).toBeDefined();
    expect(q('select').closest('label')!.textContent).toMatch(/^Tempo/);
    expect(q('[role=timer]').getAttribute('aria-label')).toBe('Zeit');
  });

  it('exports JSON, loads a model, and calls onChange', () => {
    const onExport = vi.fn();
    const onChange = vi.fn();
    const model = new LayoutModel(emptyLayout('Mine'));
    const e = mount({ model, onExport, onChange });
    expect(e.model).toBe(model);
    fireEvent.click(byText('Export JSON'));
    expect(JSON.parse(onExport.mock.calls[0]![0])).toEqual(emptyLayout('Mine'));
    model.move('out', [1, 0]);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0]).toBe(model.scenario);
  });

  it('refuses bad options, naming them', () => {
    expect(() => mountLayoutEditor(null as unknown as HTMLElement)).toThrow(/container must be an HTML element/);
    const d = document.createElement('div');
    expect(() => mountLayoutEditor(d, { strings: { nope: 'x' } as never })).toThrow(/strings.nope is not an editor string/);
    expect(() => mountLayoutEditor(d, { strings: { run: 3 } as never })).toThrow(/strings.run must be text/);
    expect(() => mountLayoutEditor(d, { settle: -1 })).toThrow(/settle must be milliseconds/);
    expect(d.children).toHaveLength(0);
  });

  it('translates', () => {
    mount({ strings: { run: 'Starten', kinds: { station: 'Arbeitsplatz' } } });
    expect(byText('Starten')).toBeDefined();
    expect(q('[data-kind=station]').textContent).toBe('Arbeitsplatz');
    expect(q('[data-kind=sink]').textContent).toBe('Sink');
  });
});

describe('<LayoutEditor>', () => {
  it('mounts, reports changes, gives its handle, and goes away on unmount', () => {
    const onChange = vi.fn();
    const handles: (Handle | null)[] = [];
    const { made, createView } = fakeViews();
    const r = render(<LayoutEditor scenario={emptyLayout()} createView={createView} settle={0} onChange={onChange} editorRef={(h) => handles.push(h)} />);
    expect(made).toHaveLength(1);
    expect(r.container.querySelector('[role=toolbar]')).not.toBeNull();
    act(() => {
      fireEvent.click(r.container.querySelector('[data-kind=sink]')!);
    });
    expect(onChange).toHaveBeenCalled();
    expect(handles[0]!.model.node('sink-1')).toBeDefined();
    const model = handles[0]!.model;
    const box = r.container.firstElementChild!;
    r.unmount();
    expect(handles.at(-1)).toBeNull();
    // The editor is disposed: its 3D view goes, its page is taken down, and model changes no longer reach it.
    expect(made.every((v) => v.disposed)).toBe(true);
    expect(box.children).toHaveLength(0);
    onChange.mockClear();
    model.move('out', [1, 0]);
    expect(onChange).not.toHaveBeenCalled();
  });
});
