/**
 * openflow3d/tracks/three: tracks drawn in a three.js scene, such as
 * `FlowView`'s (`view.scene.add(layer.group)`): paths as lines, an occupancy or
 * dwell grid as a coloured floor layer, and a marker per tag. Experimental (v1.x).
 */
import { BufferGeometry, Color, CylinderGeometry, DataTexture, DoubleSide, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, NearestFilter, PlaneGeometry, RGBAFormat, SRGBColorSpace } from 'three';
import type { TrackGrid, TrackPath } from './analysis.js';
import type { TagMap } from './tags.js';

/** Colours used for tags with none in the tag map, in order (one per tag, by id order). */
export const TRACK_COLORS = ['#2a6fdb', '#d9582b', '#1f9e74', '#8a55c9', '#c9a227', '#d23f80', '#3a9fbf', '#6b7a1f'] as const;

export interface TracksLayerOptions {
  /** Height of the path lines and markers' base above the floor, metres. Default 0.03. */
  y?: number;
  /** Grid colour at its largest value (CSS). Default a deep orange. */
  gridColor?: string;
  /** Grid opacity at its largest value. Default 0.75. */
  gridOpacity?: number;
}

/** A group of tracks drawing parts; add `group` to a scene. */
export class TracksLayer {
  readonly group = new Group();
  private readonly pathGroup = new Group();
  private readonly markerGroup = new Group();
  private grid: Mesh | null = null;
  private readonly y: number;
  private readonly markers = new Map<string, Mesh>();

  constructor(private readonly opts: TracksLayerOptions = {}) {
    this.y = opts.y ?? 0.03;
    this.group.name = 'tracks';
    this.group.add(this.pathGroup, this.markerGroup);
  }

  /** The colour a tag is drawn in: its tag map colour, else one of `TRACK_COLORS` by its place among `tags`. */
  colorOf(tag: string, tags: readonly string[], map?: TagMap): string {
    return map?.tags[tag]?.color ?? TRACK_COLORS[Math.max(0, [...tags].sort().indexOf(tag)) % TRACK_COLORS.length]!;
  }

  /** Draw these paths (replacing any drawn before). */
  setPaths(paths: readonly TrackPath[], map?: TagMap): void {
    this.clear(this.pathGroup);
    const tags = paths.map((p) => p.tag);
    for (const p of paths) {
      const pos: number[] = [];
      for (const line of p.lines) for (let i = 1; i < line.length; i++) pos.push(line[i - 1]![0], this.y, line[i - 1]![1], line[i]![0], this.y, line[i]![1]);
      if (!pos.length) continue;
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(pos, 3));
      const l = new LineSegments(g, new LineBasicMaterial({ color: new Color(this.colorOf(p.tag, tags, map)), transparent: true, opacity: 0.85 }));
      l.name = `path:${p.tag}`;
      this.pathGroup.add(l);
    }
  }

  /** Draw a grid (occupancy or dwell) on the floor, or none. Cells with no time are clear. */
  setGrid(grid: TrackGrid | null): void {
    if (this.grid) {
      this.group.remove(this.grid);
      this.grid.geometry.dispose();
      const m = this.grid.material as MeshBasicMaterial;
      m.map?.dispose();
      m.dispose();
      this.grid = null;
    }
    if (!grid || grid.max <= 0) return;
    const c = new Color(this.opts.gridColor ?? '#c2410c');
    const top = this.opts.gridOpacity ?? 0.75;
    const data = new Uint8Array(grid.cols * grid.rows * 4);
    for (let i = 0; i < grid.seconds.length; i++) {
      const v = grid.seconds[i]! / grid.max;
      if (v <= 0) continue;
      // Light to full colour as time grows (sqrt, so short stays are still seen).
      const k = Math.sqrt(v);
      data[i * 4] = Math.round(255 * (1 - k + k * c.r));
      data[i * 4 + 1] = Math.round(255 * (1 - k + k * c.g));
      data[i * 4 + 2] = Math.round(255 * (1 - k + k * c.b));
      data[i * 4 + 3] = Math.round(255 * top * (0.25 + 0.75 * k));
    }
    const tex = new DataTexture(data, grid.cols, grid.rows, RGBAFormat);
    tex.magFilter = tex.minFilter = NearestFilter;
    tex.colorSpace = SRGBColorSpace;
    tex.needsUpdate = true;
    const w = grid.cols * grid.cell;
    const h = grid.rows * grid.cell;
    const mesh = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: DoubleSide }));
    // Turned to lie on the floor: the plane's +y becomes world +z, so texture row 0 (z0) is at the low-z edge.
    mesh.rotation.x = Math.PI / 2;
    mesh.position.set(grid.x0 + w / 2, this.y / 2, grid.z0 + h / 2);
    mesh.renderOrder = 1;
    mesh.name = 'track-grid';
    this.grid = mesh;
    this.group.add(mesh);
  }

  /** Put a marker at each tag's position (tags not given are taken away). */
  setMarkers(at: Readonly<Record<string, { x: number; z: number }>>, map?: TagMap): void {
    const tags = Object.keys(at);
    for (const [tag, m] of this.markers)
      if (!(tag in at)) {
        this.markerGroup.remove(m);
        m.geometry.dispose();
        (m.material as MeshBasicMaterial).dispose();
        this.markers.delete(tag);
      }
    for (const tag of tags) {
      let m = this.markers.get(tag);
      if (!m) {
        const person = map?.tags[tag]?.kind === 'person' || (!map && /\/person\//.test(tag));
        m = new Mesh(new CylinderGeometry(person ? 0.25 : 0.45, person ? 0.25 : 0.45, person ? 1.7 : 1.2, 16), new MeshBasicMaterial({ color: new Color(this.colorOf(tag, tags, map)) }));
        m.name = `tag:${tag}`;
        this.markers.set(tag, m);
        this.markerGroup.add(m);
      }
      const h = (m.geometry as CylinderGeometry).parameters.height;
      m.position.set(at[tag]!.x, this.y + h / 2, at[tag]!.z);
    }
  }

  private clear(g: Group): void {
    for (const o of [...g.children]) {
      g.remove(o);
      (o as Mesh).geometry?.dispose();
      ((o as Mesh).material as MeshBasicMaterial | undefined)?.dispose();
    }
  }

  /** Free everything. */
  dispose(): void {
    this.clear(this.pathGroup);
    this.setMarkers({});
    this.setGrid(null);
  }
}

/** A small legend for a grid: a colour bar from 0 to its largest value, in seconds or minutes. For a page. */
export function gridLegend(grid: TrackGrid, label = 'Time here'): string {
  const max = grid.max;
  const fmt = max >= 120 ? `${(max / 60).toFixed(0)} min` : `${max.toFixed(0)} s`;
  return `${label}: 0 → ${fmt} per ${grid.cell} m cell`;
}

