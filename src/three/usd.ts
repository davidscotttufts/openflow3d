import { Color, Group, InstancedMesh, type Material, Matrix4, Mesh, MeshStandardMaterial, type Object3D } from 'three';

export interface UsdzOptions {
  /** Leave out hidden objects. Default true. */
  onlyVisible?: boolean;
  /** Most instances exported per instanced mesh (loads, rollers, …). Default 20,000. */
  maxInstances?: number;
  /** Leave out objects whose name matches, e.g. /^heat|^label/. */
  exclude?: RegExp;
}

/**
 * The scene as it is now, as a USDZ file (OpenUSD), for NVIDIA Omniverse, Apple
 * Quick Look / Reality Composer, Blender and other USD tools. Instanced meshes
 * are written out one placed copy per instance (sharing geometry), per-instance
 * colours become materials, and non-PBR materials are converted. A snapshot:
 * motion is not exported.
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

/** The scene as plain meshes in world space: instances expanded, materials made PBR. Used by `exportUSDZ`. */
export function flattenForExport(root: Object3D, opts: UsdzOptions = {}): Group {
  const onlyVisible = opts.onlyVisible ?? true;
  const max = opts.maxInstances ?? 20_000;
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
    if (opts.exclude?.test(o.name)) return;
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
      const copy = new Mesh(o.geometry, mats.length === 1 ? standard(mats[0]!) : mats.map((x) => standard(x)));
      copy.name = o.name;
      o.matrixWorld.decompose(copy.position, copy.quaternion, copy.scale);
      group.add(copy);
    }
    for (const ch of o.children) visit(ch);
  };
  visit(root);
  return group;
}
