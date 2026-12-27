// Whether a glTF file's accessors fit the bytes behind them. Shared by
// inspectGltf and by the triangle reader (glb-triangles.ts).

/** The parts of a glTF file `accessorProblem` reads. */
export interface GltfAccessors {
  accessors?: { count: number; bufferView?: number; byteOffset?: number; componentType?: number; type?: string }[];
  bufferViews?: { buffer?: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  buffers?: { uri?: string; byteLength?: number }[];
}

export const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
export const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

/**
 * An accessor whose count doesn't fit the bytes behind it (its bufferView, and
 * that view's buffer), or null when every accessor fits. So a corrupt or
 * hostile `count` (1e12) is an error, not a report of a trillion vertices.
 */
export function accessorProblem(json: GltfAccessors): string | null {
  const views = json.bufferViews ?? [];
  const buffers = json.buffers ?? [];
  for (const [i, v] of views.entries()) {
    const b = buffers[v?.buffer ?? 0];
    const end = (v?.byteOffset ?? 0) + (v?.byteLength ?? NaN);
    if (!(Number.isSafeInteger(end) && end >= 0)) return `glTF: bufferView ${i} has byteLength ${String(v?.byteLength)} and byteOffset ${String(v?.byteOffset ?? 0)}; they must be whole numbers ≥ 0`;
    if (b && typeof b.byteLength === 'number' && end > b.byteLength) return `glTF: bufferView ${i} ends at byte ${end}, past the end of buffer ${v.buffer ?? 0} (${b.byteLength} bytes)`;
  }
  for (const [i, a] of (json.accessors ?? []).entries()) {
    if (!a || !(Number.isSafeInteger(a.count) && a.count >= 0)) return `glTF: accessor ${i} has count ${String(a?.count)}; it must be a whole number ≥ 0`;
    // min and max are numbers in valid glTF; null is what a writer gives for NaN or Infinity (JSON has neither), so the bounds can't be trusted.
    for (const k of ['min', 'max'] as const) {
      const m = (a as { min?: unknown; max?: unknown })[k];
      if (m !== undefined && !(Array.isArray(m) && m.every((x) => typeof x === 'number' && Number.isFinite(x))))
        return `glTF: accessor ${i} has ${k} ${JSON.stringify(m)}; every entry must be a finite number (null means the data holds NaN or Infinity)`;
    }
    if (a.bufferView === undefined) continue;
    const v = views[a.bufferView];
    if (!v) return `glTF: accessor ${i} uses bufferView ${a.bufferView}, which does not exist (there are ${views.length})`;
    const elem = (COMPONENTS[a.type ?? ''] ?? 0) * (COMPONENT_BYTES[a.componentType ?? 0] ?? 0);
    if (!elem || !a.count) continue;
    const stride = v.byteStride ?? elem;
    const need = (a.byteOffset ?? 0) + stride * (a.count - 1) + elem;
    if (need > v.byteLength)
      return `glTF: accessor ${i} has count ${a.count.toLocaleString('en-US')}, which needs ${need.toLocaleString('en-US')} bytes, but its bufferView ${a.bufferView} has ${v.byteLength.toLocaleString('en-US')}`;
  }
  return null;
}
