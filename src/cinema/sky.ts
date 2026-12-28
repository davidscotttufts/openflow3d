// The sky over a three.js scene by time of day and weather: a gradient dome
// with a sun glow, the scene's existing sun and sky lights turned and tinted,
// fog, and rain streaks round the camera. `update(t)` sets all of it from
// `skyAt(spec, t)`, a pure function of t and the seed, so the same t gives the
// same sky. It uses the lights a lighting preset made (FlowView's): the
// DirectionalLight named "sun" and the first HemisphereLight.
import {
  AdditiveBlending,
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  type DirectionalLight,
  Float32BufferAttribute,
  Fog,
  Group,
  type HemisphereLight,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  PlaneGeometry,
  PointLight,
  type Scene,
  type ShaderMaterial,
  SphereGeometry,
  type WebGLRenderer,
} from 'three';
import { type EnvironmentSpec, type LampsSpec, type SkyState, lampPoints, skyAt } from './environment.js';
import { hash01 } from './math.js';
import { paintSky, skyMaterial } from './light.js';

export interface SkyOptions {
  /** Scene size, m: how far clear air reaches, and the dome's size. Default 200. */
  size?: number;
  /** Rain streaks drawn at full rain. Default 2500. */
  drops?: number;
  /** Draw the sky dome. Default true (false: only the background colour changes). */
  dome?: boolean;
  /** Draw the sky with clouds, the sun's disc and a finer gradient (one shader; what `look` uses). Default false. */
  clouds?: boolean;
  /** The plant's outline on the ground, for `lamps` without `at` (`attachCinema` passes the view's). */
  bounds?: { x0: number; x1: number; z0: number; z1: number } | null;
}

interface Saved {
  background: Scene['background'];
  fog: Scene['fog'];
  sun?: { color: number; intensity: number; position: [number, number, number] };
  hemi?: { color: number; ground: number; intensity: number };
}

/**
 * Sky, sun and weather for a scene. Add it once; call `update(t, camera)`
 * before each frame (`attachCinema` does). `dispose()` puts the scene's
 * background, fog and lights back as they were.
 */
export class CinemaSky {
  readonly group = new Group();
  private readonly dome: Mesh<SphereGeometry, MeshBasicMaterial | ShaderMaterial> | null;
  private readonly clouds: boolean;
  private readonly rain: LineSegments<BufferGeometry, LineBasicMaterial>;
  private readonly rainPos: Float32Array;
  private readonly drops: number;
  private readonly size: number;
  private saved: Saved | null = null;
  private lastKey = '';
  private exposed: { renderer: WebGLRenderer; was: number } | null = null;
  private readonly fog = new Fog(0xffffff, 1, 2);
  private readonly bounds: SkyOptions['bounds'];
  private lampSpec: EnvironmentSpec['lamps'];
  private lamps: { group: Group; parts: InstancedMesh[]; lights: PointLight[]; power: number } | null = null;

  constructor(
    private spec: EnvironmentSpec,
    private readonly scene: Scene,
    opts: SkyOptions = {},
  ) {
    this.size = opts.size ?? 200;
    if (!(this.size > 0)) throw new RangeError(`CinemaSky: size must be > 0 metres, got ${String(opts.size)}`);
    this.drops = Math.max(0, Math.floor(opts.drops ?? 2500));
    this.group.name = 'cinema-sky';
    this.clouds = opts.clouds ?? false;
    this.bounds = opts.bounds;
    this.checkLamps(spec);
    if (opts.dome ?? true) {
      const geo = new SphereGeometry(1, 48, 24);
      geo.setAttribute('color', new Float32BufferAttribute(new Float32Array(geo.attributes.position!.count * 3), 3));
      this.dome = new Mesh(geo, this.clouds ? skyMaterial() : new MeshBasicMaterial({ vertexColors: true, side: BackSide, fog: false, depthWrite: false, toneMapped: false }));
      this.dome.name = 'sky-dome';
      this.dome.renderOrder = -10;
      this.dome.frustumCulled = false;
      this.group.add(this.dome);
    } else this.dome = null;
    this.rainPos = new Float32Array(this.drops * 6);
    const rg = new BufferGeometry();
    // BufferAttribute, not Float32BufferAttribute: that one copies the array, and the drops placed in ours were never drawn.
    rg.setAttribute('position', new BufferAttribute(this.rainPos, 3));
    this.rain = new LineSegments(rg, new LineBasicMaterial({ color: 0xc4d0dc, transparent: true, opacity: 0.5, depthWrite: false }));
    this.rain.name = 'rain';
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    this.group.add(this.rain);
    scene.add(this.group);
  }

  /** Change the sky's spec (hour, weather...). */
  setSpec(spec: EnvironmentSpec): void {
    this.checkLamps(spec);
    this.spec = spec;
    this.lastKey = '';
  }

  /**
   * Set the sky for time t, the camera at `camera` (the dome and the rain go
   * with it). With `still`, rain streaks stand still (reduced motion).
   */
  update(t: number, camera: { x: number; y: number; z: number }, opts: { renderer?: WebGLRenderer | null; still?: boolean } = {}): SkyState {
    const s = skyAt(this.spec, t);
    const scene = this.scene;
    if (!this.saved) this.saved = this.save();
    const { sun, hemisphere: hemi } = skyLights(scene);
    if (sun) {
      // Keep the sun's distance from its target; below the horizon it stays just above it, dark.
      const d = s.sun.direction;
      const up = Math.max(0.08, d.y);
      const n = Math.hypot(d.x, up, d.z) || 1;
      const dist = Math.max(10, sun.position.distanceTo(sun.target.position));
      sun.position.set(sun.target.position.x + (d.x / n) * dist, sun.target.position.y + (up / n) * dist, sun.target.position.z + (d.z / n) * dist);
      sun.color.setHex(s.sunColor);
      sun.intensity = s.sunIntensity;
      sun.updateMatrixWorld();
    }
    if (hemi) {
      hemi.color.setHex(s.skyColor);
      hemi.groundColor.setHex(s.ground);
      hemi.intensity = s.skyIntensity;
    }
    const far = this.size * s.fogReach;
    this.fog.color.setHex(s.fogColor);
    this.fog.near = far * 0.15;
    this.fog.far = far;
    scene.fog = this.fog;
    scene.background = new Color(s.horizon);
    if (opts.renderer) {
      if (!this.exposed) this.exposed = { renderer: opts.renderer, was: opts.renderer.toneMappingExposure };
      opts.renderer.toneMappingExposure = s.exposure;
    }
    if (this.dome) {
      this.dome.position.set(camera.x, camera.y, camera.z);
      // Inside the camera's far plane but beyond the scene.
      this.dome.scale.setScalar(Math.min(this.size * 4, 1800));
      const key = `${s.zenith}|${s.horizon}|${s.ground}|${s.sunColor}|${s.sun.direction.x.toFixed(3)}|${s.sun.direction.y.toFixed(3)}|${s.sun.direction.z.toFixed(3)}|${s.weather.cloud.toFixed(2)}`;
      if (this.clouds) paintSky(this.dome.material as ShaderMaterial, s, opts.still ? 0 : t * 0.0011, true, this.spec.seed ?? 1);
      else if (key !== this.lastKey) {
        this.lastKey = key;
        this.paintDome(s);
      }
    }
    this.placeRain(s.weather.rain, opts.still ? 0 : t, camera);
    this.rain.material.color.setHex(s.rainColor!);
    this.light(s.lamps!);
    return s;
  }

  /** Turn the pole lamps on as far as `on` (0..1), making them first if the spec asks for them. */
  private light(on: number): void {
    const spec = this.spec.lamps;
    if (spec !== this.lampSpec) {
      this.dropLamps();
      this.lampSpec = spec;
      if (spec) this.lamps = this.makeLamps(spec === true ? {} : spec);
    }
    const L = this.lamps;
    if (!L) return;
    const [, head, pool] = L.parts;
    (head!.material as MeshStandardMaterial).emissiveIntensity = 5 * on;
    (pool!.material as MeshBasicMaterial).opacity = on;
    for (const o of [pool!, ...L.lights]) o.visible = on > 0;
    for (const p of L.lights) p.intensity = L.power * on;
  }

  /** Lamps need somewhere to stand: say so when the spec is set, not on a later frame. */
  private checkLamps(spec: EnvironmentSpec): void {
    const l = spec.lamps;
    if (l && l !== true && l.at && !l.at.length) throw new RangeError('CinemaSky: lamps.at is empty: give at least one point, or leave it out to stand lamps round the bounds');
    if (l && !(l !== true && l.at?.length) && !this.bounds) throw new RangeError('CinemaSky: lamps need `at` or the `bounds` option');
  }

  private makeLamps(l: LampsSpec): NonNullable<CinemaSky['lamps']> {
    const pts = lampPoints(l, this.bounds);
    if (!pts.length) throw new RangeError('CinemaSky: lamps need `at` or `bounds`');
    const h = l.height ?? 8;
    const r = h * 1.5;
    const color = new Color(l.color ?? 0xffd2a0);
    const group = new Group();
    group.name = 'lamps';
    // A pool of light on the ground under each lamp: bright under it, nothing at its edge, added to what is there.
    const disc = new PlaneGeometry(2 * r, 2 * r, 8, 8).rotateX(-Math.PI / 2).translate(0, 0.03, 0);
    const at = disc.attributes.position!;
    disc.setAttribute('color', new BufferAttribute(new Float32Array(at.count * 3).map((_, i) => Math.max(0, 1 - Math.hypot(at.getX(i / 3 | 0), at.getZ(i / 3 | 0)) / r) ** 2), 3));
    const m = new Matrix4();
    const parts = [
      new InstancedMesh(new CylinderGeometry(0.08, 0.12, h, 6).translate(0, h / 2, 0), new MeshStandardMaterial({ color: 0x5c6268, roughness: 0.5, metalness: 0.6 }), pts.length),
      new InstancedMesh(new BoxGeometry(0.8, 0.2, 0.4).translate(0, h, 0), new MeshStandardMaterial({ color: 0xd8dce0, emissive: color }), pts.length),
      new InstancedMesh(disc, new MeshBasicMaterial({ color: color.clone().multiplyScalar(0.4), vertexColors: true, blending: AdditiveBlending, transparent: true, depthWrite: false }), pts.length),
    ];
    for (const p of parts) {
      pts.forEach(([x, z], i) => p.setMatrixAt(i, m.makeTranslation(x, 0, z)));
      group.add(p);
    }
    parts[0]!.castShadow = true;
    // A few real lights, spread along the row; the rest only glow.
    const n = Math.min(pts.length, Math.max(0, Math.floor(l.lights ?? 6)));
    const lights = Array.from({ length: n }, (_, j) => {
      const [x, z] = pts[Math.floor(((j + 0.5) * pts.length) / n)]!;
      const p = new PointLight(color, 0, h * 3.5, 2);
      p.position.set(x, h - 0.4, z);
      group.add(p);
      return p;
    });
    this.group.add(group);
    return { group, parts, lights, power: 1.5 * h * h };
  }

  private dropLamps(): void {
    this.lamps?.group.removeFromParent();
    for (const p of this.lamps?.parts ?? []) {
      p.geometry.dispose();
      (p.material as MeshBasicMaterial).dispose();
      p.dispose();
    }
    this.lamps = null;
  }

  /** No haze until the next update (indoors, where the sky's fog doesn't reach). */
  clearAir(): void {
    this.fog.near = 400;
    this.fog.far = 2000;
  }

  private save(): Saved {
    const { sun, hemisphere: hemi } = skyLights(this.scene);
    return {
      background: this.scene.background,
      fog: this.scene.fog,
      ...(sun ? { sun: { color: sun.color.getHex(), intensity: sun.intensity, position: [sun.position.x, sun.position.y, sun.position.z] as [number, number, number] } } : {}),
      ...(hemi ? { hemi: { color: hemi.color.getHex(), ground: hemi.groundColor.getHex(), intensity: hemi.intensity } } : {}),
    };
  }

  private paintDome(s: SkyState): void {
    const geo = this.dome!.geometry;
    const pos = geo.attributes.position!;
    const col = geo.attributes.color!;
    const zen = new Color(s.zenith);
    const hor = new Color(s.horizon);
    const gnd = new Color(s.ground);
    const glow = new Color(s.sunColor);
    const c = new Color();
    const sd = s.sun.direction;
    const sn = Math.hypot(sd.x, sd.y, sd.z) || 1;
    const clear = 1 - s.weather.cloud * 0.85;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (y >= 0) c.copy(hor).lerp(zen, Math.min(1, Math.pow(y, 0.6)));
      else c.copy(hor).lerp(gnd, Math.min(1, -y * 6));
      // The sun's glow: a bright core and a wide halo, dimmed by cloud.
      const dot = Math.max(0, (x * sd.x + y * sd.y + z * sd.z) / sn);
      const g = (Math.pow(dot, 400) * 1.5 + Math.pow(dot, 12) * 0.25) * clear * (sd.y > -0.05 ? 1 : 0);
      c.r = Math.min(1, c.r + glow.r * g);
      c.g = Math.min(1, c.g + glow.g * g);
      c.b = Math.min(1, c.b + glow.b * g);
      col.setXYZ(i, c.r, c.g, c.b);
    }
    col.needsUpdate = true;
  }

  /** Rain streaks in a box round the camera; each drop's place is a function of its index, t and the seed. */
  private placeRain(rain: number, t: number, cam: { x: number; y: number; z: number }): void {
    const n = Math.floor(this.drops * Math.min(1, Math.max(0, rain)));
    this.rain.visible = n > 0;
    if (!n) return;
    const seed = this.spec.seed ?? 1;
    const W = 70;
    const Hh = 40;
    const fall = 9; // m/s
    const len = 0.7;
    const p = this.rainPos;
    for (let i = 0; i < n; i++) {
      // Fixed in the world on a grid that moves with the camera in whole cells, so drops don't slide with it.
      const ox = Math.floor(cam.x / W) * W;
      const oz = Math.floor(cam.z / W) * W;
      let x = ox + hash01(seed, i, 1) * W;
      let z = oz + hash01(seed, i, 2) * W;
      if (x < cam.x - W / 2) x += W;
      else if (x > cam.x + W / 2) x -= W;
      if (z < cam.z - W / 2) z += W;
      else if (z > cam.z + W / 2) z -= W;
      const y0 = hash01(seed, i, 3) * Hh;
      const y = cam.y - Hh / 3 + ((((y0 - fall * t) % Hh) + Hh) % Hh);
      const k = i * 6;
      p[k] = x;
      p[k + 1] = y;
      p[k + 2] = z;
      p[k + 3] = x + 0.08;
      p[k + 4] = y + len;
      p[k + 5] = z + 0.05;
    }
    this.rain.geometry.setDrawRange(0, n * 2);
    this.rain.geometry.attributes.position!.needsUpdate = true;
    this.rain.material.opacity = 0.25 + 0.35 * rain;
  }

  /** Remove the sky and put the scene's background, fog and lights back. */
  dispose(): void {
    this.group.removeFromParent();
    this.dome?.geometry.dispose();
    this.dome?.material.dispose();
    this.rain.geometry.dispose();
    this.rain.material.dispose();
    this.dropLamps();
    if (this.exposed) this.exposed.renderer.toneMappingExposure = this.exposed.was;
    const s = this.saved;
    if (!s) return;
    this.scene.background = s.background;
    this.scene.fog = s.fog;
    const { sun, hemisphere: hemi } = skyLights(this.scene);
    if (sun && s.sun) {
      sun.color.setHex(s.sun.color);
      sun.intensity = s.sun.intensity;
      sun.position.set(...s.sun.position);
    }
    if (hemi && s.hemi) {
      hemi.color.setHex(s.hemi.color);
      hemi.groundColor.setHex(s.hemi.ground);
      hemi.intensity = s.hemi.intensity;
    }
  }
}

/** The scene's lights that the sky moves, for tests and tools. */
export function skyLights(scene: Object3D): { sun: DirectionalLight | null; hemisphere: HemisphereLight | null } {
  const sun = scene.getObjectByName('sun') as DirectionalLight | undefined;
  let hemisphere: HemisphereLight | null = null;
  scene.traverse((o) => {
    if (!hemisphere && (o as HemisphereLight).isHemisphereLight) hemisphere = o as HemisphereLight;
  });
  return { sun: sun?.isDirectionalLight ? sun : null, hemisphere };
}
