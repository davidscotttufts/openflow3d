import { InstancedMesh, type Material, type Matrix4, type Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { assertKnownKeys } from '../core/keys.js';
import type { Vec3 } from '../core/math.js';
import { unitBox } from '../three/geometry.js';
import { orientedBox } from '../three/handling.js';
import type { FlowView, ViewMarker } from '../three/view.js';
import type { BuiltOperations } from './build.js';
import { DOOR_COLORS, LATE_COLOR } from './door-look.js';
import { type Details, type Inspected, inspect } from './inspect.js';
import { plannedPath, positionOf } from './whereabouts.js';

type Site = BuiltOperations | (() => BuiltOperations);
const now = (site: Site) => (typeof site === 'function' ? site() : site);

/** A paused view draws nothing by itself. Does nothing once the view is gone. */
function redraw(view: FlowView): void {
  try {
    if (!view.playing) view.seek(view.sim.time);
  } catch {
    // The view went first.
  }
}

const HEAD = 'uniform vec3 ofTarget;\nuniform float ofRadius;\n';
/**
 * Thins out what stands between the camera and the target, in a tube round the
 * line of sight. By dropping pixels in a pattern, so that nothing has to be
 * sorted, whatever is drawn together with it.
 */
const BODY = `
if (ofRadius > 0.0 && !isOrthographic) {
  vec3 ofT = (viewMatrix * vec4(ofTarget, 1.0)).xyz;
  float ofL = length(ofT);
  vec3 ofDir = ofT / ofL;
  vec3 ofP = -vViewPosition;
  float ofS = dot(ofP, ofDir);
  if (ofS < ofL - 1.0) {
    float ofKeep = mix(0.12, 1.0, smoothstep(0.6 * ofRadius, ofRadius, length(ofP - ofS * ofDir)));
    float ofN = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    if (ofKeep <= ofN) discard;
  }
}
`;

/**
 * Keep something in sight: racks and other equipment between it and the camera
 * go faint around it. `at` gives where it is, or nothing while there is nothing
 * to see. Shadows stay. Not in the plan view, and not with the WebGPU renderer.
 */
export function seeThrough(view: FlowView, at: () => Vec3 | undefined, opts: { /** Metres round the line of sight. Default 2.5. */ radius?: number } = {}): () => void {
  assertKnownKeys(opts, ['radius'], 'seeThrough');
  const radius = opts.radius ?? 2.5;
  if (!(typeof radius === 'number' && radius > 0 && radius <= 50)) throw new RangeError(`seeThrough: radius must be from 0 to 50 metres, got ${String(radius)}`);
  const uniforms = { ofTarget: { value: new Vector3() }, ofRadius: { value: 0 } };
  const changed = new Map<Material, { compile: Material['onBeforeCompile']; key: Material['customProgramCacheKey'] }>();
  const patch = (m: Material) => {
    // Only these know how far a pixel is from the camera.
    const lit = m as Material & { isMeshStandardMaterial?: boolean; isMeshPhongMaterial?: boolean; isMeshLambertMaterial?: boolean };
    if (changed.has(m) || !(lit.isMeshStandardMaterial || lit.isMeshPhongMaterial || lit.isMeshLambertMaterial)) return;
    const was = { compile: m.onBeforeCompile, key: m.customProgramCacheKey };
    changed.set(m, was);
    m.onBeforeCompile = function (shader, renderer) {
      was.compile.call(m, shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      shader.fragmentShader = HEAD + shader.fragmentShader.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>${BODY}`);
    };
    m.customProgramCacheKey = () => `${was.key.call(m)}|see-through`;
    m.needsUpdate = true;
  };
  const look = () =>
    view.equipment.traverse((o) => {
      const { material } = o as Mesh;
      if (material) (Array.isArray(material) ? material : [material]).forEach(patch);
    });
  let looked = -Infinity;
  const off = view.on('frame', () => {
    const p = at();
    uniforms.ofRadius.value = p ? radius : 0;
    if (!p) return;
    uniforms.ofTarget.value.set(p.x, p.y + 1, p.z);
    // Equipment can be built again, for other models.
    const t = performance.now();
    if (t - looked > 1000) {
      looked = t;
      look();
    }
  });
  redraw(view);
  return () => {
    off();
    for (const [m, was] of changed) {
      m.onBeforeCompile = was.compile;
      m.customProgramCacheKey = was.key;
      m.needsUpdate = true;
    }
    redraw(view);
  };
}

const PATH_COLOR = 0x2f6fd6;

/** A line on the floor for the way each of these people and vehicles still has to go. Returns what takes the lines away. */
export function showPaths(view: FlowView, site: Site, workers: () => readonly string[]): () => void {
  const geometry = unitBox();
  const material = new MeshBasicMaterial({ color: PATH_COLOR, transparent: true, opacity: 0.8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -40 });
  let mesh: InstancedMesh | null = null;
  const clear = () => {
    mesh?.removeFromParent();
    mesh?.dispose();
    mesh = null;
  };
  const off = view.on('frame', () => {
    const s = now(site);
    const parts: Matrix4[] = [];
    for (const w of workers()) {
      const path = plannedPath(s, w);
      path.slice(1).forEach((b, i) => {
        const a = path[i]!;
        const long = Math.hypot(b.x - a.x, b.z - a.z);
        parts.push(orientedBox((a.x + b.x) / 2, Math.max(a.y, b.y) + 0.03, (a.z + b.z) / 2, Math.atan2(b.z - a.z, b.x - a.x), long + 0.14, 0.01, 0.14));
      });
      const end = path.at(-1);
      if (end) parts.push(orientedBox(end.x, end.y + 0.03, end.z, Math.PI / 4, 0.5, 0.015, 0.5));
    }
    if (parts.length && (!mesh || mesh.instanceMatrix.count < parts.length)) {
      clear();
      mesh = new InstancedMesh(geometry, material, parts.length * 2);
      mesh.name = 'planned-paths';
      mesh.frustumCulled = false;
      mesh.raycast = () => {};
      view.scene.add(mesh);
    }
    if (!mesh) return;
    mesh.count = parts.length;
    parts.forEach((m, i) => mesh!.setMatrixAt(i, m));
    mesh.instanceMatrix.needsUpdate = true;
  });
  redraw(view);
  return () => {
    off();
    clear();
    geometry.dispose();
    material.dispose();
    redraw(view);
  };
}

/** A label's text, in other words or another language. It gets what `inspect` gives. */
export type LabelText = (details: Details) => string;

const DOING: Record<string, string> = { idle: 'free', walking: 'walking', working: 'working', break: 'on a break', off: 'off shift', away: 'away', charging: 'charging', down: 'out of order', toPickup: 'on the way to collect', loading: 'collecting', toDropoff: 'taking a load', unloading: 'setting down', parking: 'moving out of the way' };

/** What a label says: the name, what it does now and, if the site records activities, the task. */
export const labelText: LabelText = (d) => {
  if (d.kind === 'truck') {
    return `${d.id}: ${d.status}${d.unloaded ? `, ${d.unloaded} unloaded` : ''}${d.loaded ? `, ${d.loaded} loaded` : ''}${d.late ? ' (late)' : ''}`;
  }
  if (d.kind === 'order') return d.id;
  const t = d.task;
  const task = !t ? '' : t.kind === 'move' ? `${t.place ?? ''}${t.to === undefined ? '' : ` → ${t.to}`}` : (t.place ?? '');
  const orders = t?.orders.length ? ` for ${t.orders.length > 1 ? `${t.orders.length} orders` : t.orders[0]}` : '';
  return `${d.id}: ${DOING[d.status] ?? d.status}${task ? `, ${task}` : ''}${orders}`;
};

/**
 * Labels that stay on trucks at their doors, people and vehicles and go with
 * them, for `view.setMarkers(taskLabels(site, list))`. A view has one set of
 * markers: to have those of the doors too, give it a function that joins them.
 */
export function taskLabels(site: Site, what: readonly Inspected[] | (() => readonly Inspected[]), opts: { text?: LabelText } = {}): () => ViewMarker[] {
  assertKnownKeys(opts, ['text'], 'taskLabels');
  const text = opts.text ?? labelText;
  return () => {
    const s = now(site);
    return (typeof what === 'function' ? what() : what).flatMap((w): ViewMarker[] => {
      const p = positionOf(s, w);
      const d = p && inspect(s, w, { tasks: 0 });
      if (!p || !d) return [];
      const up = d.kind === 'truck' ? 4.6 : d.kind === 'worker' && d.worker === 'vehicle' ? 2.6 : 2.1;
      return [{ at: { x: p.x, y: p.y + up, z: p.z }, text: text(d), color: d.kind === 'truck' && d.late ? LATE_COLOR : d.kind === 'truck' ? DOOR_COLORS.loading : PATH_COLOR }];
    });
  };
}

export interface FollowOptions {
  /** Metres round it in which what is in the way goes faint; false to leave all as it is. Default 2.5. */
  seeThrough?: number | false;
  /** Draw the way it still has to go. Default true. */
  path?: boolean;
}

/**
 * Keep the camera on a person, a vehicle or a truck at its door as it goes
 * about, from where you look at it now: turning and zooming work as before.
 * Returns what ends it.
 */
export function follow(view: FlowView, site: Site, what: Inspected, opts: FollowOptions = {}): () => void {
  assertKnownKeys(opts, ['seeThrough', 'path'], 'follow');
  const at = () => positionOf(now(site), what);
  let near = false;
  const off = view.on('frame', () => {
    const p = at();
    if (!p) return;
    const { target } = view.controls;
    const by = new Vector3(p.x, p.y + 1, p.z).sub(target);
    target.add(by);
    if (view.view === 'orbit') {
      view.perspective.position.add(by);
      if (!near) {
        // From nearby, the first time.
        const from = view.perspective.position.clone().sub(target);
        if (from.length() > 16) view.perspective.position.copy(target).add(from.setLength(16));
      }
    } else if (view.view === 'plan') {
      view.plan.position.x += by.x;
      view.plan.position.z += by.z;
    }
    near = true;
  });
  const ends = [off];
  if (opts.seeThrough !== false) ends.push(seeThrough(view, at, opts.seeThrough === undefined ? {} : { radius: opts.seeThrough }));
  if (opts.path !== false && 'worker' in what) ends.push(showPaths(view, site, () => [what.worker]));
  redraw(view);
  return () => ends.forEach((end) => end());
}
