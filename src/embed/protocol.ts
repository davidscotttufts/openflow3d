/**
 * Messages between a host page and an embedded scene (an iframe made by
 * `openflow3d build`, often sandboxed with `allow-scripts` only). All messages
 * are plain objects with `of3d: 1` and a `type`, sent with postMessage.
 */
import type { HeatKind } from '../core/monitor.js';
import type { KpiUnit } from '../core/export.js';

/** Host → scene. */
export type HostMessage =
  | { of3d: 1; type: 'play' }
  | { of3d: 1; type: 'pause' }
  | { of3d: 1; type: 'seek'; time: number }
  | { of3d: 1; type: 'speed'; speed: number }
  | { of3d: 1; type: 'view'; view: 'orbit' | 'plan' | 'ride' | 'walk' }
  | { of3d: 1; type: 'heat'; heat: HeatKind | null }
  | { of3d: 1; type: 'select'; id: number | null }
  /** Show or hide the scene's own controls (when the host draws its own). */
  | { of3d: 1; type: 'controls'; show: boolean }
  /** Draw exactly time `time`; the scene answers with `rendered` and the same `id`. */
  | { of3d: 1; type: 'render'; time: number; id: number }
  /** Ask for frame updates at most every `ms` (0 stops them). Default 250. */
  | { of3d: 1; type: 'subscribe'; ms: number }
  /**
   * Sent by the host when it connects (and when the frame loads): a scene that is
   * already ready answers with `ready` again, so a host that connects after the
   * scene's first `ready` was posted still learns of it.
   */
  | { of3d: 1; type: 'hello' };

export interface KpiValue {
  name: string;
  value: number;
  /** The KPI's unit, when it has one ('percent' values are fractions 0–1). */
  unit?: KpiUnit;
}

/** Scene → host. */
export type SceneMessage =
  /**
   * The scene has started. `session` is a random id per page load, so a host can
   * tell a reloaded (or different) scene from a repeat answer to `hello`.
   */
  | { of3d: 1; type: 'ready'; title: string; duration: number; kpis: string[]; session?: string }
  | { of3d: 1; type: 'frame'; time: number; playing: boolean; speed: number; kpis: KpiValue[]; selected: number | null }
  | { of3d: 1; type: 'rendered'; id: number; time: number }
  /** A command failed. `id` is the request's id when it was a `render`. */
  | { of3d: 1; type: 'error'; message: string; id?: number };

export const isOf3dMessage = (d: unknown): d is { of3d: 1; type: string } =>
  !!d && typeof d === 'object' && (d as { of3d?: unknown }).of3d === 1 && typeof (d as { type?: unknown }).type === 'string';
