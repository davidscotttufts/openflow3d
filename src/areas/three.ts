/**
 * openflow3d/areas/three: areas drawn on the floor of a three.js scene, such as
 * `FlowView`'s: a filled shape coloured by status (or a figure's value) and an
 * outline. Experimental (v1.x).
 */
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, LineBasicMaterial, LineLoop, Mesh, MeshBasicMaterial, Shape, ShapeGeometry, Vector2 } from 'three';
import type { AreasFile, FigureStatus } from './areas.js';

/** Fill colours by status. */
export const STATUS_COLORS: Record<FigureStatus, string> = { good: '#1f9e74', warning: '#d9a21b', bad: '#d23f3f', none: '#8a94a6' };

export interface AreasLayerOptions {
  /** Height above the floor, metres. Default 0.02. */
  y?: number;
  /** Fill opacity. Default 0.28. */
  opacity?: number;
}

export class AreasLayer {
  readonly group = new Group();
  private readonly fills = new Map<string, Mesh>();
  private readonly y: number;

  constructor(
    readonly file: AreasFile,
    opts: AreasLayerOptions = {},
  ) {
    this.y = opts.y ?? 0.02;
    this.group.name = 'areas';
    for (const a of file.list) {
      // Shape in x, -z: rotated −90° about x it lies on the floor with world z = the area's z.
      const s = new Shape(a.polygon.map(([x, z]) => new Vector2(x, -z)));
      const fill = new Mesh(new ShapeGeometry(s), new MeshBasicMaterial({ color: new Color(STATUS_COLORS.none), transparent: true, opacity: opts.opacity ?? 0.28, depthWrite: false, side: DoubleSide }));
      fill.rotation.x = -Math.PI / 2;
      fill.position.y = this.y;
      fill.name = `area:${a.id}`;
      fill.renderOrder = 1;
      const pts: number[] = [];
      for (const [x, z] of a.polygon) pts.push(x, this.y + 0.005, z);
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(pts, 3));
      const line = new LineLoop(g, new LineBasicMaterial({ color: new Color(a.color ?? '#3a4252') }));
      line.name = `area-outline:${a.id}`;
      this.fills.set(a.id, fill);
      this.group.add(fill, line);
    }
  }

  /** Colour an area by a status. */
  setStatus(area: string, status: FigureStatus): void {
    this.setColor(area, STATUS_COLORS[status]);
  }

  /** Colour an area with any CSS colour. */
  setColor(area: string, color: string): void {
    const m = this.fills.get(area);
    if (!m) throw new Error(`AreasLayer: no area "${area}"`);
    (m.material as MeshBasicMaterial).color.set(color);
  }

  dispose(): void {
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      (o as Mesh).geometry.dispose();
      ((o as Mesh).material as MeshBasicMaterial).dispose();
    }
    this.fills.clear();
  }
}
