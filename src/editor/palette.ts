// The equipment the editor can place, and a starting node of each kind: values
// that pass the validator, which a person then changes in the properties panel.
import type { AisleSpec, LiftSpec, NodeSpec, ScenarioSpec } from '../scenario/spec.js';
import { type XZ, tidy } from './geometry.js';

/** Every node type of the scenario format, in the order the palette shows them. */
export const PALETTE_KINDS = ['track', 'source', 'sink', 'station', 'aisle', 'workstation', 'sorter', 'palletizer', 'depalletizer', 'dock', 'fleet', 'crew'] as const;

/** A kind of equipment in the palette: a scenario node type. */
export type PaletteKind = (typeof PALETTE_KINDS)[number];

/**
 * A node type added to the palette from outside the core, such as
 * openflow3d/equipment-extra's (experimental). Its node is drawn in the plan by
 * its `position` and `yaw` (with `size`) or its `route`; its properties are
 * edited by their values' kinds.
 */
export interface ExtraPaletteKind {
  type: string;
  /** The palette button's text. Default the type. */
  label?: string;
  /** The nodes one palette item adds at `at`, the first with `id` (others take ids from `fresh`). */
  template(at: XZ, id: string, fresh: (base: string) => string): NodeSpec[];
  /** Plan size [length, width] in metres of a node with a `position`, for drawing and picking it. */
  size?(node: NodeSpec): [number, number];
  /**
   * Where that box's centre is from `position`, in metres [along the node's
   * heading, across it (toward +90°)]. Default [0, 0]: centred on it.
   */
  offset?(node: NodeSpec): [number, number];
  /** The floor points to draw as its line in the plan (and to pick it by), for a node laid out along a route. */
  line?(node: NodeSpec): [number, number][] | null;
}

const extraKinds = new Map<string, ExtraPaletteKind>();

/** Add node types to the palette (after the core's). Registering a type again replaces it. */
export function registerPaletteKind(...kinds: ExtraPaletteKind[]): void {
  for (const k of kinds) extraKinds.set(k.type, k);
}

/** The palette's kinds: the core's, then those registered. */
export const paletteKinds = (): string[] => [...PALETTE_KINDS, ...extraKinds.keys()];

/** A registered kind, if `type` is one. */
export const extraPaletteKind = (type: string): ExtraPaletteKind | undefined => extraKinds.get(type);

/** A lift's level ends, "<id>.L<k>.in", and an aisle's in and both lanes' ends, "<id>.F<k>.in" (internal; a lift is not in the NodeSpec union). */
export function liftEnds(n: unknown): string[] {
  const l = n as Partial<LiftSpec> | null;
  if (l?.type === 'lift' && Array.isArray(l.levels)) return l.levels.map((_, k) => `${l.id}.L${k + 1}.in`);
  const a = n as Partial<AisleSpec> | null;
  return a?.type === 'aisle' && Array.isArray(a.front) ? a.front.flatMap((f, k) => (f?.role === 'out' ? [] : [`${a.id}.F${k + 1}.in`])) : [];
}

/** Every id in use: nodes, sorter inducts, fleet pickups and drop-offs, and workstation ports. */
export function usedIds(spec: ScenarioSpec): Set<string> {
  const ids = new Set<string>();
  for (const n of spec.nodes) {
    if (typeof n?.id !== 'string') continue;
    ids.add(n.id);
    if (n.type === 'sorter') for (const x of n.inducts ?? []) ids.add(x.id);
    if (n.type === 'fleet') for (const x of [...(n.pickups ?? []), ...(n.dropoffs ?? [])]) ids.add(x.id);
    if (n.type === 'workstation') ids.add(`${n.id}.source`), ids.add(`${n.id}.order`);
    for (const sid of liftEnds(n)) ids.add(sid);
  }
  return ids;
}

/** The first of "base-1", "base-2", … not in `taken` (and adds it there). A base that ends in "-<number>" counts on from it. */
export function freshId(base: string, taken: Set<string>): string {
  const stem = base.replace(/-\d+$/, '') || 'node';
  let n = 1;
  while (taken.has(`${stem}-${n}`)) n++;
  const id = `${stem}-${n}`;
  taken.add(id);
  return id;
}

/**
 * The nodes one palette item adds at `at`: the node first, then any it needs
 * to be valid (a sorter's chute and a fleet's drop-off lead to a new sink).
 * Tracks are drawn, not placed: `track` gives a straight 5 m run heading +x.
 * A source needs a track to feed: `feeds` (else the error names it).
 */
export function template(kind: PaletteKind, at: XZ, taken: Set<string>, opts: { y?: number; feeds?: string } = {}): NodeSpec[] {
  const extra = extraKinds.get(kind);
  if (extra && !(PALETTE_KINDS as readonly string[]).includes(kind)) return extra.template([tidy(at[0]), tidy(at[1])], freshId(kind, taken), (b) => freshId(b, taken));
  const [x, z] = [tidy(at[0]), tidy(at[1])];
  const y = opts.y ?? 0.8;
  const id = freshId(kind, taken);
  switch (kind) {
    case 'track':
      return [{ type: 'track', id, path: { start: [x, y, z], segments: [{ straight: 5 }] }, speed: 1 }];
    case 'source':
      if (!opts.feeds) throw new Error('a source feeds a track or a machine: drop it on the start of a track (or give the node it feeds)');
      return [{ type: 'source', id, output: opts.feeds, interval: 10 }];
    case 'sink':
      return [{ type: 'sink', id, position: [x, y, z] }];
    case 'station':
      return [{ type: 'station', id, position: [x, y, z], processTime: 30 }];
    case 'aisle':
      return [{ type: 'aisle', id, position: [x, 0, z], levels: 4, bays: 10 }];
    case 'workstation':
      return [{ type: 'workstation', id, position: [x, 0, z] }];
    case 'palletizer':
      return [{ type: 'palletizer', id, position: [x, 0, z] }];
    case 'depalletizer':
      return [{ type: 'depalletizer', id, position: [x, 0, z] }];
    case 'dock':
      return [{ type: 'dock', id, position: [x, 0, z], mode: 'inbound', interval: 1800 }];
    case 'crew':
      return [{ type: 'crew', id, home: [x, 0, z], size: 1 }];
    case 'sorter': {
      const out = freshId(`${id}-out`, taken);
      return [
        {
          type: 'sorter',
          id,
          path: { start: [x, y, z], segments: [{ straight: 8 }, { arc: [1.5, 180] }, { straight: 8 }, { arc: [1.5, 180] }] },
          inducts: [{ id: freshId(`${id}-in`, taken), at: 1 }],
          chutes: [{ at: 12, to: out }],
        },
        { type: 'sink', id: out, position: [tidy(x + 4), y, tidy(z + 4.5)] },
      ];
    }
    case 'fleet': {
      const out = freshId(`${id}-out`, taken);
      return [
        {
          type: 'fleet',
          id,
          kind: 'amr',
          vehicles: 1,
          waypoints: { a: [x, 0, z], b: [tidy(x + 8), 0, z] },
          lanes: [['a', 'b']],
          pickups: [{ id: freshId(`${id}-pick`, taken), at: 'a' }],
          dropoffs: [{ id: freshId(`${id}-drop`, taken), at: 'b', output: out }],
        },
        { type: 'sink', id: out, position: [tidy(x + 9), y, z] },
      ];
    }
    default:
      throw new RangeError(`unknown equipment kind ${JSON.stringify(kind)}; one of ${PALETTE_KINDS.join(', ')}`);
  }
}
