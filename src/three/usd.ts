import { BufferAttribute, type BufferGeometry, Color, Group, InstancedMesh, type Material, Matrix4, Mesh, MeshStandardMaterial, type Object3D, SkinnedMesh, Vector3, Vector4 } from 'three';

export interface UsdzOptions {
  /** Leave out hidden objects. Default true. */
  onlyVisible?: boolean;
  /** Most instances exported per instanced mesh (loads, rollers, …): a whole number >= 0. Default 20,000. */
  maxInstances?: number;
  /** Leave out objects whose name matches, e.g. /^heat|^label/ (the `g` and `y` flags are ignored). */
  exclude?: RegExp;
}

/**
 * The scene as it is now, as a USDZ file (OpenUSD), for NVIDIA Omniverse, Apple
 * Quick Look / Reality Composer, Blender and other USD tools. Instanced meshes
 * are written out one placed copy per instance (sharing geometry), per-instance
 * colours become materials, and non-PBR materials are converted. Skinned meshes
 * (people, robots) are written in their current pose. A snapshot: motion is not
 * exported.
 *
 * ```ts
 * const bytes = await exportUSDZ(view.scene);
 * download(new Blob([bytes], { type: 'model/vnd.usdz+zip' }), 'layout.usdz');
 * ```
 *
 * Loads three's USDZExporter on first use, so it costs nothing until then.
 */
export async function exportUSDZ(root: Object3D, opts: UsdzOptions = {}): Promise<Uint8Array> {
  const { USDZExporter } = await import('three/examples/jsm/exporters/USDZExporter.js');
  const flat = flattenForExport(root, opts);
  const out = await new USDZExporter().parseAsync(flat, { quickLookCompatible: false } as never);
  return out;
}

/** A skinned mesh's geometry in its current pose (bone transforms applied), without skin attributes. */
function bakeSkin(o: SkinnedMesh): BufferGeometry {
  const src = o.geometry;
  const g = src.clone();
  g.deleteAttribute('skinIndex');
  g.deleteAttribute('skinWeight');
  const pos = src.getAttribute('position');
  if (!o.skeleton || !pos || !src.getAttribute('skinIndex') || !src.getAttribute('skinWeight')) return g;
  const out = new Float32Array(pos.count * 3);
  const v = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    o.applyBoneTransform(i, v.fromBufferAttribute(pos, i));
    v.toArray(out, i * 3);
  }
  g.setAttribute('position', new BufferAttribute(out, 3));
  const nrm = src.getAttribute('normal');
  if (nrm) {
    const n = new Float32Array(nrm.count * 3);
    const d = new Vector4();
    for (let i = 0; i < nrm.count; i++) {
      o.applyBoneTransform(i, d.set(nrm.getX(i), nrm.getY(i), nrm.getZ(i), 0));
      v.set(d.x, d.y, d.z).normalize().toArray(n, i * 3);
    }
    g.setAttribute('normal', new BufferAttribute(n, 3));
  }
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** The scene as plain meshes in world space: instances expanded, skinned meshes posed, materials made PBR. Used by `exportUSDZ`. */
export function flattenForExport(root: Object3D, opts: UsdzOptions = {}): Group {
  const onlyVisible = opts.onlyVisible ?? true;
  const max = opts.maxInstances ?? 20_000;
  if (typeof onlyVisible !== 'boolean') throw new TypeError(`exportUSDZ: onlyVisible must be true or false, got ${String(onlyVisible)}`);
  if (typeof max !== 'number' || !Number.isInteger(max) || max < 0)
    throw new RangeError(`exportUSDZ: maxInstances must be a whole number >= 0, got ${String(opts.maxInstances)}`);
  if (opts.exclude !== undefined && !(opts.exclude instanceof RegExp))
    throw new TypeError(`exportUSDZ: exclude must be a RegExp, got ${typeof opts.exclude}`);
  // A /g or /y regex is stateful (lastIndex): test with a copy without those flags.
  const exclude = opts.exclude && new RegExp(opts.exclude.source, opts.exclude.flags.replace(/[gy]/g, ''));
  const group = new Group();
  group.name = 'openflow3d';
  const pbr = new Map<string, MeshStandardMaterial>();
  const standard = (m: Material, tint?: Color): MeshStandardMaterial => {
    const base = m as Partial<MeshStandardMaterial> & { color?: Color };
    const color = tint ?? base.color ?? new Color(0xcccccc);
    const key = `${m.uuid}|${tint ? tint.getHexString() : ''}`;
    let s = pbr.get(key);
    if (!s) {
      s = new MeshStandardMaterial({
        color,
        roughness: base.roughness ?? 0.7,
        metalness: base.metalness ?? 0,
        map: base.map ?? null,
        transparent: m.transparent,
        opacity: m.opacity,
      });
      s.name = m.name;
      pbr.set(key, s);
    }
    return s;
  };
  root.updateMatrixWorld(true);
  const m = new Matrix4();
  const c = new Color();
  const visit = (o: Object3D) => {
    if (onlyVisible && !o.visible) return;
    if (exclude?.test(o.name)) return;
    if (o instanceof InstancedMesh) {
      const n = Math.min(o.count, max);
      if (o.count > max)
        console.warn(`exportUSDZ: "${o.name || 'instanced mesh'}" has ${o.count} instances; only the first ${max} are exported (raise maxInstances)`);
      const mat = Array.isArray(o.material) ? o.material[0]! : o.material;
      for (let i = 0; i < n; i++) {
        o.getMatrixAt(i, m);
        // Hidden instances are scaled to zero.
        if (Math.abs(m.determinant()) < 1e-12) continue;
        if (o.instanceColor) o.getColorAt(i, c);
        const copy = new Mesh(o.geometry, standard(mat, o.instanceColor ? c.clone() : undefined));
        copy.name = `${o.name || 'instance'}_${i}`;
        copy.matrixAutoUpdate = false;
        copy.matrix.multiplyMatrices(o.matrixWorld, m);
        copy.matrix.decompose(copy.position, copy.quaternion, copy.scale);
        group.add(copy);
      }
    } else if (o instanceof Mesh) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const geometry = o instanceof SkinnedMesh ? bakeSkin(o) : o.geometry;
      const copy = new Mesh(geometry, mats.length === 1 ? standard(mats[0]!) : mats.map((x) => standard(x)));
      copy.name = o.name;
      o.matrixWorld.decompose(copy.position, copy.quaternion, copy.scale);
      group.add(copy);
    }
    for (const ch of o.children) visit(ch);
  };
  visit(root);
  return group;
}
