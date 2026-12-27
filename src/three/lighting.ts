import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  HemisphereLight,
  type Light,
  NeutralToneMapping,
  type Object3D,
  PMREMGenerator,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/**
 * Lighting presets. All are built in code (no HDR files to fetch), so they work offline.
 * - daylight: sky and ground light plus a sun with soft shadows (the default)
 * - studio: an indoor environment map for clear reflections on PBR models, plus a key light
 * - warehouse: cooler, flatter overhead light like a high-bay hall
 * - flat: no shadows or environment; the fastest, for very large sites
 */
export type LightingPreset = 'daylight' | 'studio' | 'warehouse' | 'flat';

/** Every lighting preset. */
export const LIGHTING_PRESETS: readonly LightingPreset[] = ['daylight', 'studio', 'warehouse', 'flat'];

export interface Lighting {
  /** The main shadow-casting light, if any (positioned over the layout by the view). */
  sun: DirectionalLight | null;
  objects: Object3D[];
  environment: Texture | null;
  dispose(): void;
  /** Make the environment map again after the WebGL context was lost and restored (it lives on the GPU only); the lost context's map is let go of, not freed. */
  restore?(): void;
}

/**
 * The environment-map generator that goes with a renderer that isn't WebGL (three keeps one for each kind).
 * @internal `createFlowView` sets it for the WebGPU renderer it makes.
 */
export const pmremFor = new WeakMap<object, typeof PMREMGenerator>();

/** Add a lighting preset to a scene. */
export function applyLighting(scene: Scene, renderer: WebGLRenderer | null, preset: LightingPreset, shadows: boolean): Lighting {
  const objects: Object3D[] = [];
  let sun: DirectionalLight | null = null;
  let environment: Texture | null = null;
  let pmrem: PMREMGenerator | null = null;
  const add = (l: Light) => {
    objects.push(l);
    scene.add(l);
  };
  const makeSun = (color: number, intensity: number) => {
    sun = new DirectionalLight(color, intensity);
    sun.name = 'sun';
    sun.castShadow = shadows;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    add(sun);
    objects.push(sun.target);
    scene.add(sun.target);
  };
  const env = (intensity: number) => {
    // The generator in plain three is WebGL-only. A renderer with no generator of its own gets no environment map.
    const Generator = !renderer ? undefined : (renderer as { isWebGLRenderer?: boolean }).isWebGLRenderer ? PMREMGenerator : pmremFor.get(renderer);
    if (!renderer || !Generator) return;
    pmrem = new Generator(renderer);
    const room = new RoomEnvironment();
    environment = pmrem.fromScene(room, 0.04).texture;
    room.traverse((o) => {
      const m = o as { geometry?: { dispose(): void }; material?: { dispose(): void } };
      m.geometry?.dispose();
      m.material?.dispose();
    });
    scene.environment = environment;
    scene.environmentIntensity = intensity;
  };

  switch (preset) {
    case 'studio':
      env(0.9);
      add(new HemisphereLight(0xffffff, 0x9a9a9a, 0.5));
      makeSun(0xffffff, 1.6);
      if (renderer) renderer.toneMapping = NeutralToneMapping;
      break;
    case 'warehouse':
      env(0.45);
      add(new HemisphereLight(0xe8f0ff, 0x6c6f75, 1.4));
      makeSun(0xf2f6ff, 1.2);
      if (renderer) renderer.toneMapping = ACESFilmicToneMapping;
      break;
    case 'flat':
      add(new HemisphereLight(0xffffff, 0xa0a0a0, 2.6));
      if (renderer) renderer.toneMapping = NeutralToneMapping;
      break;
    default:
      add(new HemisphereLight(0xffffff, 0x8d8d8d, 1.6));
      makeSun(0xffffff, 2.2);
      if (renderer) renderer.toneMapping = ACESFilmicToneMapping;
  }
  const lighting: Lighting = {
    sun,
    objects,
    environment,
    restore() {
      if (!environment || scene.environment !== environment) return;
      // The old map and generator lived in the lost context: freeing them would touch GL objects of that context
      // (the browser warns "object does not belong to this context"), so only let go of them, then make them again.
      pmrem = null;
      environment = null;
      env(scene.environmentIntensity);
      lighting.environment = environment;
    },
    dispose() {
      for (const o of objects) o.removeFromParent();
      // The shadow map is a render target on the renderer: free it, or a shared renderer keeps it.
      sun?.shadow.dispose();
      if (environment && scene.environment === environment) scene.environment = null;
      (environment as Texture | null)?.dispose();
      (pmrem as PMREMGenerator | null)?.dispose();
    },
  };
  return lighting;
}

/**
 * Physically based material settings for common warehouse surfaces, for your
 * own renderers or models: `new MeshStandardMaterial({ ...PBR.galvanised })`.
 */
export const PBR = {
  paintedSteel: { color: new Color(0x4f6d8f), roughness: 0.45, metalness: 0.35 },
  galvanised: { color: new Color(0xa9b0b7), roughness: 0.35, metalness: 0.85 },
  aluminium: { color: new Color(0xc9ced4), roughness: 0.3, metalness: 0.9 },
  rubberBelt: { color: new Color(0x2b2f35), roughness: 0.9, metalness: 0 },
  plasticTote: { color: new Color(0x3d7cc9), roughness: 0.5, metalness: 0 },
  cardboard: { color: new Color(0xb98a5a), roughness: 0.95, metalness: 0 },
  wood: { color: new Color(0x9c7146), roughness: 0.85, metalness: 0 },
  concrete: { color: new Color(0xb9bcbf), roughness: 1, metalness: 0 },
  safetyYellow: { color: new Color(0xf2c230), roughness: 0.5, metalness: 0.1 },
} as const;
