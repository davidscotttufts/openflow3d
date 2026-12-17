import { CanvasTexture, DoubleSide, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from 'three';
import { TruckDock } from '../core/equipment/dock.js';
import { StorageAisle } from '../core/equipment/storage.js';
import { assertKnownKeys } from '../core/keys.js';
import { pose, toWorld } from '../core/math.js';
import type { FlowView } from '../three/view.js';
import type { BuiltOperations } from './build.js';

/** A part of the hall with a name. */
export interface Zone {
  text: string;
  /** Its middle: x, height and z in metres. Above the racks, if it is full of them. */
  at: readonly [x: number, y: number, z: number];
  /** Along and across it, in metres: the name is written along it, as large as fits. */
  size: readonly [length: number, width: number];
  /** Its direction in radians. Default 0, along x. */
  yaw?: number;
}

/** The zones a site has by itself: its pick areas and storage aisles, and in front of its doors. Give `names` for other words than the ids; an empty one leaves it out. */
export function zonesOf(site: BuiltOperations, names: Readonly<Record<string, string>> = {}): Zone[] {
  const p = pose();
  const out: Zone[] = [];
  for (const a of site.pickAreas) {
    toWorld(a.frame, a.back / 2, 0, ((a.aisles - 1) * a.aislePitch) / 2, p);
    out.push({ text: a.id, at: [p.x, a.frame.origin.y + a.height + 0.1, p.z], size: [a.bays * a.bayPitch, a.aisles * a.aislePitch], yaw: a.frame.yaw });
  }
  for (const n of site.nodes.values()) {
    if (n instanceof StorageAisle) {
      toWorld(n.frame, n.frontLength + n.rackLength / 2, 0, 0, p);
      out.push({ text: n.id, at: [p.x, n.frame.origin.y + n.levelY(n.levels - 1) + n.levelHeight + 0.1, p.z], size: [n.rackLength, 4], yaw: n.frame.yaw });
    } else if (n instanceof TruckDock) {
      // On the floor of the hall, in front of the door; read along the wall.
      toWorld(n.frame, 1.6, 0, 0, p);
      out.push({ text: n.id, at: [p.x, n.frame.origin.y + 0.05, p.z], size: [5, 2.4], yaw: n.frame.yaw + Math.PI / 2 });
    }
  }
  return out.flatMap((z) => {
    const text = Object.hasOwn(names, z.text) ? names[z.text]! : z.text;
    return text ? [{ ...z, text }] : [];
  });
}

export interface ZoneNamesOptions {
  /** Metres from the camera: names are gone nearer than the first and full from the second on. Default [14, 30]. */
  fade?: readonly [near: number, far: number];
  /** 0xRRGGBB. Default the theme's label text. */
  color?: string;
}

const PIXELS = 96;

/**
 * Names lying over the parts of a hall, to find your way from far off. They
 * fade as the camera comes near, and turn to be read from where it is.
 * Returns what takes them away.
 */
export function zoneNames(view: FlowView, zones: readonly Zone[], opts: ZoneNamesOptions = {}): () => void {
  assertKnownKeys(opts, ['fade', 'color'], 'zoneNames');
  const [near, far] = opts.fade ?? [14, 30];
  if (!(near >= 0 && far > near)) throw new RangeError(`zoneNames: fade must be two distances, the second one larger, got ${JSON.stringify(opts.fade)}`);
  const names = zones.map((z, i) => {
    const numbers = [...(z?.at ?? []), ...(z?.size ?? [])];
    if (typeof z?.text !== 'string' || numbers.length !== 5 || !numbers.every(Number.isFinite) || !(z.size[0] > 0 && z.size[1] > 0)) throw new TypeError(`zoneNames: zones[${i}] needs text, at: [x, y, z] and size: [length, width]`);
    const canvas = document.createElement('canvas');
    const font = `700 ${PIXELS}px system-ui, sans-serif`;
    let draw = canvas.getContext('2d');
    if (draw) draw.font = font;
    const wide = Math.ceil(draw?.measureText(z.text).width ?? z.text.length * PIXELS * 0.6) + 16;
    canvas.width = wide;
    canvas.height = Math.round(PIXELS * 1.3);
    // Sizing it clears what was set.
    draw = canvas.getContext('2d');
    if (draw) {
      draw.font = font;
      draw.textBaseline = 'middle';
      draw.lineJoin = 'round';
      draw.lineWidth = 10;
      draw.strokeStyle = 'rgba(255,255,255,0.85)';
      draw.fillStyle = opts.color ?? '#11161c';
      draw.strokeText(z.text, 8, canvas.height / 2);
      draw.fillText(z.text, 8, canvas.height / 2);
    }
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    map.anisotropy = 8;
    // As large as fits, and not larger than can be read at a glance.
    const height = Math.min(z.size[1] * 0.8, (z.size[0] * 0.9 * canvas.height) / canvas.width, 5);
    const mesh = new Mesh(new PlaneGeometry((height * canvas.width) / canvas.height, height).rotateX(-Math.PI / 2), new MeshBasicMaterial({ map, transparent: true, depthWrite: false, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -40 }));
    mesh.name = `zone:${z.text}`;
    mesh.position.set(...z.at);
    mesh.renderOrder = 6;
    mesh.raycast = () => {};
    view.scene.add(mesh);
    return { mesh, map, yaw: z.yaw ?? 0 };
  });
  const place = () => {
    const eye = view.view === 'plan' ? view.plan : view.perspective;
    for (const { mesh, yaw } of names) {
      const away = view.view === 'plan' ? Infinity : eye.position.distanceTo(mesh.position);
      const k = Math.min(1, Math.max(0, (away - near) / (far - near)));
      mesh.material.opacity = k * 0.9;
      mesh.visible = k > 0;
      // The near side is down: in a plan +z is.
      const dx = view.view === 'plan' ? 0 : eye.position.x - mesh.position.x;
      const dz = view.view === 'plan' ? 1 : eye.position.z - mesh.position.z;
      const down = -Math.sin(yaw) * dx + Math.cos(yaw) * dz;
      mesh.rotation.y = -yaw + (down < 0 ? Math.PI : 0);
    }
  };
  const draw = () => {
    if (!view.playing) view.seek(view.sim.time);
  };
  const offs = [view.on('frame', place)];
  // Turning a paused view gives no frame.
  view.controls.addEventListener('change', place);
  offs.push(() => view.controls.removeEventListener('change', place));
  place();
  draw();
  return () => {
    for (const off of offs) off();
    for (const { mesh, map } of names) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.material.dispose();
      map.dispose();
    }
    try {
      draw();
    } catch {
      // The view went first.
    }
  };
}
