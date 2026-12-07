/**
 * Cheap fake headlight beams for night driving (no real lights):
 *  - a soft additive cone from each headlamp (view-angle faded, so it reads as haze, not a solid)
 *  - an elongated light pool on the road in front of each lamp
 * One mesh per lamp (cone + pool merged, so a smashed lamp just hides its mesh); geometry and the
 * material are shared by every car, so night traffic costs 2 small draw calls per nearby car.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const CONE_LEN = 12;
const POOL_LEN = 13;

/** Shared beam material; `uIntensity` is set once per frame from the night factor. */
export const beamUniforms = { uIntensity: { value: 0 } };

let material: THREE.ShaderMaterial | null = null;
const geoCache = new Map<string, THREE.BufferGeometry>();

function beamMaterial(): THREE.ShaderMaterial {
  if (material) return material;
  material = new THREE.ShaderMaterial({
    uniforms: beamUniforms,
    vertexShader: /* glsl */ `
      attribute float aKind;   // 0 = cone, 1 = pool
      attribute float aAlong;  // 0 at the lamp, 1 at the far end
      varying float vKind;
      varying float vAlong;
      varying vec2 vUv;
      varying float vFacing;
      void main() {
        vKind = aKind;
        vAlong = aAlong;
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4( position, 1.0 );
        vec3 n = normalize( normalMatrix * normal );
        vFacing = abs( dot( n, normalize( -mv.xyz ) ) );
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uIntensity;
      varying float vKind;
      varying float vAlong;
      varying vec2 vUv;
      varying float vFacing;
      void main() {
        float a;
        vec3 col;
        if ( vKind < 0.5 ) {
          // cone: bright near the lamp, fading out; edges seen side-on fade (fake volume)
          a = pow( 1.0 - vAlong, 1.6 ) * smoothstep( 0.0, 0.06, vAlong ) * pow( vFacing, 1.4 ) * 0.16;
          col = vec3( 1.0, 0.96, 0.86 );
        } else {
          // pool: elongated soft ellipse, brightest a few metres ahead
          vec2 p = vUv * 2.0 - 1.0;
          float lat = 1.0 - smoothstep( 0.25, 1.0, abs( p.x ) / ( 0.45 + 0.55 * vUv.y ) );
          float lon = smoothstep( 0.0, 0.18, vUv.y ) * ( 1.0 - smoothstep( 0.45, 1.0, vUv.y ) );
          a = lat * lon * 0.33;
          col = vec3( 1.0, 0.95, 0.82 );
        }
        a *= uIntensity;
        if ( a < 0.003 ) discard;
        gl_FragColor = vec4( col * a, 1.0 );
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  return material;
}

function withAttrs(g: THREE.BufferGeometry, kind: number, along: (i: number) => number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const k = new Float32Array(n).fill(kind);
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = along(i);
  g.setAttribute('aKind', new THREE.BufferAttribute(k, 1));
  g.setAttribute('aAlong', new THREE.BufferAttribute(a, 1));
  return g;
}

/**
 * Beam geometry for one lamp at `lamp` (model frame) with the road `groundY` below it.
 * `cone` false = pool only (Low quality).
 */
function beamGeometry(lamp: THREE.Vector3, groundY: number, cone: boolean, withPool: boolean): THREE.BufferGeometry {
  const key = `${lamp.x.toFixed(2)},${lamp.y.toFixed(2)},${lamp.z.toFixed(2)},${groundY.toFixed(2)},${cone},${withPool}`;
  let g = geoCache.get(key);
  if (g) return g;
  const parts: THREE.BufferGeometry[] = [];
  const uvs: THREE.BufferAttribute[] = [];
  // pool: a plane on the road from just ahead of the bumper, angled slightly outward
  const pool = new THREE.PlaneGeometry(3.6, POOL_LEN, 1, 1).rotateX(-Math.PI / 2);
  pool.translate(0, 0, POOL_LEN / 2);
  pool.rotateY(lamp.x > 0 ? 0.05 : -0.05);
  pool.translate(lamp.x * 0.8, groundY + 0.03, lamp.z + 0.6);
  // PlaneGeometry uv.y runs 0 (near, after rotation) .. 1 (far)
  const puv = pool.getAttribute('uv');
  for (let i = 0; i < puv.count; i++) puv.setY(i, 1 - puv.getY(i));
  if (withPool) {
    parts.push(withAttrs(pool, 1, () => 0));
    uvs.push(puv as THREE.BufferAttribute);
  }
  if (cone) {
    const c = new THREE.CylinderGeometry(1.9, 0.07, CONE_LEN, 14, 1, true);
    // cylinder axis is Y with the narrow end at -Y... (radiusTop at +Y): flip so the wide end is far
    c.rotateX(Math.PI / 2); // +Y -> +Z: top (wide, r=1.9) now at +Z
    c.translate(0, 0, CONE_LEN / 2);
    // aim a little down toward the road and outward
    const drop = Math.atan2(lamp.y - groundY, CONE_LEN * 0.75);
    c.rotateX(drop);
    c.rotateY(lamp.x > 0 ? 0.04 : -0.04);
    c.translate(lamp.x, lamp.y, lamp.z + 0.05);
    const pos = c.getAttribute('position');
    const along = (i: number) => Math.max(0, Math.min(1, (pos.getZ(i) - lamp.z) / CONE_LEN));
    parts.push(withAttrs(c, 0, along));
    uvs.push(new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2)); // cone: no uv needed
  }
  parts.forEach((p, i) => p.setAttribute('uv', uvs[i]));
  g = mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)))!;
  g.computeBoundingSphere();
  geoCache.set(key, g);
  return g;
}

export class HeadlightBeams {
  readonly left: THREE.Mesh;
  readonly right: THREE.Mesh;

  /** `lamp` is the left (+X) headlamp; the right one mirrors it. */
  constructor(parent: THREE.Object3D, lamp: THREE.Vector3, groundY: number, cone: boolean, pool = true) {
    const mat = beamMaterial();
    this.left = new THREE.Mesh(beamGeometry(lamp, groundY, cone, pool), mat);
    this.right = new THREE.Mesh(beamGeometry(new THREE.Vector3(-lamp.x, lamp.y, lamp.z), groundY, cone, pool), mat);
    for (const m of [this.left, this.right]) {
      m.renderOrder = 3;
      m.frustumCulled = true;
      m.castShadow = false;
      m.receiveShadow = false;
      parent.add(m);
    }
  }

  set(leftOn: boolean, rightOn: boolean): void {
    this.left.visible = leftOn;
    this.right.visible = rightOn;
  }

  dispose(): void {
    this.left.removeFromParent();
    this.right.removeFromParent();
  }
}
