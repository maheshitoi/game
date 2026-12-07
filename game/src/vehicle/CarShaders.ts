/**
 * Per-car shader extensions (onBeforeCompile patches of the stock PBR materials):
 *  - paint:  wetness (darker, glossier, beading) and dirt (grime that collects low on the body)
 *  - lamps:  per-corner broken lamps and amber turn signals
 *  - glass:  procedural spider-web cracks around up to four impact points
 * All values live in one CarSurfaceUniforms object per car; every car of a kind shares one program.
 * Positions are in the car body's model frame (+X left, +Z forward).
 */
import * as THREE from 'three';

export const MAX_CRACKS = 4;

export interface CarSurfaceUniforms {
  carWet: { value: number };
  carDirt: { value: number };
  /** lamp working factor per corner: FL, FR, RL, RR (1 = ok, 0 = smashed) */
  carLamps: { value: THREE.Vector4 };
  /** turn signal glow: x = left, y = right */
  carSignal: { value: THREE.Vector2 };
  /** x = body min y, y = body max y, z = mid z (front/rear split), w = |x| where a lamp's outer (indicator) part starts */
  carBox: { value: THREE.Vector4 };
  /** crack centres (xyz) and size (w, 0 = none) */
  carCracks: { value: THREE.Vector4[] };
}

export function makeCarUniforms(bounds: THREE.Box3, lampX: number): CarSurfaceUniforms {
  return {
    carWet: { value: 0 },
    carDirt: { value: 0 },
    carLamps: { value: new THREE.Vector4(1, 1, 1, 1) },
    carSignal: { value: new THREE.Vector2(0, 0) },
    carBox: { value: new THREE.Vector4(bounds.min.y, bounds.max.y, (bounds.min.z + bounds.max.z) / 2, lampX) },
    carCracks: { value: Array.from({ length: MAX_CRACKS }, () => new THREE.Vector4(0, 0, 0, 0)) },
  };
}

// ---- GLSL ------------------------------------------------------------------------------------------

export const CAR_VARYINGS_VERT = 'varying vec3 vCarPos;\nvarying vec3 vCarNormal;';
export const CAR_VARYINGS_ASSIGN = 'vCarPos = position;\nvCarNormal = normal;';

export const CAR_COMMON_FRAG = /* glsl */ `
uniform float carWet;
uniform float carDirt;
uniform vec4 carLamps;
uniform vec2 carSignal;
uniform vec4 carBox;
float carHash( vec3 p ) { return fract( sin( dot( p, vec3( 127.1, 311.7, 74.7 ) ) ) * 43758.5453 ); }
float carNoise( vec3 p ) {
  vec3 i = floor( p ); vec3 f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mix( carHash( i ), carHash( i + vec3( 1, 0, 0 ) ), f.x ), mix( carHash( i + vec3( 0, 1, 0 ) ), carHash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
              mix( mix( carHash( i + vec3( 0, 0, 1 ) ), carHash( i + vec3( 1, 0, 1 ) ), f.x ), mix( carHash( i + vec3( 0, 1, 1 ) ), carHash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
}
float carLampFactor() {
  bool left = vCarPos.x >= 0.0;
  bool front = vCarPos.z >= carBox.z;
  return front ? ( left ? carLamps.x : carLamps.y ) : ( left ? carLamps.z : carLamps.w );
}
float carSignalFactor() {
  return vCarPos.x >= 0.0 ? carSignal.x : carSignal.y;
}
`;

/** after map_fragment: dirt tints the albedo (more toward the sills), wet darkens it */
export const CAR_PAINT_COLOR = /* glsl */ `
  float carH = clamp( ( vCarPos.y - carBox.x ) / max( 0.01, carBox.y - carBox.x ), 0.0, 1.0 );
  float carGrime = carNoise( vCarPos * 4.0 ) * 0.65 + carNoise( vCarPos * 17.0 ) * 0.35;
  float carDirtMask = carDirt * smoothstep( 0.35, 0.75, carGrime + ( 1.0 - smoothstep( 0.0, 0.55, carH ) ) * 0.75 - 0.2 );
  carDirtMask = clamp( carDirtMask * ( 1.0 - 0.6 * carWet ) + carDirt * 0.12, 0.0, 1.0 );
  diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.30, 0.26, 0.21 ), carDirtMask * 0.8 );
  diffuseColor.rgb *= 1.0 - 0.16 * carWet;
`;

/** after roughnessmap_fragment: wet paint is glossier, with beaded droplets; dirt is matte */
export const CAR_PAINT_ROUGH = /* glsl */ `
  float carBead = smoothstep( 0.62, 0.7, carNoise( vCarPos * 38.0 ) ) * step( 0.3, abs( vCarNormal.y ) + 0.25 );
  roughnessFactor = mix( roughnessFactor, roughnessFactor * 0.45, carWet );
  roughnessFactor = mix( roughnessFactor, 0.32, carBead * carWet * 0.6 );
  roughnessFactor = mix( roughnessFactor, 0.85, carDirtMask );
`;

/** body lamp masks (traffic models): working factor per corner plus amber indicators on the outer half */
export const CAR_MASK_EMISSIVE = /* glsl */ `
  float carLampOk = carLampFactor();
  float carOuter = step( carBox.w, abs( vCarPos.x ) );
  float carSig = carSignalFactor() * carOuter;
  totalEmissiveRadiance = ( carMask.g * emissive * ( 1.0 - carSig ) + carMask.b * vec3( 1.0, 0.95, 0.85 ) * carHead * ( 1.0 - carSig ) ) * carLampOk
    + ( carMask.g + carMask.b ) * vec3( 1.0, 0.42, 0.0 ) * 7.0 * carSig * carLampOk;
  diffuseColor.rgb *= mix( 0.35, 1.0, mix( 1.0, carLampOk, max( carMask.g, carMask.b ) ) );
`;

/** separate lamp materials (hero models) */
const LAMP_EMISSIVE: Record<'lamp' | 'signal', string> = {
  lamp: `\n  totalEmissiveRadiance *= carLampFactor();\n  diffuseColor.rgb *= mix( 0.4, 1.0, carLampFactor() );`,
  signal: `\n  totalEmissiveRadiance = vec3( 1.0, 0.45, 0.02 ) * 9.0 * carSignalFactor() * carLampFactor();\n  diffuseColor.rgb *= mix( 0.4, 1.0, carLampFactor() );`,
};

export const CAR_GLASS_FRAG_COMMON = /* glsl */ `
uniform vec4 carCracks[ ${MAX_CRACKS} ];
float carCrackOne( vec4 c, vec3 p, vec3 n ) {
  if ( c.w <= 0.0 ) return 0.0;
  vec3 d = p - c.xyz;
  vec3 t1 = normalize( abs( n.y ) < 0.9 ? cross( n, vec3( 0.0, 1.0, 0.0 ) ) : cross( n, vec3( 1.0, 0.0, 0.0 ) ) );
  vec3 t2 = cross( n, t1 );
  vec2 q = vec2( dot( d, t1 ), dot( d, t2 ) );
  float r = length( q );
  float R = c.w;
  if ( r > R ) return 0.0;
  float ang = atan( q.y, q.x );
  float N = 15.0;
  float cell = floor( ( ang + 3.14159 ) * N / 6.28318 );
  float h = fract( sin( cell * 12.9898 + c.x * 7.1 ) * 43758.5 );
  float spokeA = ( cell + 0.5 + ( h - 0.5 ) * 0.7 ) * 6.28318 / N - 3.14159;
  float reach = R * ( 0.55 + 0.45 * h );
  float spoke = ( 1.0 - smoothstep( 0.0015, 0.0045, r * abs( sin( ang - spokeA ) ) ) ) * step( r, reach );
  // concentric web between the spokes
  float ringK = 9.0 / R;
  float ringV = abs( fract( r * ringK + h * 0.6 ) - 0.5 ) / ringK;
  float ring = ( 1.0 - smoothstep( 0.0015, 0.004, ringV ) ) * step( r, reach * 0.8 ) * step( 0.5, fract( h * 7.3 + floor( r * ringK ) * 0.37 ) );
  float core = 1.0 - smoothstep( 0.02, 0.06, r ); // pulverised impact point
  return clamp( max( max( spoke, ring ), core ), 0.0, 1.0 );
}
float carCrack() {
  vec3 n = normalize( vCarNormal );
  float k = 0.0;
  for ( int i = 0; i < ${MAX_CRACKS}; i++ ) k = max( k, carCrackOne( carCracks[ i ], vCarPos, n ) );
  return k;
}
`;

export const CAR_GLASS_COLOR = /* glsl */ `
  float carCr = carCrack();
  diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.78, 0.82, 0.86 ), carCr * 0.85 );
  diffuseColor.a = mix( diffuseColor.a, 0.95, carCr );
`;

// ---- patches ---------------------------------------------------------------------------------------

type Uniforms = Record<string, THREE.IUniform>;

/**
 * Declare the model-frame varyings. Call it AFTER the fragment's `#include <common>` additions: the
 * declarations go directly below `#include <common>`, i.e. above the car code that reads them
 * (GLSL needs declare-before-use; the old order compiled only where a driver was lenient).
 */
function addVaryings(shader: { vertexShader: string; fragmentShader: string }): void {
  if (!shader.vertexShader.includes('vCarPos')) {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${CAR_VARYINGS_VERT}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${CAR_VARYINGS_ASSIGN}`);
  }
  if (!shader.fragmentShader.includes('varying vec3 vCarPos;')) {
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${CAR_VARYINGS_VERT}`);
  }
}

/** Paint (wet + dirt) on a stock MeshStandard/Physical material. */
export function patchPaint(m: THREE.MeshStandardMaterial, u: CarSurfaceUniforms): void {
  const key = `car-paint-v2-${m.type}`;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u as unknown as Uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${CAR_COMMON_FRAG}`)
      .replace('#include <map_fragment>', `#include <map_fragment>\n${CAR_PAINT_COLOR}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${CAR_PAINT_ROUGH}`);
    addVaryings(shader);
  };
  m.customProgramCacheKey = () => key;
}

/** Head/tail lamp (per-corner breakage) or turn-signal material. */
export function patchLamp(m: THREE.MeshStandardMaterial, u: CarSurfaceUniforms, kind: 'lamp' | 'signal'): void {
  const key = `car-${kind}-v2-${m.type}`;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u as unknown as Uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${CAR_COMMON_FRAG}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>${LAMP_EMISSIVE[kind]}`);
    addVaryings(shader);
  };
  m.customProgramCacheKey = () => key;
}

/** Cracked glass (only applied to a car's glass once it has a crack). */
export function patchGlass(m: THREE.MeshStandardMaterial, u: CarSurfaceUniforms): void {
  const key = `car-glass-v2-${m.type}-${m.transparent ? 't' : 'o'}`;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u as unknown as Uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${CAR_GLASS_FRAG_COMMON}`)
      .replace('#include <map_fragment>', `#include <map_fragment>\n${CAR_GLASS_COLOR}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix( roughnessFactor, 0.6, carCr );');
    addVaryings(shader);
  };
  m.customProgramCacheKey = () => key;
}
