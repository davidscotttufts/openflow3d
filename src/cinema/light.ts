// Image-based light made from the film's own sky: what shiny floors, painted
// steel and glass reflect, and the soft light that reaches into shade. Outdoors
// it is the sky dome; indoors, a pale hall with rows of lights. Nothing is
// loaded. The picture is made from rounded values of the sky's state, so it
// depends only on the moment shown, not on how it was reached.
import { BackSide, BoxGeometry, Color, Group, Mesh, MeshBasicMaterial, PMREMGenerator, Scene, ShaderMaterial, SphereGeometry, type Texture, Vector3, Vector4, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import type { SkyState } from './environment.js';

const SKY_VERT = `varying vec3 vDir;
void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`;

// A gradient, the sun's disc and glow, and layered clouds lit from the sun's side.
const SKY_FRAG = `varying vec3 vDir;
uniform vec3 zenith, horizon, ground, sunColor, sunDir;
uniform vec4 sky; // cloud, drift, disc (0 leaves the sun itself out), seed
float h2( vec2 p ) { vec3 q = fract( vec3( p.xyx ) * 0.1031 + sky.w * 0.013 ); q += dot( q, q.yzx + 33.33 ); return fract( ( q.x + q.y ) * q.z ); }
float vn( vec2 p ) { vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( h2( i ), h2( i + vec2( 1., 0. ) ), f.x ), mix( h2( i + vec2( 0., 1. ) ), h2( i + vec2( 1., 1. ) ), f.x ), f.y ); }
float fbm( vec2 p ) { float s = 0.0, a = 0.5; for ( int i = 0; i < 6; i ++ ) { s += a * vn( p ); p = mat2( 1.6, 1.2, -1.2, 1.6 ) * p; a *= 0.5; } return s; }
void main() {
  vec3 d = normalize( vDir );
  float up = max( d.y, 0.0 );
  vec3 c = mix( horizon, zenith, pow( up, 0.48 ) );
  float s = max( dot( d, sunDir ), 0.0 );
  float clear = 1.0 - sky.x * 0.8;
  c += sunColor * ( pow( s, 9.0 ) * 0.22 + pow( s, 90.0 ) * 0.5 ) * clear * smoothstep( -0.08, 0.02, sunDir.y );
  if ( d.y > 0.004 ) {
    vec2 p = d.xz / ( d.y + 0.09 ) * 1.15 + vec2( sky.y, sky.y * 0.35 );
    float n = fbm( p ), hi = fbm( p * 0.45 + 19.0 );
    float cover = mix( 0.62, 0.28, sky.x );
    float k = smoothstep( cover, cover + 0.26, n * 0.72 + hi * 0.36 );
    float lit = clamp( 0.62 + ( n - fbm( p + normalize( sunDir.xz + 1e-4 ) * 0.09 ) ) * 3.4, 0.0, 1.0 );
    vec3 cl = mix( mix( zenith, horizon, 0.55 ) * 0.62, mix( horizon, sunColor, 0.6 ) * 1.18 + sunColor * pow( s, 8.0 ) * 0.5, lit );
    c = mix( c, cl, k * smoothstep( 0.0, 0.16, d.y ) * 0.9 );
  } else c = mix( c, ground, min( 1.0, -d.y * 7.0 ) );
  c += sunColor * sky.z * smoothstep( 0.99985, 0.99994, s ) * 30.0 * clear;
  gl_FragColor = vec4( c, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** The sky dome's material. */
export function skyMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { zenith: { value: new Color() }, horizon: { value: new Color() }, ground: { value: new Color() }, sunColor: { value: new Color() }, sunDir: { value: new Vector3(0, 1, 0) }, sky: { value: new Vector4() } },
  });
}

/** Set a sky material from a sky's state. `drift` moves the clouds; `disc` draws the sun itself. */
export function paintSky(mat: ShaderMaterial, s: SkyState, drift: number, disc: boolean, seed = 1): void {
  const u = mat.uniforms;
  (u.zenith!.value as Color).setHex(s.zenith);
  (u.horizon!.value as Color).setHex(s.horizon);
  (u.ground!.value as Color).setHex(s.ground);
  (u.sunColor!.value as Color).setHex(s.sunColor);
  const d = s.sun.direction;
  (u.sunDir!.value as Vector3).set(d.x, d.y, d.z).normalize();
  (u.sky!.value as Vector4).set(s.weather.cloud, drift, disc ? 1 : 0, seed % 97);
}

const round = (v: number, step: number) => Math.round(v / step) * step;
const coarse = (c: number) => c & 0xf8f8f8;

/** Makes and keeps the environment picture for a scene. */
export class SkyLight {
  private readonly pmrem: PMREMGenerator;
  private readonly room = new Scene();
  private readonly sky = skyMaterial();
  private readonly hall = new Group();
  private readonly lamps = new MeshBasicMaterial();
  private readonly walls = new MeshBasicMaterial({ side: BackSide });
  private readonly slab = new MeshBasicMaterial();
  private readonly geo = [new SphereGeometry(40, 32, 16), new BoxGeometry(1, 1, 1)] as const;
  private target: WebGLRenderTarget | null = null;
  private key = '';

  constructor(renderer: WebGLRenderer) {
    this.pmrem = new PMREMGenerator(renderer);
    this.room.add(new Mesh(this.geo[0], this.sky));
    const box = (m: MeshBasicMaterial, w: number, h: number, d: number, x: number, y: number, z: number) => {
      const b = new Mesh(this.geo[1], m);
      b.scale.set(w, h, d);
      b.position.set(x, y, z);
      this.hall.add(b);
    };
    // A hall round the camera: pale walls, a floor, and rows of lights overhead.
    box(this.walls, 44, 13, 36, 0, 4, 0);
    box(this.slab, 43, 0.2, 35, 0, -2.4, 0);
    for (let x = -18; x <= 18; x += 6) for (let z = -15; z <= 15; z += 5) box(this.lamps, 3.2, 0.12, 0.5, x, 9.4, z);
    this.room.add(this.hall);
  }

  /** The environment picture for this state: `interior` 0 (sky) to 1 (hall). */
  at(s: SkyState, interior: number, seed: number): Texture {
    const i = round(interior, 0.125);
    const d = s.sun.direction;
    const q: SkyState = {
      ...s,
      zenith: coarse(s.zenith),
      horizon: coarse(s.horizon),
      ground: coarse(s.ground),
      sunColor: coarse(s.sunColor),
      sun: { ...s.sun, direction: { x: round(d.x, 0.04), y: round(d.y, 0.04), z: round(d.z, 0.04) } },
      weather: { ...s.weather, cloud: round(s.weather.cloud, 0.1) },
    };
    const key = [q.zenith, q.horizon, q.ground, q.sunColor, q.sun.direction.x, q.sun.direction.y, q.sun.direction.z, q.weather.cloud, i].join();
    if (key === this.key && this.target) return this.target.texture;
    this.key = key;
    paintSky(this.sky, q, 0, false, seed);
    this.hall.visible = i > 0;
    const on = i * i;
    this.lamps.color.setRGB(15 * on, 14.4 * on, 13.4 * on);
    for (const [m, r, g, b] of [[this.walls, 0.5, 0.52, 0.54], [this.slab, 0.36, 0.36, 0.355]] as const) {
      m.color.setRGB(r, g, b);
      m.transparent = i < 1;
      m.opacity = i;
    }
    const next = this.pmrem.fromScene(this.room, 0.02, 0.1, 100);
    this.target?.dispose();
    this.target = next;
    return next.texture;
  }

  dispose(): void {
    this.target?.dispose();
    this.pmrem.dispose();
    for (const x of [...this.geo, this.sky, this.lamps, this.walls, this.slab]) x.dispose();
  }
}
