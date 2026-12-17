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
  if (!root || typeof (root as Partial<Object3D>).traverse !== 'function')
    throw new TypeError(`exportUSDZ: root must be a three.js object (a Scene, Group or Mesh, such as view.scene), got ${root === null ? 'null' : typeof root}`);
  if (opts === null || typeof opts !== 'object') throw new TypeError(`exportUSDZ: options must be an object, got ${opts === null ? 'null' : typeof opts}`);
  // A misspelt option would silently fall back to its default (openflow3d-tools.js shares the global, so no core helper here).
  const known = ['onlyVisible', 'maxInstances', 'exclude'];
  for (const k of Object.keys(opts)) {
    if (known.includes(k)) continue;
    const near = known.find((n) => n.slice(0, 2).toLowerCase() === k.slice(0, 2).toLowerCase());
    console.warn(`openflow3d: exportUSDZ: unknown option "${k}" is ignored${near ? ` (did you mean "${near}"?)` : ''}`);
  }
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
    // An instance's colour multiplies the material's, as on screen.
    const color = tint && base.color ? tint.multiply(base.color) : (tint ?? base.color ?? new Color(0xcccccc));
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
  /** Geometries already checked for non-finite vertices (shared ones are checked once). */
  const checked = new WeakSet<BufferGeometry>();
  const m = new Matrix4();
  const c = new Color();
  const visit = (o: Object3D) => {
    if (onlyVisible && !o.visible) return;
    if (exclude?.test(o.name)) return;
    if (o instanceof InstancedMesh && drawable(o.geometry)) {
      const n = Math.min(o.count, max);
      if (o.count > max)
        console.warn(`exportUSDZ: "${o.name || 'instanced mesh'}" has ${o.count} instances; only the first ${max} are exported (raise maxInstances)`);
      const mat = Array.isArray(o.material) ? o.material[0]! : o.material;
      checkGeometry(o, o.geometry, checked);
      for (let i = 0; i < n; i++) {
        o.getMatrixAt(i, m);
        if (!m.elements.every(Number.isFinite))
          throw new RangeError(`exportUSDZ: instance ${i} of ${nameOf(o)} has a non-finite (NaN or infinite) placement; USD files can't hold it. Fix the instance matrix, or leave the mesh out with exclude`);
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
    } else if (o instanceof Mesh && drawable(o.geometry)) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const geometry = o instanceof SkinnedMesh ? bakeSkin(o) : o.geometry;
      checkGeometry(o, geometry, checked);
      const copy = new Mesh(geometry, mats.length === 1 ? standard(mats[0]!) : mats.map((x) => standard(x)));
      copy.name = o.name;
      if (!o.matrixWorld.elements.every(Number.isFinite))
        throw new RangeError(`exportUSDZ: ${nameOf(o)} has a non-finite (NaN or infinite) position, rotation or scale (its own or a parent's); USD files can't hold it. Fix it, or leave the mesh out with exclude`);
      o.matrixWorld.decompose(copy.position, copy.quaternion, copy.scale);
      group.add(copy);
    }
    for (const ch of o.children) visit(ch);
  };
  visit(root);
  return group;
}

/** A mesh's name for messages: its name, else its type and its nearest named parent. */
function nameOf(o: Object3D): string {
  if (o.name) return `mesh "${o.name}"`;
  let p = o.parent;
  while (p && !p.name) p = p.parent;
  return `an unnamed ${o.type}${p ? ` in "${p.name}"` : ''}`;
}

/** True when the geometry has vertices to draw; empty geometry is skipped (USD needs at least one point). */
function drawable(g: BufferGeometry | undefined): boolean {
  const pos = g?.getAttribute?.('position');
  return !!pos && pos.count > 0;
}

/** Vertex positions must be finite numbers: a NaN makes an invalid USD file. */
function checkGeometry(o: Object3D, g: BufferGeometry, checked: WeakSet<BufferGeometry>): void {
  if (checked.has(g)) return;
  checked.add(g);
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z))
      throw new RangeError(
        `exportUSDZ: ${nameOf(o)} has a non-finite vertex (index ${i}: ${x}, ${y}, ${z}); USD files can't hold NaN or infinite points. Fix the geometry, or leave the mesh out with exclude`,
      );
  }
}
