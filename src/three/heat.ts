import { Box3, Color, DoubleSide, Group, Mesh, MeshBasicMaterial, RingGeometry, Vector3 } from 'three';
import { Station } from '../core/equipment/station.js';
import { StorageAisle } from '../core/equipment/storage.js';
import { LoopSorter } from '../core/equipment/sorter.js';
import { WorkstationPort } from '../core/equipment/workstation.js';
import { Depalletizer, Palletizer } from '../core/equipment/palletizer.js';
import { TruckDock } from '../core/equipment/dock.js';
import { failures } from '../core/failures.js';
import type { FlowNode } from '../core/load.js';
import { type HeatKind, monitor } from '../core/monitor.js';
import type { Simulation } from '../core/simulation.js';
import { Track } from '../core/track.js';
import { DEFAULT_BELT_WIDTH } from './equipment.js';
import { applyYawPitch, boxMatrix, rectProfile, sweep, unitBox } from './geometry.js';

/** One-hue sequential ramp (light to dark) used for heat: low values recede, high values stand out. */
export const HEAT_RAMP = [0xfdf0d5, 0xf9c784, 0xf08a3c, 0xd2491b, 0x8c2310] as const;
/** Colour for equipment that is down. */
export const HEAT_DOWN = 0x5b6170;
/** Colour before the first sample. */
export const HEAT_NONE = 0xc9ced6;

const scratch = new Color();
const ca = new Color();
const cb = new Color();

/** The ramp colour for a value in [0, 1]. */
export function heatColor(v: number, out = scratch): Color {
  const x = Math.min(1, Math.max(0, v)) * (HEAT_RAMP.length - 1);
  const i = Math.min(HEAT_RAMP.length - 2, Math.floor(x));
  ca.setHex(HEAT_RAMP[i]!);
  cb.setHex(HEAT_RAMP[i + 1]!);
  return out.copy(ca).lerp(cb, x - i);
}

/** CSS linear-gradient of the ramp, for legends. */
export function heatGradientCSS(direction = 'to right'): string {
  return `linear-gradient(${direction}, ${HEAT_RAMP.map((c) => `#${c.toString(16).padStart(6, '0')}`).join(', ')})`;
}

interface Patch {
  key: string;
  /** The node it belongs to (an aisle's for its shuttles and lifts). */
  node: string;
  kind: HeatKind;
  material: MeshBasicMaterial;
  object: Mesh;
}

/**
 * Coloured overlays over equipment that show the monitor's heat values:
 * a ribbon on each conveyor (congestion), a disc under each station, a strip
 * along each shuttle level and a bar on each lift (utilisation).
 */
export class HeatLayer {
  readonly group = new Group();
  private readonly patches: Patch[] = [];
  kind: HeatKind | null = null;
  /** Node tints (`FlowView.setNodeTint`): a tinted node's patches show its tint instead of heat. */
  readonly tints = new Map<string, Color>();

  constructor(nodes: Iterable<FlowNode>) {
    this.group.name = 'heat';
    this.group.visible = false;
    for (const node of nodes) {
      if (node instanceof Track) this.addTrack(node);
      else if (node instanceof Station) this.addStation(node);
      else if (node instanceof StorageAisle) this.addAisle(node);
      else if (node instanceof LoopSorter) this.patch(node.id, 'utilisation', new Mesh(sweep(node.path, rectProfile(1.4, -0.6, -0.56, 0)), this.mat()));
      else if (node instanceof WorkstationPort && node.role === 'source') this.addRing(node.station.id, node.station.frame.origin, 1.6);
      else if (node instanceof Palletizer || node instanceof Depalletizer) this.addRing(node.id, node.frame.origin, 1.5);
      else if (node instanceof TruckDock) this.addRing(node.id, node.frame.origin, 1.9);
    }
  }

  private addRing(key: string, at: { x: number; z: number }, r: number): void {
    const m = new Mesh(new RingGeometry(r - 0.35, r, 48), this.mat());
    m.rotation.x = -Math.PI / 2;
    m.position.set(at.x, 0.01, at.z);
    this.patch(key, 'utilisation', m);
  }

  private patch(key: string, kind: HeatKind, mesh: Mesh, parent: Group = this.group, node = key): void {
    const material = mesh.material as MeshBasicMaterial;
    mesh.renderOrder = 5;
    mesh.userData.heatKey = key;
    parent.add(mesh);
    this.patches.push({ key, node, kind, material, object: mesh });
  }

  private mat(): MeshBasicMaterial {
    return new MeshBasicMaterial({ color: HEAT_NONE, transparent: true, opacity: 0.9, side: DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  }

  private addTrack(t: Track): void {
    const w = (t.width ?? DEFAULT_BELT_WIDTH) + 0.08;
    this.patch(t.id, 'congestion', new Mesh(sweep(t.path, rectProfile(w, 0.004, 0.02, 0)), this.mat()));
  }

  private addStation(s: Station): void {
    // A ring around the station's table and operator, wide enough to see from above.
    const r = Math.max(1.4, s.capacity * 0.45 + 0.9);
    const m = new Mesh(new RingGeometry(r - 0.35, r, 48), this.mat());
    m.rotation.x = -Math.PI / 2;
    m.position.set(s.frame.origin.x, 0.01, s.frame.origin.z);
    this.patch(s.id, 'utilisation', m);
  }

  private addAisle(a: StorageAisle): void {
    const g = new Group();
    g.position.set(a.frame.origin.x, a.frame.origin.y, a.frame.origin.z);
    applyYawPitch(g, a.frame.yaw);
    this.group.add(g);
    const x0 = a.frontLength;
    const x1 = a.frontLength + a.rackLength;
    for (let l = 0; l < a.levels; l++) {
      const y = a.levelY(l);
      const m = new Mesh(unitBox(), this.mat());
      m.applyMatrix4(boxMatrix(x0, y - 0.2, -0.12, x1, y - 0.16, 0.12));
      this.patch(`${a.id}/shuttle/${l}`, 'utilisation', m, g, a.id);
    }
    const top = a.levelY(a.levels - 1) + a.levelHeight;
    a.liftStates().forEach((s, i) => {
      const m = new Mesh(unitBox(), this.mat());
      m.applyMatrix4(boxMatrix(-0.55, 0, s.z - 0.05, -0.45, top, s.z + 0.05));
      this.patch(`${a.id}/lift/${i}`, 'utilisation', m, g, a.id);
    });
  }

  private readonly anchors = new Map<string, Vector3 | null>();

  /** World point above a part's heat patch (for callouts), or null if it has none. */
  anchor(key: string): Vector3 | null {
    if (this.anchors.has(key)) return this.anchors.get(key)!;
    const p = this.patches.find((x) => x.key === key);
    let out: Vector3 | null = null;
    if (p) {
      p.object.updateWorldMatrix(true, false);
      const box = new Box3().setFromObject(p.object, true);
      out = new Vector3((box.min.x + box.max.x) / 2, box.max.y + 0.6, (box.min.z + box.max.z) / 2);
    }
    this.anchors.set(key, out);
    return out;
  }

  /** Show a kind of heat, or hide the layer (null). */
  show(kind: HeatKind | null): void {
    this.kind = kind;
    this.group.visible = kind !== null;
    for (const p of this.patches) p.object.visible = p.kind === kind;
  }

  /** Recolour from the simulation's monitor. */
  update(sim: Simulation): void {
    if (!this.kind) return;
    const values = monitor(sim).heat(this.kind);
    const f = failures(sim);
    for (const p of this.patches) {
      if (p.kind !== this.kind) continue;
      const t = this.tints.get(p.node);
      if (t) p.material.color.copy(t);
      else if (f.isDown(p.key)) p.material.color.setHex(HEAT_DOWN);
      else {
        const v = values.get(p.key);
        if (v === undefined) p.material.color.setHex(HEAT_NONE);
        else heatColor(v, p.material.color);
      }
    }
  }

  /** The heat key under an object, if it is one of this layer's patches. */
  keyOf(object: { userData: Record<string, unknown> }): string | null {
    return (object.userData.heatKey as string | undefined) ?? null;
  }

  dispose(): void {
    for (const p of this.patches) {
      p.object.geometry.dispose();
      p.material.dispose();
    }
    this.group.removeFromParent();
  }
}
