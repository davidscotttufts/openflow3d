/** What is in a .glb or .gltf file: enough to judge whether it suits real-time use. */
export interface AssetReport {
  bytes: number;
  generator?: string;
  extensionsUsed: string[];
  extensionsRequired: string[];
  nodes: number;
  meshes: { name: string; primitives: number; vertices: number; triangles: number; bounds?: { min: number[]; max: number[] } }[];
  vertices: number;
  triangles: number;
  materials: { name: string; textures: number; alphaMode?: string }[];
  textures: { name: string; mimeType?: string; bytes?: number }[];
  textureBytes: number;
  animations: { name: string; channels: number; duration: number }[];
  skins: number;
  /** Size of the whole model from mesh bounds (ignores node transforms), in file units. */
  size?: [number, number, number];
  /** Suggestions for real-time use. */
  advice: string[];
}

interface Gltf {
  asset?: { generator?: string };
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  nodes?: unknown[];
  meshes?: { name?: string; primitives: { attributes: Record<string, number>; indices?: number; mode?: number }[] }[];
  accessors?: { count: number; min?: number[]; max?: number[]; bufferView?: number }[];
  bufferViews?: { byteLength: number }[];
  materials?: { name?: string; alphaMode?: string; [k: string]: unknown }[];
  images?: { name?: string; uri?: string; mimeType?: string; bufferView?: number }[];
  textures?: unknown[];
  animations?: { name?: string; channels: unknown[]; samplers: { input: number }[] }[];
  skins?: unknown[];
}

/** Read a GLB (binary) or glTF (JSON) file's structure. External buffers and images are not read. */
export function inspectGltf(data: Uint8Array): AssetReport {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let json: Gltf;
  if (data.byteLength >= 20 && dv.getUint32(0, true) === 0x46546c67) {
    const len = dv.getUint32(12, true);
    if (dv.getUint32(16, true) !== 0x4e4f534a) throw new Error('GLB: first chunk is not JSON');
    json = JSON.parse(new TextDecoder().decode(data.subarray(20, 20 + len)));
  } else {
    const head = data.byteLength >= 4 ? [...data.subarray(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join(' ') : 'too short';
    try {
      json = JSON.parse(new TextDecoder().decode(data));
    } catch {
      throw new Error(`not a glTF/GLB file: no GLB header and not JSON (${data.byteLength} bytes, starts ${head})`);
    }
    if (!json || typeof json !== 'object' || Array.isArray(json) || !('asset' in json))
      throw new Error('not a glTF/GLB file: JSON without the "asset" property every glTF file has');
  }
  const acc = json.accessors ?? [];
  const meshes = (json.meshes ?? []).map((m, i) => {
    let vertices = 0;
    let triangles = 0;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const p of m.primitives) {
      const pos = acc[p.attributes.POSITION ?? -1];
      const v = pos?.count ?? 0;
      vertices += v;
      const mode = p.mode ?? 4;
      const n = p.indices !== undefined ? (acc[p.indices]?.count ?? 0) : v;
      if (mode === 4) triangles += Math.floor(n / 3);
      else if (mode === 5 || mode === 6) triangles += Math.max(0, n - 2);
      if (pos?.min && pos.max)
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k]!, pos.min[k]!);
          max[k] = Math.max(max[k]!, pos.max[k]!);
        }
    }
    return { name: m.name ?? `mesh ${i}`, primitives: m.primitives.length, vertices, triangles, bounds: Number.isFinite(min[0]) ? { min, max } : undefined };
  });
  const textureSlots = (m: Record<string, unknown>) => JSON.stringify(m).match(/"index":/g)?.length ?? 0;
  const views = json.bufferViews ?? [];
  const textures = (json.images ?? []).map((im, i) => ({
    name: im.name ?? im.uri ?? `image ${i}`,
    mimeType: im.mimeType ?? (im.uri?.match(/\.(png|jpe?g|ktx2|webp)$/i)?.[1] ? `image/${im.uri.match(/\.(png|jpe?g|ktx2|webp)$/i)![1]!.toLowerCase()}` : undefined),
    bytes: im.bufferView !== undefined ? views[im.bufferView]?.byteLength : undefined,
  }));
  const animations = (json.animations ?? []).map((a, i) => {
    let duration = 0;
    for (const s of a.samplers) duration = Math.max(duration, acc[s.input]?.max?.[0] ?? 0);
    return { name: a.name ?? `animation ${i}`, channels: a.channels.length, duration };
  });
  const vertices = meshes.reduce((t, m) => t + m.vertices, 0);
  const triangles = meshes.reduce((t, m) => t + m.triangles, 0);
  const textureBytes = textures.reduce((t, x) => t + (x.bytes ?? 0), 0);
  const all = meshes.filter((m) => m.bounds);
  const size = all.length
    ? ([0, 1, 2].map((k) => Math.max(...all.map((m) => m.bounds!.max[k]!)) - Math.min(...all.map((m) => m.bounds!.min[k]!))) as [number, number, number])
    : undefined;
  const ext = json.extensionsUsed ?? [];
  const advice: string[] = [];
  const compressed = ext.includes('EXT_meshopt_compression') || ext.includes('KHR_draco_mesh_compression');
  if (!compressed && data.byteLength > 512 * 1024) advice.push('Geometry is not compressed: try `openflow3d assets optimize` (meshopt).');
  if (textures.some((t) => t.mimeType && !/ktx2/.test(t.mimeType)) && textureBytes > 1024 * 1024) advice.push('Textures are PNG/JPEG: KTX2 (Basis) textures use far less GPU memory.');
  if (triangles > 100_000) advice.push(`${triangles.toLocaleString('en-US')} triangles: add a simplified LOD for distant views (--simplify).`);
  if ((json.meshes?.length ?? 0) > 50) advice.push(`${json.meshes!.length} meshes: merging them cuts draw calls.`);
  if (size && Math.max(...size) > 200) advice.push('The model is very large in file units: it may be in centimetres; use scale 0.01.');
  return {
    bytes: data.byteLength,
    generator: json.asset?.generator,
    extensionsUsed: ext,
    extensionsRequired: json.extensionsRequired ?? [],
    nodes: json.nodes?.length ?? 0,
    meshes,
    vertices,
    triangles,
    materials: (json.materials ?? []).map((m, i) => ({ name: m.name ?? `material ${i}`, textures: textureSlots(m), alphaMode: m.alphaMode })),
    textures,
    textureBytes,
    animations,
    skins: json.skins?.length ?? 0,
    size,
    advice,
  };
}

/** The report as readable text. */
export function formatReport(r: AssetReport): string {
  const kb = (b: number) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);
  const lines = [
    `Size: ${kb(r.bytes)}${r.generator ? ` (made by ${r.generator})` : ''}`,
    `Geometry: ${r.meshes.length} meshes, ${r.vertices.toLocaleString('en-US')} vertices, ${r.triangles.toLocaleString('en-US')} triangles`,
    r.size ? `Bounds: ${r.size.map((v) => v.toFixed(2)).join(' × ')} (file units, before node transforms)` : '',
    `Materials: ${r.materials.length}; textures: ${r.textures.length}${r.textureBytes ? ` (${kb(r.textureBytes)} embedded)` : ''}`,
    r.animations.length ? `Animations: ${r.animations.map((a) => `${a.name} (${a.duration.toFixed(2)} s)`).join(', ')}` : 'Animations: none',
    r.skins ? `Skins: ${r.skins}` : '',
    r.extensionsUsed.length ? `Extensions: ${r.extensionsUsed.join(', ')}` : '',
    ...r.meshes
      .slice()
      .sort((a, b) => b.triangles - a.triangles)
      .slice(0, 8)
      .map((m) => `  ${m.name}: ${m.triangles.toLocaleString('en-US')} triangles`),
    ...r.advice.map((a) => `→ ${a}`),
  ];
  return lines.filter(Boolean).join('\n');
}
