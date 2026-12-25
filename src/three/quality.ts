// Picture settings of a FlowView: checking a preset and its overrides, and
// texture filtering. Page scripts (dist/standalone/scene*.js), which never set
// quality options, get a stub of this file (scripts/build-standalone.mjs).
import type { Object3D, Mesh, Texture, WebGLRenderer } from 'three';
import { warnUnknownKeys } from '../core/equipment/check.js';
import { shown } from './equipment.js';

/** Picture presets: 'low' and 'high' are `quality`'s; 'medium' sits between. */
export type QualityPreset = 'low' | 'medium' | 'high';

/** The picture settings a view draws with (`FlowView.qualitySettings`). */
export interface ViewQualitySettings {
  /** The preset the rest started from. Antialiasing and the GPU power preference follow the preset the view was built with. */
  preset: QualityPreset;
  /** Sun shadows (also need `theme.shadows` and a lighting preset with a sun). high, medium: on; low: off. */
  shadows: boolean;
  /** Sun shadow map size in pixels: a power of two from 256 to 8192 (drawn at most at the GPU's largest texture size). high: 2048; medium, low: 1024. */
  shadowMapSize: number;
  /** Highest device pixel ratio drawn, from 0.25 to 4; at 1 or below, exactly this ratio. high: 2; medium: 1.5; low: 1. */
  pixelRatio: number;
  /** Anisotropic filtering for textured models, from 0 to 16 (capped at the GPU's maximum); 0 leaves textures as loaded. Every preset: 0. */
  anisotropy: number;
  /** Load model `lod` distances are multiplied by this, from 0.05 to 20: below 1, simpler models nearer the camera. high, low: 1; medium: 0.75. */
  lodScale: number;
}

/** A preset and overrides, for `qualityOptions` and `setQuality`. */
export type QualityOptions = Partial<ViewQualitySettings>;

/** Bounds of the number settings: outside them a canvas comes out empty (pixelRatio near 0) or a GPU runs out of memory. */
const RANGES: Record<string, [number, number]> = { pixelRatio: [0.25, 4], shadowMapSize: [256, 8192], anisotropy: [0, 16], lodScale: [0.05, 20] };

/** Settings from `base`, or from the preset `o.preset` names, with `o`'s overrides; checked. */
export function qualityOf(presets: Record<QualityPreset, ViewQualitySettings>, base: ViewQualitySettings, o: QualityOptions, who: string): ViewQualitySettings {
  if (!o || typeof o !== 'object') throw new TypeError(`${who}: expected a preset or settings, got ${shown(o)}`);
  const keys = Object.keys(presets.high);
  warnUnknownKeys((m) => console.warn(`openflow3d: ${m}`), who, o, keys);
  const q = { ...(Object.hasOwn(presets, o.preset!) ? presets[o.preset!] : base) } as Record<string, unknown>;
  for (const k of keys) {
    if ((o as Record<string, unknown>)[k] !== undefined) q[k] = (o as Record<string, unknown>)[k];
    const v = q[k] as number;
    if (k === 'preset' ? !Object.hasOwn(presets, v) : k === 'shadows' ? typeof v !== 'boolean' : !(typeof v === 'number' && v >= 0 && v < Infinity && (v > 0 || k === 'anisotropy')))
      throw new RangeError(`${who}: ${k} cannot be ${shown(v)} (see ViewQualitySettings)`);
    const range = RANGES[k];
    if (range && !(v >= range[0] && v <= range[1] && (k !== 'shadowMapSize' || Number.isInteger(Math.log2(v)))))
      throw new RangeError(`${who}: ${k} must be ${k === 'shadowMapSize' ? 'a power of two ' : ''}from ${range[0]} to ${range[1]}, got ${shown(v)}`);
  }
  return q as unknown as ViewQualitySettings;
}


/** Anisotropic filtering on every texture under `root` (models included), when `q` asks for it. */
export function filterTextures(renderer: WebGLRenderer, q: ViewQualitySettings, root: Object3D): void {
  const a = q.anisotropy && Math.min(q.anisotropy, renderer.capabilities.getMaxAnisotropy());
  if (a)
    root.traverse((o) => {
      const m = (o as Mesh).material;
      for (const x of Array.isArray(m) ? m : m ? [m] : [])
        for (const t of Object.values(x)) if ((t as Texture | null)?.isTexture && t.anisotropy !== a) (t.anisotropy = a), (t.needsUpdate = true);
    });
}

/** The shadow map size drawn: `q.shadowMapSize`, at most the GPU's largest texture. */
export function shadowMapSizeFor(renderer: WebGLRenderer, q: ViewQualitySettings): number {
  const max = (renderer.capabilities as { maxTextureSize?: number } | undefined)?.maxTextureSize;
  return max && max > 0 ? Math.min(q.shadowMapSize, 2 ** Math.floor(Math.log2(max))) : q.shadowMapSize;
}
