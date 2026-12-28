// The layout editor's state: the scenario being edited, the selection, the
// grid, and undo and redo over a list of edits. Plain TypeScript (no DOM, no
// three.js), so all of it runs and is tested in Node; the browser part
// (three.ts) only turns pointer and key events into calls on this.
import { Simulation } from '../core/simulation.js';
import { buildScenario } from '../scenario/build.js';
import { ScenarioError } from '../scenario/error.js';
import { SCENARIO_LIMITS } from '../scenario/limits.js';
import type { NodeSpec, ScenarioSpec, Segment, TrackSpec } from '../scenario/spec.js';
import { validateScenario } from '../scenario/validate.js';
import { type Edit, applyEdit } from './edits.js';
import { type FieldSpec, fieldsFor } from './fields.js';
import { type Footprint, type XZ, anchorOf, arcThrough, corners, dir, dist, distToSegment, footprint, inFootprint, pathStateAfter, placedPorts, tidy, tracePath } from './geometry.js';
import { type PaletteKind, extraPaletteKind, freshId, paletteKinds, template, usedIds } from './palette.js';

/** Options of a `LayoutModel`. */
export interface LayoutModelOptions {
  /** Grid size in metres that points snap to. Default 0.5. */
  grid?: number;
  /** Snap to the grid. Default true. */
  snap?: boolean;
  /** How close (metres) an end must come to another to snap onto it and connect. Default 0.6. */
  snapRadius?: number;
  /** Height (y, metres) of new tracks, sinks and stations. Default 0.8. */
  height?: number;
  /** How many steps undo keeps. Default 500. */
  historyLimit?: number;
}

/** One step of the history: what the person did, as edits. */
export interface HistoryEntry {
  /** A short description ("Move station-1"). */
  label: string;
  edits: readonly Edit[];
}

/** A problem with the scenario, tied to the node it is about (null for the scenario as a whole). */
export interface EditorIssue {
  /** The path in the scenario, as the validator gives it ("nodes[3].exits[0]"). */
  path: string;
  message: string;
  /** The node it is about, or null. */
  id: string | null;
  /** The field of that node ("exits"), or null. */
  field: string | null;
  /** Errors stop the scenario from running; warnings are layout hints. */
  severity: 'error' | 'warning';
  /**
   * What kind of problem it is, for showing it in another language (`message`
   * stays English). Always set; see `EditorIssueCode` for each code's `params`.
   */
  code?: EditorIssueCode;
  /** The parts of the message a translation needs (always set, maybe empty): see `EditorIssueCode`. */
  params?: Record<string, string>;
}

/**
 * The kinds of `EditorIssue`. Stable in 1.x: new codes may be added, none
 * renamed. `params.key` is the last name in `path` ("processTime").
 *
 * - `required`: a field that must be given is missing. Params: key.
 * - `unknownField`: a field the format doesn't have. Params: key.
 * - `unknownNode`: names a node that isn't there. Params: key, value (the name).
 * - `duplicateId`: two items share an id. Params: key, value (the id).
 * - `invalid`: any other value the validator turns down. Params: key.
 * - `buildFailed`: building the scenario failed in another way. Params: none.
 * - `trackNotJoined`: a track ends where another starts but doesn't lead into it. Params: to (that track's id).
 * - `trackLeadsNowhere`: a track has no exits. Params: none.
 * - `nothingLeadsIn`: nothing leads into a track. Params: none.
 */
export type EditorIssueCode = 'required' | 'unknownField' | 'unknownNode' | 'duplicateId' | 'invalid' | 'buildFailed' | 'trackNotJoined' | 'trackLeadsNowhere' | 'nothingLeadsIn';

/** Where one node leads into another. */
export interface Connection {
  from: string;
  to: string;
  /** The field that holds it: "exits" for a track, else "output", "sourceOutput", …, or "chutes"/"dropoffs". */
  via: string;
}

/** A place where flows meet (a merge: two or more lead into one) or split (a divert: one track leads into two or more). */
export interface Junction {
  kind: 'merge' | 'divert';
  /** The node where they meet (merge) or the track that splits (divert). */
  id: string;
  /** The other ends: what leads in (merge) or the exits (divert). */
  ids: string[];
  /** Where to draw it, if known. */
  at: XZ | null;
}

/** A point things can be connected at: a track's start (in) and end (out), a station's in and out, a sink's or machine's in. */
export interface Port {
  id: string;
  port: 'start' | 'end' | 'in' | 'out';
  at: XZ;
  /** Direction of flow there, in degrees, if known. */
  heading: number | null;
  /** Height of the point, if known (a track's end). */
  y: number | null;
}

/** Where a point snapped to: a port (an end to connect to), the grid, or nowhere. */
export interface SnapResult {
  point: XZ;
  target: Port | null;
  grid: boolean;
}

/** What is under a point: a node, and for a track which part (an end can be dragged to connect it). */
export interface Hit {
  id: string;
  part: 'body' | 'start' | 'end';
}

/** How a node looks in the plan, for drawing and picking. */
export interface ItemShape {
  id: string;
  type: NodeSpec['type'];
  /** The point it is moved and turned about. */
  anchor: XZ | null;
  /** A rectangle, for placed equipment. */
  footprint: Footprint | null;
  /** The corners of the footprint. */
  outline: XZ[] | null;
  /** The centre line of a track or sorter. */
  line: XZ[] | null;
  /** Width of a track (m). */
  width: number | null;
  /** A fleet's waypoints. */
  points: XZ[] | null;
  /** A fleet's lanes. */
  lanes: [XZ, XZ][] | null;
}

type Listener = (model: LayoutModel) => void;

interface Entry {
  label: string;
  edits: Edit[];
  before: ScenarioSpec;
  after: ScenarioSpec;
  selBefore: string | null;
  selAfter: string | null;
}

/** A deep copy of JSON data (a scenario is JSON). */
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const show = (v: unknown) => (typeof v === 'string' ? JSON.stringify(v) : v === undefined ? 'nothing' : (JSON.stringify(v) ?? String(v)));
const positive = (what: string, v: unknown, d: number): number => {
  if (v === undefined) return d;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new RangeError(`LayoutModel: ${what} must be a number > 0, got ${show(v)}`);
  return v;
};

/** An empty scenario to start a layout from: one source feeding a 6 m track into a sink. */
export function emptyLayout(name = 'New layout'): ScenarioSpec {
  return {
    version: 1,
    name,
    seed: 1,
    duration: 3600,
    nodes: [
      { type: 'source', id: 'in', output: 'track-1', interval: 10 },
      { type: 'track', id: 'track-1', path: { start: [0, 0.8, 0], segments: [{ straight: 6 }] }, speed: 1, exits: ['out'] },
      { type: 'sink', id: 'out', position: [6.6, 0.8, 0] },
    ],
  };
}

/**
 * A scenario being edited by hand. Every change is an `Edit` (data), so it
 * can be undone, redone, listed and replayed. `scenario` is always a plain
 * scenario object, and `exportScenario()` gives it back: load a scenario,
 * change nothing, and the export is equal to it.
 *
 * Changes that belong together (a drag from start to drop) are one undo step:
 * call `begin(label)` first and `commit()` (or `cancel()`) at the end.
 */
export class LayoutModel {
  private doc: ScenarioSpec;
  private past: Entry[] = [];
  private future: Entry[] = [];
  private gesture: { label: string; edits: Edit[]; before: ScenarioSpec; selBefore: string | null; join?: { key: string; undo: Edit } } | null = null;
  private sel: string | null = null;
  private gridValue: number;
  private snapValue: boolean;
  /** How close (metres) an end must come to another to snap onto it. */
  snapRadius: number;
  /** Height of new tracks, sinks and stations (metres). */
  readonly height: number;
  private readonly limit: number;
  private readonly listeners = new Set<Listener>();
  private checked: { doc: ScenarioSpec; build: boolean; issues: EditorIssue[] } | null = null;

  constructor(scenario: unknown = emptyLayout(), opts: LayoutModelOptions = {}) {
    if (!isObj(opts)) throw new TypeError(`LayoutModel: options must be an object, got ${show(opts)}`);
    this.gridValue = positive('grid', opts.grid, 0.5);
    if (opts.snap !== undefined && typeof opts.snap !== 'boolean') throw new TypeError(`LayoutModel: snap must be true or false, got ${show(opts.snap)}`);
    this.snapValue = opts.snap ?? true;
    this.snapRadius = positive('snapRadius', opts.snapRadius, 0.6);
    this.height = opts.height === undefined ? 0.8 : typeof opts.height === 'number' && Number.isFinite(opts.height) ? opts.height : (() => { throw new RangeError(`LayoutModel: height must be a finite number of metres, got ${show(opts.height)}`); })();
    this.limit = opts.historyLimit === undefined ? 500 : typeof opts.historyLimit === 'number' && Number.isInteger(opts.historyLimit) && opts.historyLimit >= 1 ? opts.historyLimit : (() => { throw new RangeError(`LayoutModel: historyLimit must be a whole number ≥ 1, got ${show(opts.historyLimit)}`); })();
    this.doc = LayoutModel.read(scenario);
  }

  /** A copy of `input` if it can be edited: an object with a list of nodes, each an object with a type and an id. */
  private static read(input: unknown): ScenarioSpec {
    const text = typeof input === 'string' ? (() => { try { return JSON.parse(input) as unknown; } catch (e) { throw new SyntaxError(`LayoutModel: the scenario is not valid JSON: ${(e as Error).message}`); } })() : input;
    if (!isObj(text)) throw new TypeError(`LayoutModel: a scenario must be an object (or its JSON text), got ${show(input)}`);
    if (!Array.isArray(text.nodes)) throw new TypeError(`LayoutModel: the scenario has no list of nodes (nodes: ${show(text.nodes)})`);
    text.nodes.forEach((n, i) => {
      if (!isObj(n) || typeof n.type !== 'string' || typeof n.id !== 'string') throw new TypeError(`LayoutModel: nodes[${i}] must be an object with a type and an id, got ${show(n)}`);
    });
    return copy(text) as unknown as ScenarioSpec;
  }

  // ------------------------------------------------------------ state

  /** The scenario as it is now. Treat it as read-only: change it with `apply` (or the helpers), so undo works. */
  get scenario(): ScenarioSpec {
    return this.doc;
  }

  /** A copy of the scenario, to save or run: equal to the loaded one if nothing was changed. */
  exportScenario(): ScenarioSpec {
    return copy(this.doc);
  }

  /** The scenario as JSON text (two-space indent, ending in a newline). */
  exportJson(): string {
    return `${JSON.stringify(this.doc, null, 2)}\n`;
  }

  /** Start again from another scenario; clears the history and the selection. */
  load(scenario: unknown): void {
    this.doc = LayoutModel.read(scenario);
    this.past = [];
    this.future = [];
    this.gesture = null;
    this.sel = null;
    this.emit();
  }

  /** The node with this id, or undefined. */
  node(id: string): NodeSpec | undefined {
    return this.doc.nodes.find((n) => n.id === id);
  }

  /** The selected node's id, or null. */
  get selection(): string | null {
    return this.sel;
  }

  /** Select a node by id (null for none). */
  select(id: string | null): void {
    if (id !== null && !this.node(id)) throw new Error(`select: no node "${id}" in the scenario`);
    if (id === this.sel) return;
    this.sel = id;
    this.emit();
  }

  /** Grid size in metres. */
  get grid(): number {
    return this.gridValue;
  }

  set grid(v: number) {
    this.gridValue = positive('grid', v, this.gridValue);
    this.emit();
  }

  /** Whether points snap to the grid. */
  get snap(): boolean {
    return this.snapValue;
  }

  set snap(v: boolean) {
    if (typeof v !== 'boolean') throw new TypeError(`LayoutModel: snap must be true or false, got ${show(v)}`);
    this.snapValue = v;
    this.emit();
  }

  /** Call `fn` after every change (scenario, selection, grid). Returns a function that stops it. */
  on(event: 'change', fn: Listener): () => void {
    if (event !== 'change') throw new RangeError(`LayoutModel.on: the only event is "change", got ${show(event)}`);
    if (typeof fn !== 'function') throw new TypeError(`LayoutModel.on: listener must be a function, got ${show(fn)}`);
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn(this);
  }

  // ------------------------------------------------------------ edits, undo and redo

  /**
   * Make a change: one edit or several, as one undo step (inside `begin` …
   * `commit`, part of that step). All or nothing: if one edit throws, the
   * scenario stays as it was.
   */
  apply(edits: Edit | readonly Edit[], label?: string): void {
    const list = Array.isArray(edits) ? [...(edits as Edit[])] : [edits as Edit];
    let next = this.doc;
    for (const e of list) next = applyEdit(next, e);
    if (next === this.doc) return;
    const before = this.doc;
    const selBefore = this.sel;
    this.doc = next;
    if (this.sel && !this.node(this.sel)) this.sel = this.renamedSelection(list) ?? null;
    if (this.gesture) this.gesture.edits.push(...list);
    else this.record({ label: label ?? describe(list), edits: list, before, after: next, selBefore, selAfter: this.sel });
    this.emit();
  }

  /** The new id of the selection, if an edit renamed it. */
  private renamedSelection(list: Edit[]): string | null {
    let s = this.sel;
    for (const e of list) if (e.op === 'set' && e.key === 'id' && e.id === s) s = e.value as string;
    return s && this.node(s) ? s : null;
  }

  private record(e: Entry): void {
    this.past.push(e);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }

  /** Start a step made of several changes (a drag). Changes until `commit` are undone together. */
  begin(label: string): void {
    if (this.gesture) this.commit();
    this.gesture = { label: String(label), edits: [], before: this.doc, selBefore: this.sel };
  }

  /** End the step `begin` started; nothing is recorded if nothing changed. */
  commit(): void {
    const g = this.gesture;
    if (!g) return;
    this.gesture = null;
    if (this.doc !== g.before && g.edits.length) this.record({ label: g.label, edits: g.edits, before: g.before, after: this.doc, selBefore: g.selBefore, selAfter: this.sel });
  }

  /** Drop the step `begin` started: the scenario goes back to how it was then. */
  cancel(): void {
    const g = this.gesture;
    if (!g) return;
    this.gesture = null;
    this.doc = g.before;
    this.sel = g.selBefore;
    this.emit();
  }

  /** True while a step (`begin`) is open. */
  get busy(): boolean {
    return this.gesture !== null;
  }

  get canUndo(): boolean {
    return this.past.length > 0 || this.gesture !== null;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /** Undo the last step. Returns false if there was nothing to undo. */
  undo(): boolean {
    if (this.gesture) {
      this.cancel();
      return true;
    }
    const e = this.past.pop();
    if (!e) return false;
    this.future.push(e);
    this.doc = e.before;
    this.sel = e.selBefore && this.node(e.selBefore) ? e.selBefore : null;
    this.emit();
    return true;
  }

  /** Redo the last undone step. Returns false if there was nothing to redo. */
  redo(): boolean {
    if (this.gesture) return false;
    const e = this.future.pop();
    if (!e) return false;
    this.past.push(e);
    this.doc = e.after;
    this.sel = e.selAfter && this.node(e.selAfter) ? e.selAfter : null;
    this.emit();
    return true;
  }

  /**
   * The steps made so far (oldest first), as labels and edits. Replaying them
   * on the loaded scenario gives the current one, as long as no more than
   * `historyLimit` steps were made: older ones are dropped.
   */
  get history(): readonly HistoryEntry[] {
    return this.past.map((e) => ({ label: e.label, edits: e.edits }));
  }

  /** Labels of the next undo and redo steps (for button titles), or null. */
  get undoLabel(): string | null {
    return this.past[this.past.length - 1]?.label ?? null;
  }

  get redoLabel(): string | null {
    return this.future[this.future.length - 1]?.label ?? null;
  }

  // ------------------------------------------------------------ helpers that make edits

  /**
   * Place a new piece of equipment from the palette at `at` (snapped), and
   * select it. A source, sink or station dropped on the end of a track joins
   * it: a source feeds the track it is dropped on; a sink or station at a
   * track's end becomes its exit (a station at a track's start feeds it).
   * Returns the new node's id.
   */
  place(kind: PaletteKind, at: XZ, opts: { onto?: Port | null } = {}): string {
    if (!paletteKinds().includes(kind)) throw new RangeError(`place: kind must be one of ${paletteKinds().join(', ')}, got ${show(kind)}`);
    checkXZ('place', at, true);
    const taken = usedIds(this.doc);
    const port = opts.onto === undefined ? this.snapTo(at, { ports: kind === 'source' ? ['start', 'in'] : kind === 'sink' || kind === 'station' ? ['end', 'start'] : [] }).target : opts.onto;
    const p = port ? port.at : this.snapPoint(at).point;
    const y = port?.y ?? this.height;
    if (kind === 'source') {
      const feeds = port?.id ?? (this.sel && this.node(this.sel)?.type === 'track' ? this.sel : undefined);
      const nodes = template('source', p, taken, { feeds });
      this.apply(nodes.map((node) => ({ op: 'add', node })), `Add ${nodes[0]!.id}`);
      this.select(nodes[0]!.id);
      return nodes[0]!.id;
    }
    const nodes = template(kind, p, taken, { y });
    const edits: Edit[] = [];
    const node = nodes[0]!;
    if (port && (kind === 'sink' || kind === 'station') && port.heading !== null) {
      // Half a metre beyond the end (or before the start), facing along the track, as the cookbook's spurs do.
      const [dx, dz] = dir(port.heading);
      const s = port.port === 'end' ? 0.6 : -0.6;
      const pos: [number, number, number] = [tidy(port.at[0] + dx * s), y, tidy(port.at[1] + dz * s)];
      if (node.type === 'sink') node.position = pos;
      if (node.type === 'station') (node.position = pos), port.heading && (node.yaw = tidy(port.heading));
    }
    edits.push(...nodes.map((n): Edit => ({ op: 'add', node: n })));
    if (port && (kind === 'sink' || kind === 'station')) {
      if (port.port === 'end') edits.push({ op: 'connect', from: port.id, to: node.id });
      else if (kind === 'station') edits.push({ op: 'connect', from: node.id, to: port.id });
    }
    this.apply(edits, `Add ${node.id}`);
    this.select(node.id);
    return node.id;
  }

  /**
   * Draw a track from `start` through `steps`: each a point it runs straight
   * to, or turns to along an arc (`arc: true`, tangent to the way it was
   * going). Points snap to the grid; a start on the end of a track (or a
   * station's out) continues from there and is connected to it, and an end on
   * a track's start (or a station's or sink's in) leads into it. One undo step.
   * Returns the new track's id.
   */
  drawTrack(start: XZ, steps: readonly { to: XZ; arc?: boolean }[], opts: { id?: string; speed?: number } = {}): string {
    const d = new TrackDraft(this, start);
    for (const s of steps) d.add(s.to, s.arc ? 'arc' : 'straight');
    const id = d.finish(opts);
    if (!id) throw new Error('drawTrack: the track needs at least one run of some length');
    return id;
  }

  /** Copy a node next to the original (one grid step over, or 1 m), with fresh ids, and select the copy. A track's exits are not copied. Returns the copy's id. */
  duplicate(id: string): string {
    const n = this.need('duplicate', id);
    const taken = usedIds(this.doc);
    const dup = copy(n) as NodeSpec & Record<string, unknown>;
    dup.id = freshId(n.id, taken);
    if (dup.type === 'track') delete (dup as { exits?: unknown }).exits;
    if (dup.type === 'sorter') dup.inducts = dup.inducts.map((x) => ({ ...x, id: freshId(x.id, taken) }));
    if (dup.type === 'fleet') {
      dup.pickups = dup.pickups.map((x) => ({ ...x, id: freshId(x.id, taken) }));
      dup.dropoffs = dup.dropoffs.map((x) => ({ ...x, id: freshId(x.id, taken) }));
    }
    const step = Math.max(this.gridValue, 1);
    const index = this.doc.nodes.indexOf(n) + 1;
    this.apply([{ op: 'add', node: dup, index }, ...(dup.type === 'source' ? [] : [{ op: 'move', id: dup.id, by: [step, step] } as Edit])], `Duplicate ${id}`);
    this.select(dup.id);
    return dup.id;
  }

  /** Remove a node (and what refers to it, see `Edit`). */
  remove(id: string): void {
    this.need('remove', id);
    this.apply({ op: 'remove', id }, `Delete ${id}`);
  }

  /** Move a node by [dx, dz] metres. */
  move(id: string, by: XZ): void {
    this.apply({ op: 'move', id, by }, `Move ${id}`);
  }

  /** Move the selection one grid step (times `steps`) in a direction: the arrow keys. */
  nudge(direction: 'left' | 'right' | 'up' | 'down', steps = 1): void {
    if (!this.sel) return;
    const g = this.gridValue * steps;
    const by: XZ = direction === 'left' ? [-g, 0] : direction === 'right' ? [g, 0] : direction === 'up' ? [0, -g] : direction === 'down' ? [0, g] : (() => { throw new RangeError(`nudge: direction must be left, right, up or down, got ${show(direction)}`); })();
    this.apply({ op: 'move', id: this.sel, by }, `Move ${this.sel}`);
  }

  /** Turn a node by `degrees` about its own point. */
  rotate(id: string, degrees: number): void {
    this.apply({ op: 'rotate', id, degrees }, `Turn ${id}`);
  }

  /** Set one field of a node (undefined removes it; `id` renames it everywhere). */
  setField(id: string, key: string, value: unknown): void {
    this.apply({ op: 'set', id, key, value }, key === 'id' ? `Rename ${id}` : `Set ${id}.${key}`);
  }

  /** `from` leads into `to`. */
  connect(from: string, to: string): void {
    this.apply({ op: 'connect', from, to }, `Connect ${from} to ${to}`);
  }

  /** `from` no longer leads into `to`. */
  disconnect(from: string, to: string): void {
    this.apply({ op: 'disconnect', from, to }, `Disconnect ${from} from ${to}`);
  }

  /**
   * Drag the start or end of a track to a point: it snaps to a port (an end
   * it can join) or the grid, and joins what it snapped to (end onto a
   * track's start or a station's or sink's in; start onto a track's end or a
   * station's out). Inside a `begin` … `commit` step, call it on every
   * pointer move; it returns where it snapped. A join made earlier in the
   * step is taken back when the end moves off that port, so only where the
   * end is dropped counts.
   */
  dragEnd(id: string, end: 'start' | 'end', to: XZ, opts: { connect?: boolean } = {}): SnapResult {
    const n = this.need('dragEnd', id);
    if (n.type !== 'track') throw new Error(`dragEnd: "${id}" is a ${n.type}; only a track has ends to drag`);
    const s = this.snapTo(to, { ports: end === 'end' ? ['start', 'in'] : ['end', 'out'], exclude: id });
    const edits: Edit[] = [];
    const g = this.gesture;
    const key = s.target && opts.connect !== false ? `${end} ${s.target.id}` : null;
    let doc = this.doc;
    const kept = g?.join?.key === key ? g.join : undefined;
    if (g?.join && !kept) {
      edits.push(g.join.undo);
      doc = applyEdit(doc, g.join.undo);
    }
    edits.push({ op: 'moveEnd', id, end, to: s.point });
    let join: { key: string; undo: Edit } | undefined;
    if (key) {
      const t = s.target!;
      const self = doc.nodes.find((x) => x.id === id) as TrackSpec;
      if (end === 'end' && !(self.exits ?? []).includes(t.id)) {
        edits.push({ op: 'connect', from: id, to: t.id });
        join = { key, undo: { op: 'set', id, key: 'exits', value: self.exits } };
      }
      if (end === 'start') {
        const from = doc.nodes.find((x) => x.id === t.id);
        const field = from?.type === 'track' ? 'exits' : 'output';
        const cur = (from as Record<string, unknown> | undefined)?.[field];
        const already = Array.isArray(cur) ? cur.includes(id) : cur === id;
        if (!already) {
          edits.push({ op: 'connect', from: t.id, to: id });
          join = { key, undo: { op: 'set', id: t.id, key: field, value: cur } };
        }
      }
    }
    this.apply(edits, `Move an end of ${id}`);
    if (g && this.gesture === g) g.join = join ?? kept;
    return s;
  }

  private need(op: string, id: string): NodeSpec {
    const n = this.node(id);
    if (!n) throw new Error(`${op}: no node "${id}" in the scenario`);
    return n;
  }

  // ------------------------------------------------------------ snapping and connections

  /** Snap a point to the grid (if snapping is on). */
  snapPoint(p: XZ): SnapResult {
    checkXZ('snapPoint', p);
    if (!this.snapValue) return { point: [tidy(p[0]), tidy(p[1])], target: null, grid: false };
    const g = this.gridValue;
    return { point: [tidy(Math.round(p[0] / g) * g), tidy(Math.round(p[1] / g) * g)], target: null, grid: true };
  }

  /**
   * Snap a point: to the nearest port of the given kinds within `radius`
   * (default `snapRadius`), else to the grid. `exclude` leaves a node's own ports out.
   */
  snapTo(p: XZ, opts: { ports?: readonly Port['port'][]; exclude?: string; radius?: number } = {}): SnapResult {
    checkXZ('snapTo', p);
    const kinds = opts.ports ?? ['start', 'end', 'in', 'out'];
    const r = opts.radius ?? this.snapRadius;
    let best: Port | null = null;
    let bestD = r;
    for (const q of this.ports()) {
      if (q.id === opts.exclude || !kinds.includes(q.port)) continue;
      const d = dist(p, q.at);
      if (d <= bestD) (best = q), (bestD = d);
    }
    return best ? { point: [best.at[0], best.at[1]], target: best, grid: false } : this.snapPoint(p);
  }

  /** Every point things can be joined at. */
  ports(): Port[] {
    const out: Port[] = [];
    for (const n of this.doc.nodes) {
      if (n.type === 'track') {
        const t = tracePath(n.path);
        if (!t) continue;
        out.push({ id: n.id, port: 'start', at: t.start, heading: t.startHeading, y: t.y });
        out.push({ id: n.id, port: 'end', at: t.end, heading: t.endHeading, y: pathStateAfter(n.path, n.path.segments.length).at[1] });
      } else if (n.type === 'station' && Array.isArray(n.position)) {
        const p = placedPorts(n.position, n.yaw);
        out.push({ id: n.id, port: 'in', at: p.in, heading: n.yaw ?? 0, y: n.position[1] }, { id: n.id, port: 'out', at: p.out, heading: n.yaw ?? 0, y: n.position[1] });
      } else if (n.type === 'sink' || n.type === 'aisle' || n.type === 'palletizer' || n.type === 'depalletizer' || n.type === 'dock') {
        const a = anchorOf(n, this.doc);
        if (a) out.push({ id: n.id, port: 'in', at: a, heading: null, y: null });
      }
    }
    return out;
  }

  /** Every "leads into" link in the scenario. */
  connections(): Connection[] {
    const out: Connection[] = [];
    for (const n of this.doc.nodes) {
      if (n.type === 'track') for (const e of n.exits ?? []) out.push({ from: n.id, to: e, via: 'exits' });
      for (const k of ['output', 'sourceOutput', 'orderOutput', 'palletOutput'] as const) {
        const v = (n as unknown as Record<string, unknown>)[k];
        if (typeof v === 'string') out.push({ from: n.id, to: v, via: k });
      }
      if (n.type === 'sorter') for (const c of n.chutes ?? []) if (typeof c?.to === 'string') out.push({ from: n.id, to: c.to, via: 'chutes' });
      if (n.type === 'fleet') for (const d of n.dropoffs ?? []) if (typeof d?.output === 'string') out.push({ from: n.id, to: d.output, via: 'dropoffs' });
    }
    return out;
  }

  /** Merges (two or more lead into one node) and diverts (a track with two or more exits). */
  junctions(): Junction[] {
    const out: Junction[] = [];
    const ports = this.ports();
    const at = (id: string, port: Port['port'][]): XZ | null => ports.find((p) => p.id === id && port.includes(p.port))?.at ?? null;
    for (const n of this.doc.nodes) if (n.type === 'track' && (n.exits?.length ?? 0) > 1) out.push({ kind: 'divert', id: n.id, ids: [...n.exits!], at: at(n.id, ['end']) });
    const into = new Map<string, string[]>();
    for (const c of this.connections()) {
      if (c.via === 'chutes' || c.via === 'dropoffs') continue;
      const list = into.get(c.to) ?? [];
      if (!list.includes(c.from)) list.push(c.from);
      into.set(c.to, list);
    }
    for (const [to, from] of into) if (from.length > 1) out.push({ kind: 'merge', id: to, ids: from, at: at(to, ['start', 'in']) });
    return out;
  }

  // ------------------------------------------------------------ shapes and picking

  /** How each node looks in the plan. */
  shapes(): ItemShape[] {
    return this.doc.nodes.map((n) => {
      const f = footprint(n);
      const s: ItemShape = { id: n.id, type: n.type, anchor: anchorOf(n, this.doc), footprint: f, outline: f && corners(f), line: null, width: null, points: null, lanes: null };
      if (n.type === 'track' || n.type === 'sorter') {
        s.line = tracePath(n.path)?.points ?? null;
        s.width = n.type === 'track' ? (n.width ?? 0.6) : 1;
      }
      if (n.type === 'fleet' && isObj(n.waypoints)) {
        const w = n.waypoints;
        s.points = Object.values(w).filter(Array.isArray).map((p) => [p[0], p[2]] as XZ);
        s.lanes = (n.lanes ?? []).flatMap((l) => (Array.isArray(w[l[0]]) && Array.isArray(w[l[1]]) ? [[[w[l[0]]![0], w[l[0]]![2]], [w[l[1]]![0], w[l[1]]![2]]] as [XZ, XZ]] : []));
      }
      // A registered kind laid out along a route (a tugger train's): drawn and picked by its line.
      const line = !f && !s.line ? extraPaletteKind(n.type)?.line?.(n) : null;
      if (line) {
        s.line = line;
        s.width = 1;
      }
      return s;
    });
  }

  /** The node under a point (within `tolerance` metres): track ends first, then the topmost (last listed) node. */
  hitTest(p: XZ, tolerance = 0.3): Hit | null {
    checkXZ('hitTest', p);
    const shapes = this.shapes();
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i]!;
      if (s.type !== 'track' || !s.line) continue;
      if (dist(p, s.line[s.line.length - 1]!) <= tolerance) return { id: s.id, part: 'end' };
      if (dist(p, s.line[0]!) <= tolerance) return { id: s.id, part: 'start' };
    }
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i]!;
      if (s.line) {
        const reach = Math.max(tolerance, (s.width ?? 0) / 2);
        for (let k = 1; k < s.line.length; k++) if (distToSegment(p, s.line[k - 1]!, s.line[k]!) <= reach) return { id: s.id, part: 'body' };
      } else if (s.footprint) {
        if (inFootprint(p, s.footprint)) return { id: s.id, part: 'body' };
      } else if (s.points) {
        if (s.points.some((q) => dist(p, q) <= Math.max(tolerance, 0.5)) || s.lanes!.some(([a, b]) => distToSegment(p, a, b) <= tolerance)) return { id: s.id, part: 'body' };
      } else if (s.anchor && dist(p, s.anchor) <= Math.max(tolerance, 0.4)) return { id: s.id, part: 'body' };
    }
    return null;
  }

  /** The smallest box [minX, minZ, maxX, maxZ] around everything, or null for an empty layout. */
  bounds(): [number, number, number, number] | null {
    const xs: number[] = [];
    const zs: number[] = [];
    const add = (p: XZ | null) => p && (xs.push(p[0]), zs.push(p[1]));
    for (const s of this.shapes()) {
      add(s.anchor);
      for (const p of [...(s.line ?? []), ...(s.outline ?? []), ...(s.points ?? [])]) add(p);
    }
    return xs.length ? [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)] : null;
  }

  // ------------------------------------------------------------ properties and checks

  /** The properties panel's fields for a node, from the scenario JSON Schema. */
  fields(id: string): FieldSpec[] {
    return fieldsFor(this.need('fields', id), this.doc);
  }

  /**
   * Problems with the scenario, each tied to its node: the validator's errors
   * and, with `build: true` when it validates, the errors only building it
   * shows. Then layout warnings: a track that ends on another's start but
   * does not lead into it, and a track that leads nowhere.
   */
  issues(opts: { build?: boolean } = {}): EditorIssue[] {
    const build = !!opts.build;
    if (this.checked && this.checked.doc === this.doc && this.checked.build === build) return this.checked.issues;
    const spec = this.doc;
    const out: EditorIssue[] = validateScenario(spec).map((i) => this.tie(i.path, i.message, 'error'));
    if (build && !out.length) {
      try {
        buildScenario(new Simulation({ seed: spec.seed ?? 1, dt: spec.dt, streams: spec.streams }), spec);
      } catch (e) {
        if (e instanceof ScenarioError) out.push(...e.issues.map((i) => this.tie(i.path, i.message, 'error')));
        else out.push({ path: '$', message: e instanceof Error ? e.message : String(e), id: null, field: null, severity: 'error', code: 'buildFailed', params: {} });
      }
    }
    out.push(...this.layoutWarnings());
    this.checked = { doc: spec, build, issues: out };
    return out;
  }

  /** The issues about one node. */
  issuesFor(id: string, opts: { build?: boolean } = {}): EditorIssue[] {
    return this.issues(opts).filter((i) => i.id === id);
  }

  private tie(path: string, message: string, severity: EditorIssue['severity']): EditorIssue {
    const m = /^nodes\[(\d+)\](?:\.([A-Za-z$_][\w$]*))?/.exec(path);
    const n = m ? this.doc.nodes[Number(m[1])] : undefined;
    // The validator's messages start the same way for each kind (a test keeps them so).
    const k = /^(?:is required|unknown (?:field|key)|unknown node "(.*?)"|duplicate id "(.*?)")/.exec(message);
    const value = k?.[1] ?? k?.[2];
    const code: EditorIssueCode = !k ? 'invalid' : k[1] !== undefined ? 'unknownNode' : k[2] !== undefined ? 'duplicateId' : message[0] === 'i' ? 'required' : 'unknownField';
    const params: Record<string, string> = { key: /[A-Za-z$_][\w$]*/.exec(path.slice(path.lastIndexOf('.') + 1))?.[0] ?? '' };
    if (value !== undefined) params.value = value;
    return { path, message, id: typeof n?.id === 'string' ? n.id : null, field: m?.[2] ?? null, severity, code, params };
  }

  private layoutWarnings(): EditorIssue[] {
    const out: EditorIssue[] = [];
    const ports = this.ports();
    // What each node hands its loads on to: the links the editor draws, and the ways out of an aisle's front lanes and a lift's levels.
    const outOf = new Map<string, Set<string>>();
    const leads = (from: string, to: unknown): void => {
      if (typeof to === 'string') (outOf.get(from) ?? outOf.set(from, new Set()).get(from)!).add(to);
    };
    for (const c of this.connections()) leads(c.from, c.to);
    for (const n of this.doc.nodes as unknown as { id: string; front?: unknown; levels?: unknown }[])
      for (const list of [n.front, n.levels]) if (Array.isArray(list)) for (const l of list) leads(n.id, isObj(l) ? l.output : undefined);
    const fed = new Set([...outOf.values()].flatMap((to) => [...to]));
    /** The node a link names, also when it names one of its ports ("w.source", "a.F1.in", "vl.L2.in"). */
    const nodeOf = (ref: string): string => (outOf.has(ref) ? ref : ref.replace(/\.(?:source|order|[FL]\d+\.in)$/, ''));
    this.doc.nodes.forEach((n, i) => {
      if (n.type !== 'track') return;
      const end = ports.find((p) => p.id === n.id && p.port === 'end');
      if (!end) return;
      const exits = n.exits ?? [];
      for (const p of ports) {
        if (p.id === n.id || p.port !== 'start' || exits.includes(p.id) || dist(p.at, end.at) > 0.01) continue;
        // One passes over the other, or the equipment this track leads into hands loads on to that one.
        if (Math.abs((p.y ?? 0) - (end.y ?? 0)) > 0.05 || exits.some((e) => outOf.get(nodeOf(e))?.has(p.id))) continue;
        out.push({ path: `nodes[${i}].exits`, message: `ends where "${p.id}" starts but does not lead into it; connect them (drag the end onto it, or add it to exits)`, id: n.id, field: 'exits', severity: 'warning', code: 'trackNotJoined', params: { to: p.id } });
      }
      if (!exits.length) out.push({ path: `nodes[${i}].exits`, message: 'leads nowhere: loads stop at its end; connect its end to a track, station or sink', id: n.id, field: 'exits', severity: 'warning', code: 'trackLeadsNowhere', params: {} });
      if (!fed.has(n.id)) out.push({ path: `nodes[${i}]`, message: 'nothing leads into it: connect a track, a station or a source to its start', id: n.id, field: null, severity: 'warning', code: 'nothingLeadsIn', params: {} });
    });
    return out;
  }
}

function checkXZ(op: string, p: unknown, inPlant = false): asserts p is XZ {
  if (!(Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === 'number' && Number.isFinite(x)))) throw new TypeError(`${op}: a point is [x, z] in metres, got ${show(p)}`);
  // Where equipment goes must be inside the plant the scenario allows (a drawing in mm read as metres, or a typo).
  const far = SCENARIO_LIMITS.maxExtent;
  if (inPlant && p.some((x) => Math.abs(x as number) > far)) throw new RangeError(`${op}: a point must be within ±${far} m (SCENARIO_LIMITS.maxExtent), got ${show(p)}`);
}

/** A short label for a list of edits. */
function describe(list: Edit[]): string {
  const e = list[0];
  if (!e) return 'Change';
  switch (e.op) {
    case 'add':
      return `Add ${e.node.id}`;
    case 'remove':
      return `Delete ${e.id}`;
    case 'set':
      return `Set ${e.id}.${e.key}`;
    case 'move':
    case 'moveEnd':
      return `Move ${e.id}`;
    case 'rotate':
      return `Turn ${e.id}`;
    case 'extend':
      return `Extend ${e.id}`;
    case 'connect':
      return `Connect ${e.from} to ${e.to}`;
    case 'disconnect':
      return `Disconnect ${e.from} from ${e.to}`;
    case 'scenario':
      return `Set ${e.key}`;
  }
}

/**
 * A track being drawn: a start, then runs to points, straight or along an
 * arc tangent to the way it was going. Points snap (see `LayoutModel.snapTo`);
 * `finish()` adds the track as one undo step and joins its ends to what they
 * snapped onto.
 */
export class TrackDraft {
  /** The track so far, as path segments. */
  readonly segments: Segment[] = [];
  /** Where it starts (snapped). */
  readonly start: XZ;
  /** What the start snapped onto (it will lead from there), or null. */
  readonly from: Port | null;
  /** Height of the track. */
  readonly y: number;
  private at: XZ;
  private heading: number | null;
  private startHeading: number | null;
  /** What the last point snapped onto (the track will lead into it), or null. */
  into: Port | null = null;

  constructor(
    private readonly model: LayoutModel,
    start: XZ,
  ) {
    checkXZ('TrackDraft', start, true);
    const s = model.snapTo(start, { ports: ['end', 'out'] });
    this.start = s.point;
    this.from = s.target;
    this.y = s.target?.y ?? model.height;
    this.at = s.point;
    this.heading = s.target?.heading ?? null;
    this.startHeading = this.heading;
  }

  /** Where the track has got to. */
  get end(): XZ {
    return this.at;
  }

  /** The direction it is going at its end (degrees), or null before the first run. */
  get endHeading(): number | null {
    return this.heading;
  }

  /** Where a run to `p` would end (snapped to a port it could lead into, else the grid), without adding it. */
  preview(p: XZ, mode: 'straight' | 'arc' = 'straight'): { to: XZ; segment: Segment | null; into: Port | null; line: XZ[] } {
    const s = this.model.snapTo(p, { ports: ['start', 'in'] });
    const seg = this.segmentTo(s.point, mode);
    const line: XZ[] = [this.at];
    if (seg && 'arc' in seg && this.heading !== null) {
      const t = tracePath({ start: [this.at[0], 0, this.at[1]], heading: this.heading, segments: [seg] });
      if (t) line.splice(0, 1, ...t.points);
    } else line.push(s.point);
    return { to: seg && 'arc' in seg ? line[line.length - 1]! : s.point, segment: seg, into: s.target, line };
  }

  private segmentTo(p: XZ, mode: 'straight' | 'arc'): Segment | null {
    const len = dist(this.at, p);
    if (len < 1e-6) return null;
    const ahead = Math.atan2(p[1] - this.at[1], p[0] - this.at[0]) / (Math.PI / 180);
    if (mode === 'arc' && this.heading !== null) {
      const a = arcThrough(this.at, this.heading, p);
      // Arcs snap to whole 15° turns; the radius keeps the end near the point.
      if (a) {
        const deg = Math.round(a[1] / 15) * 15;
        if (deg !== 0) {
          const chord = len;
          const r = chord / (2 * Math.sin((Math.abs(deg) * Math.PI) / 360));
          return { arc: [tidy(Math.max(0.1, r)), deg] };
        }
      }
    }
    if (this.heading !== null && Math.abs(((ahead - this.heading + 540) % 360) - 180) < 1e-6) return { straight: tidy(len) };
    return { to: [tidy(p[0]), this.y, tidy(p[1])] };
  }

  /** Add a run to `p`. Returns where it ended. */
  add(p: XZ, mode: 'straight' | 'arc' = 'straight'): XZ {
    checkXZ('TrackDraft.add', p, true);
    const v = this.preview(p, mode);
    if (!v.segment) return this.at;
    let seg = v.segment;
    if (!this.segments.length && this.heading === null && 'to' in seg) {
      // The first run of a free track: a heading and a straight, as hand-written scenarios have them.
      this.startHeading = tidy(Math.atan2(v.to[1] - this.at[1], v.to[0] - this.at[0]) / (Math.PI / 180));
      seg = { straight: tidy(dist(this.at, v.to)) };
    }
    this.segments.push(seg);
    const t = tracePath(this.path());
    this.at = t ? [tidy(t.end[0]), tidy(t.end[1])] : v.to;
    this.heading = t ? t.endHeading : this.heading;
    this.into = v.into && dist(v.into.at, this.at) < 1e-6 ? v.into : null;
    return this.at;
  }

  /** Take back the last run. */
  undo(): void {
    this.segments.pop();
    const t = this.segments.length ? tracePath(this.path()) : null;
    this.at = t ? [tidy(t.end[0]), tidy(t.end[1])] : this.start;
    this.heading = t ? t.endHeading : (this.from?.heading ?? null);
    if (!this.segments.length) this.startHeading = this.heading;
    this.into = null;
  }

  /** The path drawn so far. */
  path(): { start: [number, number, number]; heading?: number; segments: Segment[] } {
    return { start: [this.start[0], this.y, this.start[1]], ...(this.startHeading !== null && this.startHeading !== 0 && { heading: this.startHeading }), segments: [...this.segments] };
  }

  /** Add the track to the scenario (one undo step) and select it. Returns its id, or null if nothing was drawn. */
  finish(opts: { id?: string; speed?: number } = {}): string | null {
    if (!this.segments.length) return null;
    const id = opts.id ?? freshId('track', usedIds(this.model.scenario));
    const node: NodeSpec = { type: 'track', id, path: this.path(), speed: opts.speed ?? 1 };
    const edits: Edit[] = [{ op: 'add', node }];
    if (this.from) edits.push({ op: 'connect', from: this.from.id, to: id });
    if (this.into && this.into.id !== id) edits.push({ op: 'connect', from: id, to: this.into.id });
    this.model.apply(edits, `Draw ${id}`);
    this.model.select(id);
    return id;
  }
}
