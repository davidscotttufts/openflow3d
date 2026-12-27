// The lens: draws a scene through a high-dynamic-range picture with ambient
// occlusion, glow, depth of field, filmic tone mapping and a light grade. Each
// step is a function of the pixel and the settings (its noise is fixed to the
// screen), so the same scene and settings give the same frame.
import {
  DepthTexture,
  FloatType,
  GLSL3,
  HalfFloatType,
  LinearFilter,
  Mesh,
  NearestFilter,
  NoBlending,
  OrthographicCamera,
  type PerspectiveCamera,
  BufferGeometry,
  Float32BufferAttribute,
  RawShaderMaterial,
  RGBAFormat,
  RGFormat,
  Scene,
  Vector2,
  Vector4,
  WebGLRenderTarget,
  type WebGLRenderer,
} from 'three';
import type { LookState } from './look.js';
import { LENS_BLUR } from './physical.js';

const VERT = `precision highp float;
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

const HEAD = `precision highp float;
in vec2 vUv;
out vec4 outColor;
float ign( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
`;

// Depth to metres in front of the camera, for a perspective camera with near and far in `cam.xy`.
const DEPTH = `uniform sampler2D tDepth;
uniform vec4 cam; // near, far, tan(fov/2)*aspect, tan(fov/2)
float metres( vec2 uv ) { float d = texture( tDepth, uv ).r; return cam.x * cam.y / ( cam.y - d * ( cam.y - cam.x ) ); }
`;

const AO = `${HEAD}${DEPTH}
uniform vec2 px; // one pixel of the depth picture
uniform vec2 size; // of this picture
uniform float radius;
// Where the surface seen at \`uv\` is. Read at the middle of a depth pixel: this picture is half the size, so its own
// pixels fall on the edge between two of them, and rounding would pick the same one twice on some rows.
vec3 at( vec2 uv ) { uv = ( floor( uv / px + 0.25 ) + 0.5 ) * px; float z = metres( uv ); return vec3( ( uv * 2.0 - 1.0 ) * cam.zw * z, -z ); }
void main() {
  vec3 p = at( vUv );
  if ( -p.z > 400.0 ) { outColor = vec4( 1.0, -p.z, 0.0, 1.0 ); return; }
  // The surface's normal from the nearer neighbour on each side, so edges stay crisp.
  vec3 l = p - at( vUv - vec2( px.x, 0. ) ), r = at( vUv + vec2( px.x, 0. ) ) - p;
  vec3 b = p - at( vUv - vec2( 0., px.y ) ), t = at( vUv + vec2( 0., px.y ) ) - p;
  bool useL = vUv.x > 1.0 - px.x || ( vUv.x > px.x && abs( l.z ) < abs( r.z ) );
  bool useB = vUv.y > 1.0 - px.y || ( vUv.y > px.y && abs( b.z ) < abs( t.z ) );
  vec3 n = normalize( cross( useL ? l : r, useB ? b : t ) );
  float a = ign( gl_FragCoord.xy ) * 6.2831853;
  float sum = 0.0, used = 0.0;
  const int N = 14;
  float reach = radius / ( -p.z * cam.w * 2.0 ); // share of the picture's height
  reach = min( reach, 0.22 );
  for ( int i = 0; i < N; i ++ ) {
    float f = ( float( i ) + 0.5 ) / float( N );
    float th = a + float( i ) * 2.3999632;
    vec2 o = vec2( cos( th ), sin( th ) ) * f * reach;
    vec2 uv = vUv + o * vec2( size.y / size.x, 1.0 );
    // Nothing is known beyond the picture's edge: counting it darkens a band along the edge.
    if ( uv != clamp( uv, 0.0, 1.0 ) ) continue;
    used += 1.0;
    vec3 v = at( uv ) - p;
    float d2 = dot( v, v );
    float w = max( 0.0, 1.0 - d2 / ( radius * radius ) );
    sum += max( 0.0, dot( v, n ) - 0.004 * -p.z * 0.35 - 0.01 ) / ( sqrt( d2 ) + 0.02 ) * w;
  }
  float ao = max( 0.0, 1.0 - sum * 2.1 / max( used, 1.0 ) );
  outColor = vec4( mix( ao, 1.0, smoothstep( 120.0, 260.0, -p.z ) ), -p.z, 0.0, 1.0 );
}`;

const BLUR = `${HEAD}
uniform sampler2D tAo;
uniform vec2 dir;
void main() {
  vec2 c = texture( tAo, vUv ).rg;
  float sum = c.r, w = 1.0;
  for ( int i = -4; i <= 4; i ++ ) {
    if ( i == 0 ) continue;
    vec2 s = texture( tAo, vUv + dir * float( i ) ).rg;
    float k = exp( -float( i * i ) * 0.09 ) * max( 0.0, 1.0 - abs( s.g - c.g ) / ( 0.06 + c.g * 0.02 ) );
    sum += s.r * k; w += k;
  }
  outColor = vec4( sum / w, c.g, 0.0, 1.0 );
}`;

const DOWN = `${HEAD}
uniform sampler2D tMap;
uniform vec2 px;
uniform float knee; // > 0 on the first step: keep only what is brighter
vec3 tap( vec2 o ) { return min( texture( tMap, vUv + o * px ).rgb, vec3( 24.0 ) ); }
void main() {
  vec3 c = tap( vec2( 0. ) ) * 0.25 + ( tap( vec2( -1., -1. ) ) + tap( vec2( 1., -1. ) ) + tap( vec2( -1., 1. ) ) + tap( vec2( 1., 1. ) ) ) * 0.125
    + ( tap( vec2( -2., 0. ) ) + tap( vec2( 2., 0. ) ) + tap( vec2( 0., -2. ) ) + tap( vec2( 0., 2. ) ) ) * 0.0625;
  if ( knee > 0.0 ) { float l = max( c.r, max( c.g, c.b ) ); c *= smoothstep( knee, knee * 3.0, l ); }
  outColor = vec4( c, 1.0 );
}`;

const UP = `${HEAD}
uniform sampler2D tMap, tAdd;
uniform vec2 px;
void main() {
  vec3 c = vec3( 0.0 );
  for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) c += texture( tMap, vUv + vec2( x, y ) * px ).rgb * ( x == 0 ? 2.0 : 1.0 ) * ( y == 0 ? 2.0 : 1.0 ) / 16.0;
  outColor = vec4( c * 0.85 + texture( tAdd, vUv ).rgb, 1.0 );
}`;

const FOCUS = `${HEAD}${DEPTH}
uniform sampler2D tMap;
uniform vec2 px;
uniform vec3 lens; // focus (m), strength, largest radius (pixels)
float coc( float z ) { return clamp( ( z - lens.x ) / z * lens.y, -1.0, 1.0 ) * lens.z; }
void main() {
  float z = metres( vUv );
  float c0 = abs( coc( z ) );
  vec3 sum = texture( tMap, vUv ).rgb;
  float w = 1.0;
  float a = ign( gl_FragCoord.xy ) * 0.6;
  const int N = 56;
  for ( int i = 1; i <= N; i ++ ) {
    float r = sqrt( float( i ) / float( N ) ) * lens.z;
    float th = a + float( i ) * 2.3999632;
    vec2 uv = vUv + vec2( cos( th ), sin( th ) ) * r * px;
    float sz = metres( uv );
    float c = abs( coc( sz ) );
    // Something behind this pixel can't smear over it more than the pixel itself is blurred.
    if ( sz > z ) c = min( c, c0 * 2.0 );
    float k = smoothstep( r - 0.8, r + 0.8, c );
    sum += min( texture( tMap, uv ).rgb, vec3( 12.0 ) ) * k; w += k;
  }
  outColor = vec4( sum / w, 1.0 );
}`;

const SHADE = `${HEAD}
uniform sampler2D tMap, tAo;
uniform float ao;
void main() {
  vec3 c = texture( tMap, vUv ).rgb;
  float k = texture( tAo, vUv ).r;
  // Light that arrives directly is dimmed less than what comes from all around.
  float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
  outColor = vec4( c * mix( 1.0, k, ao * mix( 1.0, 0.45, smoothstep( 0.25, 1.4, l ) ) ), 1.0 );
}`;

const GRADE = `${HEAD}
uniform sampler2D tMap, tBloom;
uniform vec4 g1; // bloom, contrast, saturation, warmth
uniform vec2 g2; // vignette, aspect
#include <tonemapping_pars_fragment>
void main() {
  vec3 c = max( texture( tMap, vUv ).rgb, 0.0 );
  c += texture( tBloom, vUv ).rgb * g1.x * 0.22;
  c *= vec3( 1.0 + g1.w * 0.22, 1.0 + g1.w * 0.03, 1.0 - g1.w * 0.24 );
  vec2 q = ( vUv - 0.5 ) * vec2( min( g2.y, 1.8 ), 1.0 );
  c *= mix( 1.0, smoothstep( 1.25, 0.25, length( q ) ), g2.x );
  c = mix( ACESFilmicToneMapping( c ), AgXToneMapping( c * 1.25 ), 0.5 );
  c = pow( max( c, 0.0 ), vec3( 1.0 / 2.2 ) );
  c = ( c - 0.46 ) * g1.y + 0.46;
  float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
  c = clamp( mix( vec3( l ), c, g1.z ), 0.0, 1.0 );
  // sRGB differs a little from a 2.2 power; a little noise hides banding in the sky.
  vec3 lin = pow( c, vec3( 2.2 ) );
  c = mix( lin * 12.92, 1.055 * pow( lin, vec3( 1.0 / 2.4 ) ) - 0.055, step( 0.0031308, lin ) );
  outColor = vec4( c + ( ign( gl_FragCoord.xy ) - 0.5 ) / 255.0, 1.0 );
}`;

type Uniforms = Record<string, { value: unknown }>;

/** Draws frames through the lens. One per renderer; `dispose()` frees its pictures and programs. */
export class Lens {
  private main: WebGLRenderTarget | null = null;
  private ao: [WebGLRenderTarget, WebGLRenderTarget] | null = null;
  private mips: { down: WebGLRenderTarget; up: WebGLRenderTarget | null }[] = [];
  private swap: [WebGLRenderTarget, WebGLRenderTarget] | null = null;
  private readonly tri = new BufferGeometry();
  private readonly quad: Mesh<BufferGeometry, RawShaderMaterial>;
  private readonly flat = new Scene();
  private readonly cam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly mats: Record<'ao' | 'blur' | 'down' | 'up' | 'focus' | 'shade' | 'grade', RawShaderMaterial>;
  private readonly size = new Vector2();

  constructor(
    private readonly renderer: WebGLRenderer,
    /** Samples for smooth edges (0–4). Default 4. */
    private readonly samples = 4,
  ) {
    this.tri.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const m = (fragmentShader: string, uniforms: Uniforms) => new RawShaderMaterial({ glslVersion: GLSL3, vertexShader: VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false, blending: NoBlending });
    const u = (v: unknown = null) => ({ value: v });
    this.mats = {
      ao: m(AO, { tDepth: u(), cam: u(new Vector4()), px: u(new Vector2()), size: u(new Vector2()), radius: u(1.1) }),
      blur: m(BLUR, { tAo: u(), dir: u(new Vector2()) }),
      down: m(DOWN, { tMap: u(), px: u(new Vector2()), knee: u(0) }),
      up: m(UP, { tMap: u(), tAdd: u(), px: u(new Vector2()) }),
      focus: m(FOCUS, { tMap: u(), tDepth: u(), cam: u(new Vector4()), px: u(new Vector2()), lens: u([10, 0, 8]) }),
      shade: m(SHADE, { tMap: u(), tAo: u(), ao: u(1) }),
      grade: m(GRADE, { tMap: u(), tBloom: u(), g1: u(new Vector4()), g2: u(new Vector2()), toneMappingExposure: u(1) }),
    };
    this.quad = new Mesh(this.tri, this.mats.grade);
    this.quad.frustumCulled = false;
    this.flat.add(this.quad);
  }

  private resize(w: number, h: number): void {
    if (this.main && this.main.width === w && this.main.height === h) return;
    this.free();
    const depthTexture = new DepthTexture(w, h, FloatType);
    depthTexture.minFilter = depthTexture.magFilter = NearestFilter;
    this.main = new WebGLRenderTarget(w, h, { type: HalfFloatType, format: RGBAFormat, samples: this.samples, depthTexture, minFilter: LinearFilter, magFilter: LinearFilter });
    const hdr = (a: number, b: number) => new WebGLRenderTarget(Math.max(1, Math.round(a)), Math.max(1, Math.round(b)), { type: HalfFloatType, depthBuffer: false });
    const rg = () => new WebGLRenderTarget(Math.ceil(w / 2), Math.ceil(h / 2), { type: HalfFloatType, format: RGFormat, depthBuffer: false });
    this.ao = [rg(), rg()];
    this.swap = [hdr(w, h), hdr(w, h)];
    this.mips = [];
    for (let i = 1; i <= 6 && Math.min(w, h) >> i > 4; i++) this.mips.push({ down: hdr(w >> i, h >> i), up: i < 6 ? hdr(w >> i, h >> i) : null });
  }

  private pass(mat: RawShaderMaterial, to: WebGLRenderTarget | null): void {
    this.quad.material = mat;
    this.renderer.setRenderTarget(to);
    this.renderer.render(this.flat, this.cam);
  }

  /** Draw `scene` from `camera` to the canvas. `focus` is the distance the shot looks at, m. */
  render(scene: Scene, camera: PerspectiveCamera, look: LookState, exposure: number, focus: number): void {
    const r = this.renderer;
    r.getDrawingBufferSize(this.size);
    const { x: w, y: h } = this.size;
    if (!w || !h) return;
    this.resize(w, h);
    const main = this.main!;
    const m = this.mats;
    const v = (mat: RawShaderMaterial, k: string) => mat.uniforms[k]!.value as Vector4;
    const set = (mat: RawShaderMaterial, k: string, x: unknown) => (mat.uniforms[k]!.value = x);
    r.setRenderTarget(main);
    r.render(scene, camera);
    const tan = Math.tan((camera.fov * Math.PI) / 360) / camera.zoom;
    let picture = main.texture;

    if (look.occlusion > 0) {
      const [a, b] = this.ao!;
      set(m.ao, 'tDepth', main.depthTexture);
      v(m.ao, 'cam').set(camera.near, camera.far, tan * camera.aspect, tan);
      v(m.ao, 'px').set(1 / w, 1 / h, 0, 0);
      v(m.ao, 'size').set(a.width, a.height, 0, 0);
      this.pass(m.ao, a);
      set(m.blur, 'tAo', a.texture);
      v(m.blur, 'dir').set(1 / a.width, 0, 0, 0);
      this.pass(m.blur, b);
      set(m.blur, 'tAo', b.texture);
      v(m.blur, 'dir').set(0, 1 / a.height, 0, 0);
      this.pass(m.blur, a);
      set(m.shade, 'tMap', picture);
      set(m.shade, 'tAo', a.texture);
      set(m.shade, 'ao', look.occlusion);
      this.pass(m.shade, this.swap![0]);
      picture = this.swap![0].texture;
    }
    if (look.blur > 0.001) {
      set(m.focus, 'tMap', picture);
      set(m.focus, 'tDepth', main.depthTexture);
      v(m.focus, 'cam').set(camera.near, camera.far, tan * camera.aspect, tan);
      v(m.focus, 'px').set(1 / w, 1 / h, 0, 0);
      // Keep in step with depthOfFieldLook (physical.ts), which turns an f-stop into this blur.
      set(m.focus, 'lens', [Math.max(0.2, look.focus || focus), look.blur * LENS_BLUR.strength, h * LENS_BLUR.radius * Math.min(1, 0.4 + look.blur)]);
      this.pass(m.focus, this.swap![1]);
      picture = this.swap![1].texture;
    }
    // Glow: halve the bright parts again and again, then add them back up.
    let from = picture;
    let fw = w;
    let fh = h;
    this.mips.forEach(({ down }, i) => {
      set(m.down, 'tMap', from);
      v(m.down, 'px').set(1 / fw, 1 / fh, 0, 0);
      set(m.down, 'knee', i ? 0 : 0.9);
      this.pass(m.down, down);
      from = down.texture;
      fw = down.width;
      fh = down.height;
    });
    for (let i = this.mips.length - 2; i >= 0; i--) {
      const { down, up } = this.mips[i]!;
      if (!up) continue;
      set(m.up, 'tMap', from);
      set(m.up, 'tAdd', down.texture);
      v(m.up, 'px').set(1 / fw, 1 / fh, 0, 0);
      this.pass(m.up, up);
      from = up.texture;
      fw = up.width;
      fh = up.height;
    }
    set(m.grade, 'tMap', picture);
    set(m.grade, 'tBloom', from);
    v(m.grade, 'g1').set(look.bloom, look.contrast, look.saturation, look.warmth);
    v(m.grade, 'g2').set(look.vignette, w / h, 0, 0);
    set(m.grade, 'toneMappingExposure', exposure * look.exposure);
    this.pass(m.grade, null);
  }

  private free(): void {
    this.main?.depthTexture?.dispose();
    for (const t of [this.main, ...(this.ao ?? []), ...(this.swap ?? []), ...this.mips.flatMap((x) => [x.down, x.up])]) t?.dispose();
    this.main = this.ao = this.swap = null;
    this.mips = [];
  }

  dispose(): void {
    this.free();
    this.tri.dispose();
    for (const m of Object.values(this.mats)) m.dispose();
  }
}
