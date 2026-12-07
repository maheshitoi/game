/**
 * Shared loader for external art assets under /assets (served from game/public/assets).
 * glTF binaries may be meshopt-compressed; textures are plain JPG/PNG/WebP.
 * Every load is cached by URL so systems can request the same asset independently.
 */
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

const BASE = `${import.meta.env.BASE_URL}assets/`;

const gltfLoader = new GLTFLoader();
gltfLoader.setMeshoptDecoder(MeshoptDecoder);
const texLoader = new THREE.TextureLoader();

const gltfCache = new Map<string, Promise<GLTF>>();
const texCache = new Map<string, Promise<THREE.Texture>>();

/** Absolute URL for a path relative to the assets folder, e.g. "cars/nightshade.glb". */
export function assetUrl(path: string): string {
  return BASE + path;
}

export function loadGLB(path: string): Promise<GLTF> {
  let p = gltfCache.get(path);
  if (!p) {
    p = gltfLoader.loadAsync(assetUrl(path));
    gltfCache.set(path, p);
  }
  return p;
}

export interface TextureOptions {
  srgb?: boolean;
  repeat?: boolean;
  anisotropy?: number;
}

/** Load a texture. Colour maps should pass srgb: true; normal/roughness/AO maps must not. */
export function loadTexture(path: string, opts: TextureOptions = {}): Promise<THREE.Texture> {
  const key = `${path}|${opts.srgb ? 1 : 0}|${opts.repeat ? 1 : 0}|${opts.anisotropy ?? 1}`;
  let p = texCache.get(key);
  if (!p) {
    p = texLoader.loadAsync(assetUrl(path)).then((t) => {
      if (opts.srgb) t.colorSpace = THREE.SRGBColorSpace;
      if (opts.repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = opts.anisotropy ?? 1;
      return t;
    });
    texCache.set(key, p);
  }
  return p;
}
