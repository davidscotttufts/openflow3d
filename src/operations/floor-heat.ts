import { Color, DoubleSide, InstancedMesh, Matrix4, MeshBasicMaterial, PlaneGeometry, Vector3 } from 'three';
import { pose, toWorld } from '../core/math.js';
import { heatColor } from '../three/heat.js';
import type { FlowView } from '../three/view.js';
import type { BuiltOperations } from './build.js';

/**
 * - `traffic`, `waiting`: see `FloorMeasure`. The site needs the option `floor`.
 * - `picks`: lines picked from each rack bay of the pick areas.
 */
export type FloorHeatKind = 'traffic' | 'waiting' | 'picks';

export const FLOOR_HEAT_KINDS: readonly FloorHeatKind[] = ['traffic', 'waiting', 'picks'];

interface Tile {
  x: number;
  y: number;
  z: number;
  yaw: number;
  length: number;
  width: number;
  value: number;
}

function tiles(site: BuiltOperations, kind: FloorHeatKind): Tile[] {
  if (kind !== 'picks') {
    if (!site.floor) throw new Error(`floorHeat: "${kind}" needs a record of the floor: build the site with { floor: true }`);
    const s = site.floor.cell;
    return site.floor.values(kind).map((c) => ({ ...c, y: c.y + 0.02, yaw: 0, length: s, width: s }));
  }
  const p = pose();
  return site.pickAreas.flatMap((a) =>
    a.picksByBay().map(({ aisle, bay, side, picks }) => {
      // On top of the rack, so that it can be seen from above.
      const z = aisle * a.aislePitch + (side ? 1 : -1) * (a.aislePitch / 2 - a.rackDepth / 2);
      toWorld(a.frame, a.crossAisle + (bay + 0.5) * a.bayPitch, 0, z, p);
      return { x: p.x, y: a.frame.origin.y + a.height + 0.02, z: p.z, yaw: a.frame.yaw, length: a.bayPitch, width: a.rackDepth, value: picks };
    }),
  );
}

export interface FloorHeat {
  /** What is shown, or null. */
  readonly kind: FloorHeatKind | null;
  /** The value of the darkest colour, for a legend: one square in fifty has more. 0 before there is anything. */
  readonly top: number;
  show(kind: FloorHeatKind | null): void;
  /** Take it out of the view. */
  dispose(): void;
}

/**
 * Colours on the floor of a view for where people and vehicles went, where
 * vehicles waited for each other, or which rack bays were picked from. It keeps
 * up with the view. With a timeline give a function, `() => timeline.context`.
 */
export function floorHeat(view: FlowView, site: BuiltOperations | (() => BuiltOperations), kind: FloorHeatKind | null = 'traffic'): FloorHeat {
  const material = new MeshBasicMaterial({ transparent: true, opacity: 0.85, side: DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -40 });
  const geometry = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const m = new Matrix4();
  const size = new Vector3();
  const color = new Color();
  let mesh: InstancedMesh | null = null;
  let shown: FloorHeatKind | null = null;
  let top = 0;
  let drawnAt = NaN;
  const clear = () => {
    mesh?.removeFromParent();
    mesh?.dispose();
    mesh = null;
  };
  const draw = () => {
    const list = shown ? tiles(typeof site === 'function' ? site() : site, shown) : [];
    drawnAt = view.sim.time;
    const sorted = list.map((t) => t.value).sort((a, b) => a - b);
    top = sorted[Math.floor(sorted.length * 0.98)] ?? 0;
    if (!mesh || mesh.instanceMatrix.count < list.length || !list.length) {
      clear();
      if (!list.length) return;
      mesh = new InstancedMesh(geometry, material, Math.ceil(list.length * 1.5));
      mesh.name = 'floor-heat';
      mesh.renderOrder = 4;
      mesh.frustumCulled = false;
      // Clicks go to what stands on it.
      mesh.raycast = () => {};
      view.scene.add(mesh);
    }
    mesh.count = list.length;
    list.forEach((t, i) => {
      m.makeRotationY(-t.yaw).scale(size.set(t.length, 1, t.width)).setPosition(t.x, t.y, t.z);
      mesh!.setMatrixAt(i, m);
      mesh!.setColorAt(i, heatColor(t.value / top, color));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  };
  /** A paused view draws nothing by itself. */
  const redraw = () => {
    if (!view.playing) view.seek(view.sim.time);
  };
  let last = 0;
  const off = view.on('frame', () => {
    if (!shown || view.sim.time === drawnAt) return;
    const t = performance.now();
    // A jump back shows at once.
    if (t - last < 500 && view.sim.time > drawnAt) return;
    last = t;
    draw();
  });
  const heat: FloorHeat = {
    get kind() {
      return shown;
    },
    get top() {
      return top;
    },
    show(k) {
      if (k !== null && !FLOOR_HEAT_KINDS.includes(k)) throw new RangeError(`floorHeat: kind must be one of ${FLOOR_HEAT_KINDS.join(', ')}, or null, got ${String(k)}`);
      const was = shown;
      shown = k;
      try {
        draw();
      } catch (e) {
        shown = was;
        throw e;
      }
      redraw();
    },
    dispose() {
      off();
      clear();
      geometry.dispose();
      material.dispose();
      try {
        redraw();
      } catch {
        // The view went first.
      }
    },
  };
  try {
    heat.show(kind);
  } catch (e) {
    heat.dispose();
    throw e;
  }
  return heat;
}
