// Hi-vis vests for openflow3d's people: painted onto whatever the figure wears,
// by where each point of the cloth is on the standing figure, so no extra
// model is needed and the vest bends with the body.
import { Color, type Mesh, type MeshStandardMaterial, type Object3D } from 'three';
import type { ModelSpec } from '../three/models.js';

/** The people slot, with vests in this colour over the clothes. */
export function vested(spec: ModelSpec, color: number): ModelSpec {
  const made = new Map<string, MeshStandardMaterial>();
  return {
    ...spec,
    vary(copy: Object3D, key: number) {
      spec.vary?.(copy, key);
      copy.traverse((o) => {
        const mesh = o as Mesh;
        if (!mesh.isMesh || !mesh.visible) return;
        const m = mesh.material as MeshStandardMaterial;
        if (!/^outfit_\d/.test(mesh.name) && !/^outfit_\d/.test(mesh.parent?.name ?? '')) return;
        let v = made.get(m.uuid);
        if (!v) made.set(m.uuid, (v = vest(m, color)));
        mesh.material = v;
      });
    },
  };
}

function vest(base: MeshStandardMaterial, color: number): MeshStandardMaterial {
  const m = base.clone();
  const c = new Color(color);
  // Heights and widths on the figure as stored: −1 at the ankles to 1 at the collar, the same scale across.
  m.defines = { ...m.defines, VEST_LO: '0.2', VEST_HI: '1.1', VEST_W: '0.285', VEST_NECK: '0.6', VEST_T1: '0.3', VEST_T2: '0.52', VEST_TW: '0.032' };
  m.name = 'clothes-vest';
  m.customProgramCacheKey = () => 'cinema-vest';
  m.onBeforeCompile = (s) => {
    s.uniforms.vestColor = { value: c };
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vVest;').replace('#include <begin_vertex>', '#include <begin_vertex>\n  vVest = position;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vVest;\nuniform vec3 vestColor;\nfloat vestTape;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        {
          // Torso only: from the hips to the shoulders, not the sleeves; open at the neck.
          float vY = vVest.y, vX = abs( vVest.x );
          float vIn = step( VEST_LO, vY ) * step( vY, VEST_HI ) * step( vX, VEST_W );
          float vNeck = ( vY - VEST_NECK ) * 0.62;
          if ( vVest.z > 0.0 && vX < vNeck ) vIn = 0.0;
          vestTape = vIn * max( max( step( abs( vY - VEST_T1 ), VEST_TW ), step( abs( vY - VEST_T2 ), VEST_TW ) ), step( VEST_T2, vY ) * step( abs( vX - VEST_W * 0.62 ), VEST_TW ) );
          float vShade = 0.82 + 0.18 * smoothstep( 0.0, 0.35, dot( diffuseColor.rgb, vec3( 0.333 ) ) );
          diffuseColor.rgb = mix( diffuseColor.rgb, mix( vestColor * vShade, vec3( 0.78, 0.8, 0.8 ), vestTape ), vIn );
        }`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = mix( roughnessFactor, 0.3, vestTape );');
  };
  return m;
}
