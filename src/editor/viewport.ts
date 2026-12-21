// The editor's plan camera as plain numbers: which floor point is in the
// middle of the screen and how many pixels a metre takes. The browser part
// copies it onto FlowView's plan camera. No DOM and no three.js.
import type { XZ } from './geometry.js';

/** A top-down view of the floor: +x to the right, +z down the screen. */
export class Viewport {
  /** The floor point at the middle of the screen. */
  centre: XZ = [0, 0];
  /** Pixels per metre. */
  scale = 40;
  /** Size of the drawing area in CSS pixels. */
  width = 800;
  height = 600;
  /** Limits of `scale` (pixels per metre). */
  static readonly MIN_SCALE = 2;
  static readonly MAX_SCALE = 400;

  /** Where a floor point shows, in pixels from the drawing area's top left. */
  toScreen(p: XZ): [number, number] {
    return [(p[0] - this.centre[0]) * this.scale + this.width / 2, (p[1] - this.centre[1]) * this.scale + this.height / 2];
  }

  /** The floor point under a pixel. */
  toWorld(x: number, y: number): XZ {
    return [(x - this.width / 2) / this.scale + this.centre[0], (y - this.height / 2) / this.scale + this.centre[1]];
  }

  /** Set the drawing area's size (pixels). */
  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
  }

  /** Move the view by a drag of (dx, dy) pixels: the floor follows the pointer. */
  pan(dx: number, dy: number): void {
    this.centre = [this.centre[0] - dx / this.scale, this.centre[1] - dy / this.scale];
  }

  /** Zoom by `factor` (> 1 closer) keeping the floor point under pixel (x, y) where it is. */
  zoomAt(x: number, y: number, factor: number): void {
    if (!(factor > 0) || !Number.isFinite(factor)) throw new RangeError(`Viewport.zoomAt: factor must be a number > 0, got ${factor}`);
    const before = this.toWorld(x, y);
    this.scale = Math.min(Viewport.MAX_SCALE, Math.max(Viewport.MIN_SCALE, this.scale * factor));
    const after = this.toWorld(x, y);
    this.centre = [this.centre[0] + before[0] - after[0], this.centre[1] + before[1] - after[1]];
  }

  /** Show the box [minX, minZ, maxX, maxZ] whole, with `margin` pixels round it. */
  fit(box: readonly [number, number, number, number] | null, margin = 40): void {
    if (!box) {
      this.centre = [0, 0];
      return;
    }
    const [x0, z0, x1, z1] = box;
    this.centre = [(x0 + x1) / 2, (z0 + z1) / 2];
    const w = Math.max(x1 - x0, 1);
    const h = Math.max(z1 - z0, 1);
    const s = Math.min((this.width - 2 * margin) / w, (this.height - 2 * margin) / h);
    this.scale = Math.min(Viewport.MAX_SCALE, Math.max(Viewport.MIN_SCALE, Number.isFinite(s) && s > 0 ? s : 40));
  }

  /** Half the visible width and height in metres, for an orthographic camera. */
  halfSize(): [number, number] {
    return [this.width / 2 / this.scale, this.height / 2 / this.scale];
  }
}
