// A stock scan in 3D: places coloured by how they compare with the book. For
// openflow3d/operations/three.
import { BoxGeometry, Color, InstancedMesh, Matrix4, MeshBasicMaterial, Raycaster, Vector2, Vector3 } from 'three';
import { StorageAisle } from '../core/equipment/storage.js';
import type { Load } from '../core/load.js';
import { pose, toWorld } from '../core/math.js';
import type { FlowView } from '../three/view.js';
import { SCAN_COLORS, STOCK_COLORS } from './stock-look.js';
import { type LocationCheck, SCAN_STATUSES, type ScanStatus, type StockReconciliation } from './stock-scan.js';

const keyOf = (aisle: string, slot: number) => `${aisle}\u0000${slot}`;

function checkScan(scan: StockReconciliation, who: string): Map<string, LocationCheck> {
  if (!scan || !Array.isArray(scan.locations)) throw new TypeError(`${who}: give what reconcileStock gives`);
  return new Map(scan.locations.map((l) => [keyOf(l.aisle, l.slot), l]));
}

function checkShow(show: readonly ScanStatus[] | null | undefined, who: string): Set<ScanStatus> | null {
  if (show === undefined || show === null) return null;
  if (!Array.isArray(show)) throw new TypeError(`${who}: show must be a list of statuses, or null for all`);
  for (const s of show) if (!SCAN_STATUSES.includes(s)) throw new RangeError(`${who}: "${String(s)}" is not a status (statuses: ${SCAN_STATUSES.join(', ')})`);
  return new Set(show);
}

/**
 * The colours of a stock scan for the `colorOf` option of a view: each load in
 * a rack place gets the colour of its place's status (`SCAN_COLORS`); with
 * `show`, places of other statuses are faded. `show` is asked for each frame.
 * Other loads keep their own colour.
 */
export function scanColors(scan: StockReconciliation, show: () => readonly ScanStatus[] | null = () => null): (load: Load) => number | undefined {
  const at = checkScan(scan, 'scanColors');
  if (typeof show !== 'function') throw new TypeError('scanColors: show must be a function that gives the statuses to show, or null for all');
  return (load) => {
    const aisle = load.holder;
    if (!(aisle instanceof StorageAisle)) return undefined;
    const spot = aisle.locate(load);
    if (spot?.at !== 'slot') return undefined;
    const l = at.get(keyOf(aisle.id, spot.slot));
    if (!l) return undefined;
    const on = checkShow(show(), 'scanColors');
    return on && !on.has(l.status) ? STOCK_COLORS.faded : SCAN_COLORS[l.status];
  };
}

export interface ScanMarkers {
  /** The statuses drawn, or null for the default: every exception. */
  readonly show: readonly ScanStatus[] | null;
  /** Draw boxes round the places of these statuses (null: every exception). */
  setShow(show: readonly ScanStatus[] | null): void;
  /** The place at a pixel of the view's canvas: a box drawn there, else a load in a place. */
  pickAt(clientX: number, clientY: number): LocationCheck | undefined;
  /** Take it out of the view. */
  dispose(): void;
}

/**
 * A see-through box round each rack place of a stock scan, in the colour of
 * how it compares with the book: by default only the places to look at, so
 * that an empty place booked full or a full one booked empty shows too, where
 * no load colours it. `onPick` is called with the place clicked (a box, or a
 * load in a place) and undefined for a click on something else.
 */
export function scanMarkers(view: FlowView, scan: StockReconciliation, opts: { show?: readonly ScanStatus[] | null; onPick?: (place: LocationCheck | undefined) => void } = {}): ScanMarkers {
  if (!view || !view.scene || !view.renderer) throw new TypeError('scanMarkers: give a FlowView');
  const at = checkScan(scan, 'scanMarkers');
  if (opts.onPick !== undefined && typeof opts.onPick !== 'function') throw new TypeError('scanMarkers: onPick must be a function');
  let shown = checkShow(opts.show, 'scanMarkers');
  const aisles = new Map<string, StorageAisle>();
  for (const n of view.sim.nodes) if (n instanceof StorageAisle) aisles.set(n.id, n);
  for (const a of scan.aisles) if (!aisles.has(a.id)) throw new Error(`scanMarkers: the view has no storage aisle "${a.id}"; show the site the scan was compared with`);
  const geometry = new BoxGeometry(1, 1, 1);
  const material = new MeshBasicMaterial({ transparent: true, opacity: 0.45, depthWrite: false });
  let mesh: InstancedMesh | null = null;
  let drawn: LocationCheck[] = [];
  const m = new Matrix4();
  const size = new Vector3();
  const color = new Color();
  const p = pose();
  const draw = () => {
    mesh?.removeFromParent();
    mesh?.dispose();
    mesh = null;
    drawn = scan.locations.filter((l) => (shown ? shown.has(l.status) : l.status !== 'match' && l.status !== 'not-scanned'));
    if (!drawn.length) return;
    mesh = new InstancedMesh(geometry, material, drawn.length);
    mesh.name = 'stock-scan';
    mesh.renderOrder = 5;
    drawn.forEach((l, i) => {
      const a = aisles.get(l.aisle)!;
      const [x, y, z] = a.slotLocal(l.slot);
      toWorld(a.frame, x, y + a.levelHeight * 0.42, z, p);
      m.makeRotationY(-a.frame.yaw).scale(size.set(a.bayPitch * 0.94, a.levelHeight * 0.8, a.slotDepth * 0.94)).setPosition(p.x, p.y, p.z);
      mesh!.setMatrixAt(i, m);
      mesh!.setColorAt(i, color.setHex(SCAN_COLORS[l.status]));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    view.scene.add(mesh);
  };
  const redraw = () => {
    if (!view.playing) view.seek(view.sim.time);
  };
  const ray = new Raycaster();
  const ndc = new Vector2();
  const pickAt = (cx: number, cy: number): LocationCheck | undefined => {
    if (mesh) {
      const rect = view.renderer.domElement.getBoundingClientRect();
      ndc.set(((cx - rect.left) / (rect.width || 1)) * 2 - 1, -((cy - rect.top) / (rect.height || 1)) * 2 + 1);
      // The camera may have moved since the last frame drew.
      view.camera.updateMatrixWorld();
      ray.setFromCamera(ndc, view.camera);
      const hit = ray.intersectObject(mesh, false)[0];
      if (hit?.instanceId !== undefined) return drawn[hit.instanceId];
    }
    const id = view.pickAt(cx, cy);
    const load = id === null ? undefined : view.sim.getLoad(id);
    const aisle = load?.holder;
    if (!load || !(aisle instanceof StorageAisle)) return undefined;
    const spot = aisle.locate(load);
    return spot?.at === 'slot' ? at.get(keyOf(aisle.id, spot.slot)) : undefined;
  };
  const canvas = view.renderer.domElement;
  let down: [number, number] | null = null;
  const onDown = (e: PointerEvent) => void (down = [e.clientX, e.clientY]);
  const onUp = (e: PointerEvent) => {
    if (!down) return;
    const moved = Math.hypot(e.clientX - down[0], e.clientY - down[1]);
    down = null;
    // A drag turns the camera; a click picks.
    if (moved <= 5) opts.onPick!(pickAt(e.clientX, e.clientY));
  };
  if (opts.onPick) {
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
  }
  draw();
  redraw();
  return {
    get show() {
      return shown ? SCAN_STATUSES.filter((s) => shown!.has(s)) : null;
    },
    setShow(next) {
      shown = checkShow(next, 'scanMarkers');
      draw();
      redraw();
    },
    pickAt,
    dispose() {
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      mesh?.removeFromParent();
      mesh?.dispose();
      mesh = null;
      geometry.dispose();
      material.dispose();
      try {
        redraw();
      } catch {
        // The view went first.
      }
    },
  };
}
