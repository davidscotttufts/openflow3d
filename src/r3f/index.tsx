import type { JSX } from 'react';
import { type ThreeEvent, useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { Group, type Material } from 'three';
import type { Load } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import { Timeline } from '../core/timeline.js';
import { type EquipmentRenderer, type EquipmentVisual, checkViewParts, defaultRenderers, materialCache, shown } from '../three/equipment.js';
import { LoadLayer } from '../three/loads.js';
import type { ModelLibrary } from '../three/models.js';
import { floorCheck } from '../three/obstacles.js';
import { type Theme, defaultTheme } from '../three/theme.js';

export interface FlowSceneProps {
  /** The simulation or timeline to show. */
  source: Simulation | Timeline<unknown>;
  /** Simulated seconds per real second: a finite number >= 0 (else RangeError). Default 1. */
  speed?: number;
  /** Advance the simulation each frame. Default true. */
  playing?: boolean;
  /** Cap on simulation steps per frame: a whole number >= 1 (else RangeError). Default 5000. */
  maxStepsPerFrame?: number;
  theme?: Partial<Theme>;
  renderers?: EquipmentRenderer[];
  /** Models that replace built-in shapes (see `loadModels`). */
  models?: ModelLibrary | null;
  /** Height in metres that conveyor hangers (`supports: "hangers"`) reach up to: a number > 0 (else RangeError). Default 6 (as FlowView). */
  ceiling?: number;
  colorOf?: (load: Load) => number | undefined;
  /** The highlighted load id. */
  selectedId?: number | null;
  /** Called with the clicked load id (or null for a click on empty space in a load miss). */
  onSelectLoad?: (id: number | null) => void;
  /**
   * Called when a part's visual fails to update (a bug in a custom renderer, say),
   * with the node id. Without it, each failing node is reported once with console.error.
   * The frame goes on either way.
   */
  onError?: (error: unknown, nodeId: string) => void;
}

function findNode(sim: Simulation, id: string) {
  try {
    return sim.node(id);
  } catch {
    return undefined;
  }
}

/**
 * The simulation as a react-three-fiber scene graph: drop it inside your own
 * <Canvas> next to your cameras, controls and lights. It brings no lights or
 * camera of its own.
 */
export function FlowScene(props: FlowSceneProps): JSX.Element {
  const { source } = props;
  const src = source as Partial<Simulation> | null | undefined;
  if (!(source instanceof Timeline) && !(src && typeof src === 'object' && typeof src.advanceTo === 'function' && typeof src.node === 'function'))
    throw new TypeError(`FlowScene: source must be a Simulation or a Timeline, got ${shown(source)}`);
  if (props.playing !== undefined && typeof props.playing !== 'boolean') throw new TypeError(`FlowScene: playing must be true or false, got ${shown(props.playing)}`);
  if (props.theme != null && (typeof props.theme !== 'object' || Array.isArray(props.theme))) throw new TypeError(`FlowScene: theme must be an object of theme values, got ${shown(props.theme)}`);
  if (props.speed !== undefined && !(typeof props.speed === 'number' && Number.isFinite(props.speed) && props.speed >= 0))
    throw new RangeError(`FlowScene: speed must be a finite number >= 0, got ${String(props.speed)}`);
  const sel = props.selectedId;
  if (sel !== undefined && sel !== null && !(Number.isInteger(sel) && sel >= 0))
    throw new RangeError(`FlowScene: selectedId must be a load id (a whole number >= 0) or null, got ${String(sel)}`);
  if (props.colorOf !== undefined && typeof props.colorOf !== 'function')
    throw new TypeError(`FlowScene: colorOf must be a function (load) => colour number, got ${props.colorOf === null ? 'null' : typeof props.colorOf}`);
  for (const k of ['onSelectLoad', 'onError'] as const)
    if (props[k] != null && typeof props[k] !== 'function') throw new TypeError(`FlowScene: ${k} must be a function, got ${shown(props[k])}`);
  if (props.models != null && typeof (props.models as Partial<ModelLibrary>).owns !== 'function')
    throw new TypeError(`FlowScene: models must be a ModelLibrary (from loadModels) or null, got ${shown(props.models)}`);
  checkViewParts('FlowScene', props.ceiling, props.renderers);
  const msf = props.maxStepsPerFrame;
  if (msf !== undefined && !(Number.isInteger(msf) && msf >= 1)) throw new RangeError(`FlowScene: maxStepsPerFrame must be a whole number >= 1, got ${String(msf)}`);
  // Keyed by value, not identity: an inline `theme={{ ... }}` must not rebuild the scene every render.
  const themeKey = JSON.stringify(props.theme ?? {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const theme = useMemo<Theme>(() => ({ ...defaultTheme, ...props.theme }), [themeKey]);
  const sim = () => (source instanceof Timeline ? source.sim : source);

  const built = useMemo(() => {
    const materials = materialCache();
    const group = new Group();
    group.name = 'openflow3d-equipment';
    const visuals = new Map<string, EquipmentVisual>();
    const renderers = [...(props.renderers ?? []), ...defaultRenderers];
    // Same build context as FlowView: supports stop at obstacles, hangers reach the ceiling.
    const ctx = { theme, material: materials, models: props.models ?? null, blocked: floorCheck(sim()), ceiling: props.ceiling };
    for (const node of sim().nodes) {
      for (const r of renderers) {
        const v = r(node, ctx);
        if (v) {
          visuals.set(node.id, v);
          group.add(v.object);
          break;
        }
      }
    }
    const layer = new LoadLayer(theme, 1024, props.models ?? null);
    /** Nodes whose update failure was already reported to the console. */
    const reported = new Set<string>();
    return { materials, group, visuals, layer, reported };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, theme, props.models, props.ceiling]);

  const root = useRef<Group>(null);
  useEffect(() => {
    // StrictMode runs the clean-up and this again with the same objects: put the loads back, which the clean-up took out.
    if (!built.layer.object.parent) root.current?.add(built.layer.object);
    return () => {
      const lib = props.models;
      built.group.traverse((o) => {
        const m = o as { geometry?: { dispose(): void }; material?: Material | Material[] };
        if (m.geometry && !lib?.owns(m.geometry)) m.geometry.dispose();
        // Materials a renderer made itself (not from the shared cache or a model) are ours to free.
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
        for (const x of mats) if (!lib?.owns(x) && !built.materials.owns(x)) x.dispose();
      });
      built.materials.dispose();
      built.layer.dispose();
    };
  }, [built]);

  const wanted = useRef<number | null>(null);
  /** The run and time this component last left it at: anything else means someone seeked. */
  const seen = useRef<{ sim: Simulation; time: number } | null>(null);
  useFrame((state, delta) => {
    const s = sim();
    // A seek (forward, or backward, when a Timeline swaps in another run) starts playback from there.
    const moved = !seen.current || seen.current.sim !== s || seen.current.time !== s.time;
    if (props.playing ?? true) {
      if (wanted.current === null || moved) wanted.current = s.time;
      wanted.current += Math.min(0.1, delta) * (props.speed ?? 1);
      s.advanceTo(wanted.current, props.maxStepsPerFrame ?? 5000);
      if (s.time + s.dt < wanted.current) wanted.current = s.time;
    } else wanted.current = s.time;
    seen.current = { sim: s, time: s.time };
    for (const [id, v] of built.visuals) {
      if (!v.update) continue;
      // A Timeline rebuilds its simulation: a node may not be in this run (until the scene is rebuilt).
      const node = findNode(s, id);
      if (!node) continue;
      try {
        v.update(node, s);
      } catch (err) {
        if (props.onError) props.onError(err, id);
        else if (!built.reported.has(id)) {
          built.reported.add(id);
          console.error(`openflow3d FlowScene: the visual of "${id}" failed to update (reported once per node; pass onError to handle it)`, err);
        }
      }
    }
    built.layer.colorOf = props.colorOf;
    built.layer.selectedId = props.selectedId ?? null;
    built.layer.sync(s, state.camera)?.dispose();
  });

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    props.onSelectLoad?.(built.layer.idOf(e.object, e.instanceId));
  };

  return (
    <group ref={root}>
      <primitive object={built.group} />
      <primitive object={built.layer.object} onClick={onClick} />
    </group>
  );
}
