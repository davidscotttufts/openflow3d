/** A ground plane under the site with a map or aerial image you supply (no map service is called). */
import { DoubleSide, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, type Texture } from 'three';

export interface GroundImageOptions {
  /** The image as a three.js texture (load it yourself, from a file you have the right to use). */
  texture: Texture;
  /** Plan x and z of the image's centre, and its size in metres. */
  x: number;
  z: number;
  width: number;
  depth: number;
  /** Turn about the vertical, degrees counter-clockwise seen from above. Default 0. */
  rotation?: number;
  /** Height, metres; a little below the floor by default (−0.02). */
  y?: number;
  opacity?: number;
}

/** A flat image on the ground; add it to a scene (and to a layer). */
export function groundImage(o: GroundImageOptions): Mesh {
  if (!(o.width > 0 && o.depth > 0)) throw new RangeError('groundImage: width and depth must be above 0');
  o.texture.colorSpace = SRGBColorSpace;
  const m = new Mesh(new PlaneGeometry(o.width, o.depth), new MeshBasicMaterial({ map: o.texture, side: DoubleSide, transparent: (o.opacity ?? 1) < 1, opacity: o.opacity ?? 1 }));
  m.rotation.order = 'YXZ';
  m.rotation.x = -Math.PI / 2;
  m.rotation.y = ((o.rotation ?? 0) * Math.PI) / 180;
  m.position.set(o.x, o.y ?? -0.02, o.z);
  m.name = 'ground-image';
  return m;
}
