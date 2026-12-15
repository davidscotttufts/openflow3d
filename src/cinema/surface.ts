// Materials for big surfaces (floors, walls, yards), textured in world metres
// so they need no texture coordinates: one material covers boxes of any size
// and instanced ones too. The built-in textures are made in code from seeded
// noise, so there is no file to fetch and the same seed gives the same pixels.
// Each is one small image: colour in RGB (a multiplier) and height in alpha,
// from which the shader takes the relief.
import { Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import { hash32 } from './math.js';
import type { MirrorState } from './mirror.js';
import type { SurfaceName, SurfaceSpec } from './theme.js';

/** The built-in textures. */
export type TextureKind = 'concrete' | 'asphalt' | 'cladding' | 'slab' | 'grass';

/** A seeded noise lattice that tiles every `p` cells. */
function lattice(seed: number, p: number): Float32Array {
  const a = new Float32Array(p * p);
  for (let i = 0; i < a.length; i++) a[i] = hash32(seed, i) / 4294967296;
  return a;
}

/** Tiling value noise, several octaves, in 0..1. */
function fbm(seed: number, size: number, cells: number, octaves: number, gain = 0.5): Float32Array {
  const out = new Float32Array(size * size);
  let amp = 1;
  let sum = 0;
  for (let o = 0; o < octaves; o++) {
    const p = Math.min(size, cells << o);
    const l = lattice(seed + o * 101, p);
    const k = p / size;
    for (let y = 0; y < size; y++) {
      const fy = y * k;
      const y0 = Math.floor(fy);
      const v = fy - y0;
      const sv = v * v * (3 - 2 * v);
      const r0 = (y0 % p) * p;
      const r1 = ((y0 + 1) % p) * p;
      for (let x = 0; x < size; x++) {
        const fx = x * k;
        const x0 = Math.floor(fx);
        const u = fx - x0;
        const su = u * u * (3 - 2 * u);
        const c0 = x0 % p;
        const c1 = (x0 + 1) % p;
        const a = l[r0 + c0]! + (l[r0 + c1]! - l[r0 + c0]!) * su;
        const b = l[r1 + c0]! + (l[r1 + c1]! - l[r1 + c0]!) * su;
        out[y * size + x]! += (a + (b - a) * sv) * amp;
      }
    }
    sum += amp;
    amp *= gain;
  }
  for (let i = 0; i < out.length; i++) out[i]! /= sum;
  return out;
}

const cache = new Map<string, DataTexture>();

/** A built-in texture, made on first use and shared: `size` pixels square, the same for the same kind and size. */
export function proceduralTexture(kind: TextureKind, size = 512): DataTexture {
  const key = `${kind}:${size}`;
  const had = cache.get(key);
  if (had) return had;
  const n = size * size;
  const px = new Uint8Array(n * 4);
  const broad = fbm(11, size, 4, 4);
  const fine = fbm(29, size, 64, 3, 0.7);
  const put = (i: number, r: number, g: number, b: number, h: number) => {
    const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
    px[i * 4] = c(r);
    px[i * 4 + 1] = c(g);
    px[i * 4 + 2] = c(b);
    px[i * 4 + 3] = c(h);
  };
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const b = broad[i]!;
      const f = fine[i]!;
      const u = x / size;
      const v = y / size;
      if (kind === 'concrete') {
        // Power-floated concrete: cloudy, with faint swirls and specks.
        const cloud = 0.86 + (b - 0.5) * 0.34 + (f - 0.5) * 0.06;
        const speck = f > 0.74 ? -0.05 : 0;
        put(i, cloud + speck, cloud + speck, cloud + speck * 0.8 - 0.006, 0.5 + (b - 0.5) * 0.25 + (f - 0.5) * 0.12);
      } else if (kind === 'slab') {
        // Outdoor concrete in 2 × 2 bays a tile, broom finished across, with sealed joints.
        const jx = Math.min(Math.abs(u - 0.5), u, 1 - u);
        const jy = Math.min(Math.abs(v - 0.5), v, 1 - v);
        const joint = Math.min(jx, jy) < 0.0022 ? 1 : 0;
        const bay = (hash32(5, Math.floor(u * 2), Math.floor(v * 2)) / 4294967296 - 0.5) * 0.07;
        const c = joint ? 0.42 : 0.86 + bay + (b - 0.5) * 0.3 + (f - 0.5) * 0.14;
        put(i, c, c, c * 0.985, joint ? 0.1 : 0.5 + (f - 0.5) * 0.3);
      } else if (kind === 'asphalt') {
        // Aggregate in bitumen: bright and dark stones, worn patches.
        const s = hash32(3, x, y) / 4294967296;
        const stone = s > 0.9 ? 0.2 : s < 0.2 ? -0.14 : 0;
        const c = 0.8 + (b - 0.5) * 0.42 + (f - 0.5) * 0.3 + stone;
        put(i, c, c, c * 1.01, 0.5 + (f - 0.5) * 0.9 + stone * 0.6);
      } else if (kind === 'cladding') {
        // Ribbed sheet: four trapezoid ribs a tile, running up the wall, faint streaks of weather.
        const r = (u * 4) % 1;
        const rib = r < 0.1 ? r / 0.1 : r < 0.36 ? 1 : r < 0.46 ? 1 - (r - 0.36) / 0.1 : 0;
        const c = 0.95 + (b - 0.5) * 0.06 - (rib > 0 && rib < 1 ? 0.1 : 0);
        put(i, c, c, c, 0.2 + rib * 0.6);
      } else {
        const c = 0.72 + (b - 0.5) * 0.55 + (f - 0.5) * 0.5;
        put(i, c * 0.96, c, c * 0.82, 0.5 + (f - 0.5));
      }
    }
  const t = new DataTexture(px, size, size);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.name = `cinema:${kind}`;
  t.needsUpdate = true;
  cache.set(key, t);
  return t;
}

/** Settings of a `SurfaceMaterial`. */
export interface SurfaceOptions {
  color?: number;
  roughness?: number;
  metalness?: number;
  /** The texture (colour in RGB, height in alpha when `relief` > 0), tiled over `tile` metres. */
  texture?: Texture | null;
  tile?: number;
  /** Depth of the relief, in metres of height over the texture's alpha range. Default 0. */
  relief?: number;
  /** How strong the texture's colour is, 0..1. Default 1. */
  strength?: number;
  /** How much the texture's dark parts are rougher than its light ones. Default 0.25. */
  sheen?: number;
  /** A reflection of the scene to mix in (a polished floor). */
  mirror?: MirrorState | null;
}

/**
 * A standard material whose texture lies on the world: seen square on from
 * whichever axis a face points along, `tile` metres to a tile, broken up by a
 * second, much larger sample so the repeat doesn't show. Copies (as cutaways
 * and fading walls make) keep the texture.
 */
export class SurfaceMaterial extends MeshStandardMaterial {
  private su: { tex: Texture | null; tile: number; relief: number; strength: number; sheen: number; mirror: MirrorState | null };

  constructor(o: SurfaceOptions = {}) {
    super({ color: o.color ?? 0xffffff, roughness: o.roughness ?? 0.9, metalness: o.metalness ?? 0 });
    this.su = { tex: o.texture ?? null, tile: o.tile ?? 4, relief: o.relief ?? 0, strength: o.strength ?? 1, sheen: o.sheen ?? 0.25, mirror: o.mirror ?? null };
  }

  override copy(source: this): this {
    super.copy(source);
    this.su = { ...source.su };
    return this;
  }

  override customProgramCacheKey(): string {
    return `cinema-surface:${this.su?.tex ? 1 : 0}:${this.su?.mirror ? 1 : 0}`;
  }

  override onBeforeCompile(shader: { uniforms: Record<string, { value: unknown }>; vertexShader: string; fragmentShader: string }): void {
    const s = this.su;
    if (!s.tex) return;
    if (s.mirror) {
      Object.assign(shader.uniforms, { muMap: s.mirror.map, muMatrix: s.mirror.matrix, muAmount: s.mirror.amount });
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D muMap;\nuniform mat4 muMatrix;\nuniform float muAmount;')
        .replace(
          '#include <opaque_fragment>',
          `if ( muAmount > 0.0 ) {
            vec4 muP = muMatrix * vec4( vSuP, 1.0 );
            vec2 muUv = muP.xy / muP.w + ( suC.rg - 0.75 ) * 0.02;
            // Sharper by the thing's foot than further up: near taps blend with far, smeared ones.
            vec3 muC = texture2D( muMap, muUv, 1.6 ).rgb * 0.4;
            for ( int i = 1; i <= 3; i ++ ) {
              float d = float( i ) * 0.011;
              muC += ( texture2D( muMap, muUv + vec2( 0.0, d ), 2.6 ).rgb + texture2D( muMap, muUv - vec2( 0.0, d ), 2.6 ).rgb ) * 0.1;
            }
            float muF = 1.0 - max( dot( geometryNormal, geometryViewDir ), 0.0 );
            muF = 0.1 + 0.62 * muF * muF * muF;
            outgoingLight = mix( outgoingLight, min( muC, vec3( 6.0 ) ), muF * muAmount * ( 0.55 + 0.6 * suC.g ) );
          }
          #include <opaque_fragment>`,
        );
    }
    Object.assign(shader.uniforms, { suMap: { value: s.tex }, suP: { value: [1 / s.tile, s.relief, s.strength, s.sheen] } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSuP;\nvarying vec3 vSuN;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 suW = vec4( transformed, 1.0 );
        vec3 suN = objectNormal;
        #ifdef USE_INSTANCING
          suW = instanceMatrix * suW;
          suN = mat3( instanceMatrix ) * suN;
        #endif
        vSuP = ( modelMatrix * suW ).xyz;
        vSuN = mat3( modelMatrix ) * suN;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vSuP;
        varying vec3 vSuN;
        uniform sampler2D suMap;
        uniform vec4 suP;
        vec4 suT;
        vec2 suUv;
        vec3 suA, suB;`,
      )
      .replace(
        '#include <map_fragment>',
        `vec3 suAbs = abs( vSuN );
        if ( suAbs.y > suAbs.x && suAbs.y > suAbs.z ) { suUv = vSuP.xz; suA = vec3( 1., 0., 0. ); suB = vec3( 0., 0., 1. ); }
        else if ( suAbs.x > suAbs.z ) { suUv = vSuP.zy; suA = vec3( 0., 0., 1. ); suB = vec3( 0., 1., 0. ); }
        else { suUv = vSuP.xy; suA = vec3( 1., 0., 0. ); suB = vec3( 0., 1., 0. ); }
        suUv *= suP.x;
        suT = texture2D( suMap, suUv );
        vec3 suC = suT.rgb * mix( 1.0, texture2D( suMap, suUv * 0.137 + 0.31 ).g * 1.16, 0.6 );
        diffuseColor.rgb *= mix( vec3( 1.0 ), suC, suP.z );`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp( roughness + ( 0.8 - suC.g ) * suP.w, 0.04, 1.0 );')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        if ( suP.y > 0.0 ) {
          float suE = max( 0.004, length( fwidth( suUv ) ) );
          float suK = suP.y * suP.x / suE * suP.z;
          vec2 suG = vec2( texture2D( suMap, suUv + vec2( suE, 0. ) ).a - suT.a, texture2D( suMap, suUv + vec2( 0., suE ) ).a - suT.a ) * suK;
          normal = normalize( normal - ( viewMatrix * vec4( suA * suG.x + suB * suG.y, 0.0 ) ).xyz );
        }`,
      );
  }
}

const BUILT_IN: Record<SurfaceName, { kind: TextureKind; tile: number; relief: number; roughness: number; sheen: number; metalness: number }> = {
  floor: { kind: 'concrete', tile: 7, relief: 0, roughness: 0.34, sheen: 0.5, metalness: 0 },
  wall: { kind: 'cladding', tile: 1.2, relief: 0.035, roughness: 0.5, sheen: 0.1, metalness: 0.15 },
  yard: { kind: 'asphalt', tile: 5, relief: 0.008, roughness: 0.93, sheen: 0.2, metalness: 0 },
  apron: { kind: 'slab', tile: 10, relief: 0.004, roughness: 0.88, sheen: 0.2, metalness: 0 },
  grass: { kind: 'grass', tile: 6, relief: 0.03, roughness: 1, sheen: 0, metalness: 0 },
};

/**
 * The material of one of a site's surfaces: the theme's own image if it gives
 * one (`map`, already loaded), else the built-in texture, in `color`.
 * `size` is the built-in texture's pixels (256 on phones).
 */
export function surfaceMaterial(name: SurfaceName, color: number, spec: SurfaceSpec = {}, map: Texture | null = null, size = 512, mirror: MirrorState | null = null): SurfaceMaterial {
  const b = BUILT_IN[name];
  if (map) {
    map.wrapS = map.wrapT = RepeatWrapping;
    map.colorSpace = SRGBColorSpace;
    map.anisotropy = 8;
  }
  const strength = spec.texture ?? 1;
  return new SurfaceMaterial({
    color,
    roughness: spec.roughness ?? b.roughness,
    metalness: spec.metalness ?? b.metalness,
    texture: map ?? (strength > 0 ? proceduralTexture(b.kind, size) : null),
    tile: spec.tile ?? (map ? 4 : b.tile),
    relief: map ? 0 : b.relief,
    strength: map ? 1 : strength,
    sheen: map ? 0 : b.sheen,
    mirror,
  });
}

/** Scale a colour's brightness. */
export const shade = (c: number, k: number) => new Color(c).multiplyScalar(k).getHex();
