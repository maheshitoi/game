/**
 * Procedural upper-body overlays for combat, applied after the Humanoid's animation mixer has
 * posed the skeleton for the frame (the mixer rewrites bones every update, so nothing accumulates):
 *  - aim: arms raised along the aim pitch (two-handed grip), slight torso lean
 *  - punch: quick right jab
 * plus a small procedural weapon prop placed in the right hand in world space.
 *
 * Bones are found by Mixamo name; character space is +X left, +Y up, +Z forward.
 */
import * as THREE from 'three';
import type { WeaponId } from './weapons';

type Bone = 'Spine' | 'Spine2' | 'Neck' | 'Head' | 'LeftArm' | 'LeftForeArm' | 'RightArm' | 'RightForeArm' | 'RightHand' | 'LeftHand';
const BONES: Bone[] = ['Spine', 'Spine2', 'Neck', 'Head', 'LeftArm', 'LeftForeArm', 'RightArm', 'RightForeArm', 'RightHand', 'LeftHand'];

const AX = new THREE.Vector3(1, 0, 0);
const AY = new THREE.Vector3(0, 1, 0);
const AZ = new THREE.Vector3(0, 0, 1);
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _qc = new THREE.Quaternion();
const _v = new THREE.Vector3();

export class AimRig {
  private bones: Partial<Record<Bone, THREE.Object3D>> = {};
  /** inner group carrying the skinned body (Humanoid's `body`) */
  private body: THREE.Object3D;
  readonly gun = new THREE.Group();
  private pistolMesh: THREE.Object3D;
  private smgMesh: THREE.Object3D;
  /** world-space muzzle position, valid after apply() */
  readonly muzzle = new THREE.Vector3();
  readonly hand = new THREE.Vector3();

  constructor(root: THREE.Object3D, scene: THREE.Scene) {
    this.body = root.children[0] ?? root;
    root.traverse((o) => {
      const base = o.name.replace(/^mixamorig:?/, '') as Bone;
      if (BONES.includes(base) && !this.bones[base]) this.bones[base] = o;
    });
    const dark = new THREE.MeshStandardMaterial({ color: 0x1c1d21, metalness: 0.6, roughness: 0.45 });
    const grip = new THREE.MeshStandardMaterial({ color: 0x2b2420, metalness: 0.1, roughness: 0.8 });
    // pistol: slide + frame + grip (along +Z)
    const pistol = new THREE.Group();
    pistol.add(box(0.035, 0.04, 0.19, dark, 0, 0.02, 0.05));
    pistol.add(box(0.03, 0.1, 0.045, grip, 0, -0.04, -0.015, -0.25));
    // smg: receiver, barrel, mag, stock stub
    const smg = new THREE.Group();
    smg.add(box(0.045, 0.06, 0.3, dark, 0, 0.02, 0.07));
    smg.add(box(0.022, 0.022, 0.12, dark, 0, 0.03, 0.27));
    smg.add(box(0.03, 0.14, 0.04, dark, 0, -0.07, 0.1, 0.15));
    smg.add(box(0.03, 0.09, 0.04, grip, 0, -0.04, -0.03, -0.25));
    smg.add(box(0.03, 0.04, 0.14, grip, 0, 0.0, -0.13));
    this.pistolMesh = pistol;
    this.smgMesh = smg;
    this.gun.add(pistol, smg);
    this.gun.visible = false;
    this.gun.traverse((o) => ((o as THREE.Mesh).castShadow = false));
    scene.add(this.gun);
  }

  get ok(): boolean {
    return !!this.bones.RightArm && !!this.bones.LeftArm;
  }

  /**
   * @param aimK 0..1 aim blend
   * @param pitch aim pitch in radians (positive = up)
   * @param punchK 0..1 jab extension
   * @param weapon held weapon (prop)
   * @param aimDir world aim direction (for the prop orientation)
   */
  apply(aimK: number, pitch: number, punchK: number, weapon: WeaponId, aimDir: THREE.Vector3, visible: boolean): void {
    const armed = weapon !== 'fists';
    this.gun.visible = visible && armed;
    this.pistolMesh.visible = weapon === 'pistol';
    this.smgMesh.visible = weapon === 'smg';
    if (!visible) return;
    if (aimK > 0.01 || punchK > 0.01) {
      this.body.updateMatrixWorld(true);
      if (aimK > 0.01) {
        const p = THREE.MathUtils.clamp(pitch, -0.9, 0.9);
        const k = aimK;
        // raise both arms forward to the aim line; positive AX rotation pitches down
        this.rot('Spine2', AX, -p * 0.35 * k);
        this.rot('RightArm', AX, (-1.45 - p * 0.65) * k);
        this.rot('RightArm', AY, 0.4 * k);
        this.rot('RightForeArm', AX, -0.12 * k);
        if (weapon === 'smg' || weapon === 'pistol') {
          this.rot('LeftArm', AX, (-1.3 - p * 0.65) * k);
          this.rot('LeftArm', AY, -0.62 * k);
          this.rot('LeftForeArm', AY, -0.5 * k);
        }
        this.rot('Head', AX, -p * 0.4 * k);
      }
      if (punchK > 0.01) {
        this.rot('Spine2', AY, -0.35 * punchK);
        this.rot('RightArm', AX, -1.5 * punchK);
        this.rot('RightArm', AY, 0.25 * punchK);
        this.rot('LeftArm', AX, -0.6 * (1 - punchK) * 0.5);
      }
    } else if (armed) {
      // relaxed carry: forearm raised a little so the weapon points ahead/down
      this.body.updateMatrixWorld(true);
      this.rot('RightArm', AX, -0.25);
      this.rot('RightForeArm', AX, -0.6);
    }
    // weapon prop at the right hand, pointed along the aim (or along the forearm when lowered)
    const hand = this.bones.RightHand;
    if (hand && armed) {
      hand.updateWorldMatrix(true, false);
      hand.getWorldPosition(this.hand);
      const fwd = _v.set(0, 0, 1).applyQuaternion(this.body.getWorldQuaternion(_qa));
      const dir = aimK > 0.3 ? aimDir : fwd.clone().lerp(new THREE.Vector3(0, -1, 0), 0.45).normalize();
      this.gun.position.copy(this.hand).addScaledVector(dir, 0.04);
      this.gun.quaternion.setFromUnitVectors(AZ, dir);
      const len = weapon === 'smg' ? 0.34 : 0.15;
      this.muzzle.copy(this.gun.position).addScaledVector(dir, len).addScaledVector(AY, 0.025);
    }
  }

  /** Rotate a bone about an axis given in character space (same math as Humanoid.rot). */
  private rot(key: Bone, axis: THREE.Vector3, angle: number): void {
    const bone = this.bones[key];
    if (!bone || !bone.parent || Math.abs(angle) < 1e-4) return;
    bone.parent.updateWorldMatrix(true, false);
    this.body.getWorldQuaternion(_qa);
    _qb.setFromAxisAngle(axis, angle);
    _qb.premultiply(_qa).multiply(_qa.invert());
    bone.parent.getWorldQuaternion(_qc);
    _qb.multiply(_qc).premultiply(_qc.invert());
    bone.quaternion.premultiply(_qb);
  }

  dispose(): void {
    this.gun.removeFromParent();
  }
}

function box(w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number, rx = 0): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  mesh.position.set(x, y, z);
  mesh.rotation.x = rx;
  return mesh;
}
