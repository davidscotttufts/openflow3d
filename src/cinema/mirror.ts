// A polished floor's reflection: the scene drawn once more from under the
// floor, small and then blurred by its own mipmaps, for the floor's material
// to mix in. Only the better qualities pay for it.
import { HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Matrix4, type Object3D, PerspectiveCamera, Plane, type Scene, type Texture, Vector3, Vector4, type WebGLRenderer, WebGLRenderTarget } from 'three';

/** What the floor's material reads (shared with every copy of it). */
export interface MirrorState {
  map: { value: Texture | null };
  matrix: { value: Matrix4 };
  /** How strong the reflection is, 0 (off) to 1. */
  amount: { value: number };
}

export class FloorMirror {
  readonly state: MirrorState = { map: { value: null }, matrix: { value: new Matrix4() }, amount: { value: 0 } };
  private target: WebGLRenderTarget | null = null;
  private readonly cam = new PerspectiveCamera();
  private readonly size = new Vector4();

  /** `hide`: things the reflection leaves out (the floor itself). */
  constructor(
    private readonly y: number,
    private readonly hide: readonly Object3D[],
  ) {}

  /** Draw the reflection for this camera; `amount` 0 switches it off and costs nothing. */
  render(r: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, amount: number): void {
    this.state.amount.value = 0;
    if (!(amount > 0.01) || camera.position.y <= this.y) return;
    r.getViewport(this.size);
    const ratio = r.getPixelRatio();
    const w = Math.max(64, Math.round((this.size.z * ratio) / 2));
    const h = Math.max(64, Math.round((this.size.w * ratio) / 2));
    if (!this.target || this.target.width !== w || this.target.height !== h) {
      this.target?.dispose();
      this.target = new WebGLRenderTarget(w, h, { type: HalfFloatType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter });
      this.state.map.value = this.target.texture;
    }
    // The camera's reflection in the plane y = this.y.
    camera.updateMatrixWorld();
    const c = this.cam;
    const p = camera.getWorldPosition(new Vector3());
    const look = camera.getWorldDirection(new Vector3());
    c.position.set(p.x, 2 * this.y - p.y, p.z);
    c.up.set(0, 1, 0);
    c.lookAt(c.position.x + look.x, c.position.y - look.y, c.position.z + look.z);
    c.updateMatrixWorld();
    c.projectionMatrix.copy(camera.projectionMatrix);
    c.far = camera.far;
    this.state.matrix.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);
    // Cut away what is below the floor: an oblique near plane.
    const plane = new Plane(new Vector3(0, 1, 0), -this.y).applyMatrix4(c.matrixWorldInverse);
    const clip = new Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const m = c.projectionMatrix.elements;
    const q = new Vector4((Math.sign(clip.x) + m[8]!) / m[0]!, (Math.sign(clip.y) + m[9]!) / m[5]!, -1, (1 + m[10]!) / m[14]!);
    clip.multiplyScalar(2 / clip.dot(q));
    m[2] = clip.x;
    m[6] = clip.y;
    m[10] = clip.z + 1;
    m[14] = clip.w;
    c.projectionMatrixInverse.copy(c.projectionMatrix).invert();

    const seen = this.hide.filter((o) => o.visible);
    for (const o of seen) o.visible = false;
    const target = r.getRenderTarget();
    const shadows = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false;
    r.setRenderTarget(this.target);
    r.clear();
    r.render(scene, c);
    r.setRenderTarget(target);
    r.shadowMap.autoUpdate = shadows;
    for (const o of seen) o.visible = true;
    this.state.amount.value = amount;
  }

  dispose(): void {
    this.target?.dispose();
  }
}
