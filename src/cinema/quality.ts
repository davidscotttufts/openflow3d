// Render quality presets for cinematic scenes: pixel ratio (with
// supersampling) and the sun's shadow map, from a quick draft to final frames
// with 8K shadows. They sit beside FlowView's own `quality` ('high' | 'low',
// chosen when the view is made): a preset only changes what can change on a
// live renderer.
import type { DirectionalLight, Object3D, WebGLRenderer } from 'three';

/** A named quality preset. */
export type QualityName = 'draft' | 'standard' | 'final' | 'phone';

/** Every quality preset name. */
export const QUALITY_NAMES: readonly QualityName[] = ['draft', 'standard', 'final', 'phone'];

/** What a preset sets. */
export interface QualityPreset {
  /** Canvas pixels per CSS pixel, as a multiple of the screen's own (devicePixelRatio). */
  scale: number;
  /** Least and most canvas pixels per CSS pixel. Above the screen's own, frames are supersampled (drawn larger and shown smaller). */
  minRatio: number;
  maxRatio: number;
  /** Whether the sun casts shadows, and its shadow map's size in pixels (square; capped at the GPU's largest texture). */
  shadows: boolean;
  shadowMapSize: number;
  /** Shadow softening radius (PCF soft shadows). */
  shadowRadius: number;
  /** FlowView's `quality` to make the view with ('low': no antialiasing). */
  view: 'high' | 'low';
}

/**
 * The presets:
 * - draft: 1× pixels, 1K shadows: fast previews and scrubbing
 * - standard: the screen's pixels (up to 2×), 2K shadows: live viewing
 * - final: 2× supersampling (up to 4× pixels), 8K shadows: rendered video frames
 * - phone: 1× pixels, no shadows, no antialiasing: phones and small tablets
 */
export const QUALITY_PRESETS: Readonly<Record<QualityName, Readonly<QualityPreset>>> = {
  draft: { scale: 1, minRatio: 1, maxRatio: 1, shadows: true, shadowMapSize: 1024, shadowRadius: 1, view: 'high' },
  standard: { scale: 1, minRatio: 1, maxRatio: 2, shadows: true, shadowMapSize: 2048, shadowRadius: 2, view: 'high' },
  final: { scale: 2, minRatio: 2, maxRatio: 4, shadows: true, shadowMapSize: 8192, shadowRadius: 3, view: 'high' },
  phone: { scale: 1, minRatio: 1, maxRatio: 1, shadows: false, shadowMapSize: 512, shadowRadius: 1, view: 'low' },
};

/**
 * Pick a preset: `?quality=draft|standard|final|phone` in the page's address
 * if given, else 'phone' on a small touch screen or a device with little
 * memory (FlowView's 'auto' rule), else 'standard'. Without a browser,
 * 'standard'.
 */
export function pickQuality(search?: string): QualityName {
  const g = globalThis as { location?: { search?: string }; matchMedia?: (q: string) => { matches: boolean }; innerWidth?: number; navigator?: { deviceMemory?: number } };
  const q = new URLSearchParams(search ?? g.location?.search ?? '').get('quality');
  if (q && (QUALITY_NAMES as readonly string[]).includes(q)) return q as QualityName;
  const coarse = !!g.matchMedia?.('(pointer: coarse)').matches && (g.innerWidth ?? 1024) < 900;
  const lowMemory = (g.navigator?.deviceMemory ?? 8) < 4;
  return coarse || lowMemory ? 'phone' : 'standard';
}

/** The canvas pixel ratio a preset gives on a screen with `devicePixelRatio`. */
export function qualityPixelRatio(name: QualityName, devicePixelRatio = 1): number {
  const p = presetOf(name);
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.min(p.maxRatio, Math.max(p.minRatio, dpr * p.scale));
}

function presetOf(name: QualityName): QualityPreset {
  const p = (QUALITY_PRESETS as Record<string, QualityPreset>)[name];
  if (!p) throw new RangeError(`quality: preset must be one of ${QUALITY_NAMES.join(', ')}, got ${String(name)}`);
  return p;
}

/**
 * Apply a preset to a live renderer and scene: the pixel ratio and the sun's
 * shadows (the scene's DirectionalLight named "sun", as the lighting presets
 * make it, else the first shadow-casting DirectionalLight). Call the view's
 * `resize()` afterwards (`applyQuality(view.renderer, view.scene, 'final'); view.resize()`).
 * Returns the pixel ratio and shadow map size used.
 */
export function applyQuality(renderer: WebGLRenderer, scene: Object3D, name: QualityName, devicePixelRatio?: number): { pixelRatio: number; shadowMapSize: number } {
  const p = presetOf(name);
  const dpr = devicePixelRatio ?? (globalThis as { devicePixelRatio?: number }).devicePixelRatio ?? 1;
  const pixelRatio = qualityPixelRatio(name, dpr);
  renderer.setPixelRatio(pixelRatio);
  const maxTex = (renderer as Partial<WebGLRenderer>).capabilities?.maxTextureSize ?? 8192;
  const size = Math.min(p.shadowMapSize, maxTex || 8192);
  let sun = scene.getObjectByName('sun') as DirectionalLight | undefined;
  if (!sun?.isDirectionalLight) {
    sun = undefined;
    scene.traverse((o) => {
      if (!sun && (o as DirectionalLight).isDirectionalLight && (o as DirectionalLight).castShadow) sun = o as DirectionalLight;
    });
  }
  if (sun) {
    sun.castShadow = p.shadows && !!(renderer as Partial<WebGLRenderer>).shadowMap?.enabled;
    if (sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      // The map is made at its size on first use: free it so the next frame makes a new one.
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    }
    sun.shadow.radius = p.shadowRadius;
  }
  return { pixelRatio, shadowMapSize: size };
}
