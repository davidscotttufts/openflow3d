// SKU labels on the totes near the camera: a printed label (the tote's real SKU and a
// barcode) on all four sides, drawn as one instanced mesh. Labels are painted on demand
// into an atlas of 128 cells, reused least-recently-first, so any number of SKUs works.
import { writeMatrix } from '../../src/three/index.js';
import type { Simulation } from '../../src/core/index.js';
import {
  CanvasTexture,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  type Object3D,
  PlaneGeometry,
  SRGBColorSpace,
  Vector3,
} from 'three';

const COLS = 8;
const ROWS = 16;
const CW = 256; // cell size in pixels
const CH = 80;
const MAX = 512; // labels drawn at once (four per tote)
const RANGE = 12; // metres from the camera
const LABEL_W = 0.3; // printed label on a long side, metres (covers the moulded text)
const LABEL_H = 0.094;

export interface SkuLabels {
  object: Object3D;
  /** Place the labels for the loads near the camera. */
  update(sim: Simulation, camera: Object3D): void;
}

export function makeSkuLabels(opts: { kinds?: string[]; skuOf?: (data: Record<string, unknown>) => string | undefined } = {}): SkuLabels {
  const kinds = new Set(opts.kinds ?? ['tote']);
  const skuOf = opts.skuOf ?? ((d) => d.sku as string | undefined);
  const canvas = document.createElement('canvas');
  canvas.width = COLS * CW;
  canvas.height = ROWS * CH;
  const ctx = canvas.getContext('2d')!;
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;

  // Cells: which SKU each holds, and when it was last used.
  const cellOf = new Map<string, number>();
  const skuIn: (string | null)[] = Array(COLS * ROWS).fill(null);
  const used = new Float64Array(COLS * ROWS);
  let frame = 0;
  let dirty = false;

  const paint = (cell: number, sku: string) => {
    const x = (cell % COLS) * CW;
    const y = Math.floor(cell / COLS) * CH;
    ctx.fillStyle = '#fbfbf7';
    ctx.fillRect(x, y, CW, CH);
    ctx.strokeStyle = '#2b2f33';
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 2, y + 2, CW - 4, CH - 4);
    ctx.fillStyle = '#111';
    ctx.font = 'bold 34px ui-monospace, Menlo, Consolas, monospace';
    ctx.textBaseline = 'top';
    ctx.fillText(sku, x + 12, y + 8, CW - 24);
    // A barcode from the SKU's characters (decorative, but stable per SKU).
    let h = 2166136261;
    for (const ch of sku) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    let bx = x + 12;
    while (bx < x + CW - 14) {
      h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
      const w = 1 + ((h >>> 3) & 3);
      if ((h >>> 7) & 1) ctx.fillRect(bx, y + 48, w, 24);
      bx += w + 1;
    }
  };

  const cellFor = (sku: string): number => {
    let c = cellOf.get(sku);
    if (c === undefined) {
      // The least recently used cell.
      c = 0;
      for (let i = 1; i < used.length; i++) if (used[i]! < used[c]!) c = i;
      const old = skuIn[c];
      if (old) cellOf.delete(old);
      skuIn[c] = sku;
      cellOf.set(sku, c);
      paint(c, sku);
      dirty = true;
    }
    used[c] = frame;
    return c;
  };

  const geo = new PlaneGeometry(1, 1);
  const cellAttr = new InstancedBufferAttribute(new Float32Array(MAX * 2), 2);
  geo.setAttribute('aCell', cellAttr);
  const mat = new MeshStandardMaterial({ map: tex, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2 });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aCell;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>\n#ifdef USE_MAP\nvMapUv = (vec2(uv.x, 1.0 - uv.y) + aCell) / vec2(${COLS}.0, ${ROWS}.0);\n#endif`);
  };
  tex.flipY = false;
  const mesh = new InstancedMesh(geo, mat, MAX);
  mesh.name = 'sku-labels';
  mesh.frustumCulled = false;
  mesh.count = 0;

  const cam = new Vector3();
  const m = new Matrix4();
  const local = new Matrix4();
  const near: { d: number; i: number }[] = [];
  const found: { load: Parameters<Parameters<Simulation['forEachLoad']>[0]>[0]; pose: { x: number; y: number; z: number; yaw: number; pitch: number }; sku: string; d: number }[] = [];

  return {
    object: mesh,
    update(sim, camera) {
      frame++;
      camera.getWorldPosition(cam);
      found.length = 0;
      sim.forEachLoad((load, pose) => {
        if (!kinds.has(load.kind)) return;
        const d = Math.hypot(pose.x - cam.x, pose.y - cam.y, pose.z - cam.z);
        if (d > RANGE) return;
        const sku = skuOf(load.data as Record<string, unknown>);
        if (!sku) return;
        found.push({ load, pose: { ...pose }, sku, d });
      });
      found.sort((a, b) => a.d - b.d);
      near.length = 0;
      let n = 0;
      for (const f of found) {
        if (n + 4 > MAX) break;
        const c = cellFor(f.sku);
        const col = c % COLS;
        const row = Math.floor(c / COLS);
        writeMatrix(f.load, f.pose, m);
        const L = f.load.length * 0.96;
        const H = f.load.height;
        const W = f.load.width;
        // Long sides (±z) and ends (±x), in the load's unit box (x, z in ±0.5, y in 0..1),
        // a little below half height, sized in metres.
        for (const [rot, ox, oz, w] of [[0, 0, 0.5 + 0.004 / W, LABEL_W], [Math.PI, 0, -0.5 - 0.004 / W, LABEL_W], [Math.PI / 2, 0.5 + 0.004 / L, 0, LABEL_W * 0.66], [-Math.PI / 2, -0.5 - 0.004 / L, 0, LABEL_W * 0.66]] as const) {
          const across = rot === 0 || rot === Math.PI ? L : W;
          local.makeRotationY(rot);
          local.scale(new Vector3(w / across, (LABEL_H * w) / LABEL_W / H, 1));
          local.setPosition(ox, 0.42, oz);
          mesh.setMatrixAt(n, local.premultiply(m));
          cellAttr.setXY(n, col, row);
          n++;
        }
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      cellAttr.needsUpdate = true;
      if (dirty) {
        tex.needsUpdate = true;
        dirty = false;
      }
    },
  };
}
