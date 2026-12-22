import type { HeatKind } from '../core/monitor.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import type { LightingPreset } from '../three/lighting.js';
import type { ModelSpec } from '../three/models.js';
import type { Proof } from '../ai/proof.js';
import type { EquipmentRecord } from '../scenario/equipment.js';
import type { OperationsSpec } from '../operations/spec.js';
import type { CinemaScript } from '../cinema/script.js';
import type { CamerasFile } from '../cameras/spec.js';

/** What the offline scene builder embeds in a page (as JSON in a script tag). */
export interface SceneData {
  title: string;
  scenario: ScenarioSpec;
  /** Model slots; `src` is the name of an entry in `files`. */
  models?: Record<string, Omit<ModelSpec, 'src' | 'lod'> & { src: string; lod?: { distance: number; src: string | null }[] }>;
  /** Embedded files, base64. */
  files?: Record<string, string>;
  /** Decode meshopt-compressed models (needs WebAssembly). */
  meshopt?: boolean;
  view?: {
    lighting?: LightingPreset;
    heat?: HeatKind | null;
    speed?: number;
    autoplay?: boolean;
    /** The camera view at start: 'ride' rides the first load once there is one. */
    view?: 'orbit' | 'plan' | 'ride' | 'walk';
    dark?: boolean;
    /** Label the busiest parts in 3D (see FlowView `bottlenecks`). */
    bottlenecks?: boolean;
  };
  /** The proof of the scenario's figures (`openflow3d prove`), shown as the page's evidence. */
  proof?: Proof;
  /** The equipment records the scenario's `equipment` notes name (`openflow3d build`), shown when a node is clicked. */
  equipment?: EquipmentRecord[];
  /** A cinema script (camera, sky, trucks, cutaway), shown by scene-cinema.js. */
  cinema?: CinemaScript;
  /** How the site is run (an operations file), shown by scene-operations.js. */
  operations?: OperationsSpec;
  /** The site's cameras (sensitive ones left out unless the page was built with them), shown by scene-cameras.js. */
  cameras?: CamerasFile;
  /** Page language (the html lang attribute), e.g. "de". */
  lang?: string;
  /** Translated interface text: any plain-text entry of `Strings` (see openflow3d/three). */
  strings?: Record<string, string>;
}
