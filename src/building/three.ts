/**
 * openflow3d/building/three: a building's sensors as markers in a three.js
 * scene, such as `FlowView`'s, coloured by their state and ringed while one of
 * their rules has an alert standing. Experimental (v1.x).
 */
import { Color, CylinderGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, RingGeometry, SphereGeometry } from 'three';
import type { AlertLevel, BuildingFile, ReadingValue } from './model.js';

/** Marker colours: on/open/true, off/closed/false, a number, and no reading yet. */
export const SENSOR_COLORS = { on: '#d9582b', off: '#5c6b80', number: '#2a6fdb', unknown: '#b8c0cc' } as const;
export const ALERT_COLORS: Record<AlertLevel, string> = { info: '#2a6fdb', warning: '#d9a21b', critical: '#d23f3f' };

const ON = new Set(['on', 'open', 'opened', 'running', 'heating', 'cooling', 'true']);

export class SensorMarkers {
  readonly group = new Group();
  private readonly markers = new Map<string, Mesh>();
  private readonly rings = new Map<string, Mesh>();

  constructor(readonly file: BuildingFile) {
    this.group.name = 'building-sensors';
    for (const [id, s] of Object.entries(file.sensors)) {
      if (!s.position) continue;
      const geo = s.kind === 'door' ? new CylinderGeometry(0.25, 0.25, 0.1, 16) : new SphereGeometry(0.25, 16, 12);
      const m = new Mesh(geo, new MeshBasicMaterial({ color: new Color(SENSOR_COLORS.unknown) }));
      m.position.set(...s.position);
      m.name = `sensor:${id}`;
      const ring = new Mesh(new RingGeometry(0.4, 0.55, 32), new MeshBasicMaterial({ color: new Color(ALERT_COLORS.warning), side: DoubleSide, transparent: true, opacity: 0.9 }));
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(s.position[0], s.position[1] + 0.01, s.position[2]);
      ring.visible = false;
      ring.name = `sensor-alert:${id}`;
      this.markers.set(id, m);
      this.rings.set(id, ring);
      this.group.add(m, ring);
    }
  }

  /** Colour a sensor by its value. */
  setValue(sensor: string, value: ReadingValue | undefined): void {
    const m = this.markers.get(sensor);
    if (!m) return;
    const c = value === undefined ? SENSOR_COLORS.unknown : typeof value === 'number' ? SENSOR_COLORS.number : ON.has(String(value).toLowerCase()) ? SENSOR_COLORS.on : SENSOR_COLORS.off;
    (m.material as MeshBasicMaterial).color.set(c);
  }

  /** Show an alert ring at these sensors (by level), and hide it at the rest. */
  setAlerts(at: Readonly<Record<string, AlertLevel>>): void {
    for (const [id, r] of this.rings) {
      const level = at[id];
      r.visible = !!level;
      if (level) (r.material as MeshBasicMaterial).color.set(ALERT_COLORS[level]);
    }
  }

  dispose(): void {
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      (o as Mesh).geometry.dispose();
      ((o as Mesh).material as MeshBasicMaterial).dispose();
    }
    this.markers.clear();
    this.rings.clear();
  }
}

/** The sensors a condition tests (to ring them when its rule alerts). */
export function sensorsOf(c: unknown): string[] {
  const out = new Set<string>();
  const walk = (x: unknown): void => {
    if (!x || typeof x !== 'object') return;
    const o = x as Record<string, unknown>;
    if (typeof o.sensor === 'string') out.add(o.sensor);
    for (const k of ['all', 'any']) if (Array.isArray(o[k])) (o[k] as unknown[]).forEach(walk);
    if (o.not) walk(o.not);
    if (o.when) walk(o.when);
  };
  walk(c);
  return [...out];
}
