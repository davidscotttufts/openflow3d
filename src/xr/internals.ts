import type { OrthographicCamera, PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import type { FlowNode, Load } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import type { Rider } from '../three/equipment.js';
import type { FlowView, PickedAsset } from '../three/view.js';

/**
 * The few private parts of FlowView that openflow3d/xr reads, in one place,
 * so FlowView itself (and the main page script) gains nothing for XR. A test
 * (test/xr.test.ts) checks each is there on a real view, so a rename in
 * view.ts fails the tests rather than XR on a headset.
 */
export interface ViewInternals {
  renderStep: ((renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera | OrthographicCamera) => void) | null;
  readonly describe: (load: Load, sim: Simulation) => string;
  readonly describeNode: (node: FlowNode, sim: Simulation) => string | null;
  readonly riderIndex: Map<string, { rider: Rider; node: string }>;
  readonly maxStepsPerFrame: number;
  readonly disposed: boolean;
  setPicked(p: PickedAsset | null): void;
}

/** The names `internals` needs, for the test. */
export const INTERNAL_KEYS = ['renderStep', 'describe', 'describeNode', 'riderIndex', 'maxStepsPerFrame', 'disposed', 'setPicked'] as const;

/** FlowView's private parts used by XR; throws, naming what is missing, if this FlowView doesn't have them. */
export function internals(view: FlowView): ViewInternals {
  const v = view as unknown as Record<string, unknown>;
  const missing = INTERNAL_KEYS.filter((k) => !(k in v));
  if (missing.length) throw new TypeError(`enterXR: the view is not a FlowView from this version of openflow3d (it has no ${missing.join(', ')})`);
  return view as unknown as ViewInternals;
}
