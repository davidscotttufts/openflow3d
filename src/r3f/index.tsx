import { type ThreeEvent, useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { Group, type Material } from 'three';
import type { Load } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import { Timeline } from '../core/timeline.js';
import { type EquipmentRenderer, type EquipmentVisual, defaultRenderers, materialCache } from '../three/equipment.js';
import { LoadLayer } from '../three/loads.js';
import type { ModelLibrary } from '../three/models.js';
import { floorCheck } from '../three/obstacles.js';
import { type Theme, defaultTheme } from '../three/theme.js';

export interface FlowSceneProps {
  /** The simulation or timeline to show. */
  source: Simulation | Timeline<unknown>;
  /** Simulated seconds per real second. Default 1. */
  speed?: number;
  /** Advance the simulation each frame. Default true. */
  playing?: boolean;
  /** Cap on simulation steps per frame. Default 5000. */
  maxStepsPerFrame?: number;
  theme?: Partial<Theme>;
  renderers?: EquipmentRenderer[];
  /** Models that replace built-in shapes (see `loadModels`). */
  models?: ModelLibrary | null;
  /** Height in metres that conveyor hangers (`supports: "hangers"`) reach up to. Default 6 (as FlowView). */
  ceiling?: number;
  colorOf?: (load: Load) => number | undefined;
  /** The highlighted load id. */
  selectedId?: number | null;
  /** Called with the clicked load id (or null for a click on empty space in a load miss). */
  onSelectLoad?: (id: number | null) => void;
}

/**
 * The simulation as a react-three-fiber scene graph: drop it inside your own
 * <Canvas> next to your cameras, controls and lights. It brings no lights or
 * camera of its own.
 */
export function FlowScene(props: FlowSceneProps) {
  const { source } = props;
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
    return { materials, group, visuals, layer };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, theme, props.models, props.ceiling]);

  useEffect(
    () => () => {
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
    },
    [built],
  );

  const wanted = useRef<number | null>(null);
  useFrame((state, delta) => {
    const s = sim();
    if (props.playing ?? true) {
      if (wanted.current === null || wanted.current < s.time - s.dt) wanted.current = s.time;
      wanted.current += Math.min(0.1, delta) * (props.speed ?? 1);
      s.advanceTo(wanted.current, props.maxStepsPerFrame ?? 5000);
      if (s.time + s.dt < wanted.current) wanted.current = s.time;
    } else wanted.current = s.time;
    for (const [id, v] of built.visuals) {
      if (!v.update) continue;
      try {
        v.update(s.node(id), s);
      } catch {
        /* node not in this run */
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
    <group>
      <primitive object={built.group} />
      <primitive object={built.layer.object} onClick={onClick} />
    </group>
  );
}
