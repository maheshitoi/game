/**
 * Realistic skinned humanoid: a SkeletonUtils clone of one of the character bodies
 * (see CharacterAssets) driven by its own AnimationMixer.
 *
 *  - locomotion: idle / walk / run blended by speed; walk and run share one normalized gait
 *    phase and their playback rate is derived from ground speed so the feet do not slide
 *    (sprint = run played faster)
 *  - air pose (mid-stride freeze), knocked-down pose (lying on the back, limbs splayed)
 *  - postures: stand / sit (benches) / cower (crouched, arms over the head), blended
 *  - idle gestures: talk (nods + hand gestures), listen, wave, phone (texting), call (phone at
 *    the ear), lookAround, window (browsing a shop window), cower
 *  - civilian variety: body (woman / man), clothing + hair + skin tints, height and build,
 *    caps / beanies, carried bags / briefcases, a phone prop shown while texting or calling
 *  - lean into fast turns
 *
 * Root origin is at the feet, facing +Z. root.children[0] is the inner body group (AimPose
 * relies on that). Call `loadCharacterAssets()` before constructing.
 */
import * as THREE from 'three';
import { cloneBody, getBodyTemplate, hasBody, instanceMaterials, type BodyModel, type BodyTemplate, type ClipName } from './CharacterAssets';

export type CharacterVariant = 'rio' | 'civilian' | 'officer' | 'mara' | 'tamsin' | 'odessa' | 'rook' | 'hale';
export type Pose = 'ground' | 'air' | 'down';
export type Gesture = 'none' | 'talk' | 'listen' | 'wave' | 'phone' | 'call' | 'lookAround' | 'window' | 'cower';
export type Posture = 'stand' | 'sit' | 'cower';
type Hat = 'none' | 'cap' | 'beanie';
type Carry = 'none' | 'bag' | 'briefcase' | 'tote';

interface Look {
  model: BodyModel;
  top: number;
  bottom: number;
  shoes: number;
  hair: number;
  /** recolour strength: top, bottom, shoes, hair */
  amount: [number, number, number, number];
  skin: number;
  height: number;
  /** horizontal build factor (1 = as modelled) */
  width?: number;
  hat?: Hat;
  hatColor?: number;
  carry?: Carry;
  carryColor?: number;
}

/** Story characters: same bodies, distinct clothing, skin tone and build. */
const LOOKS: Record<Exclude<CharacterVariant, 'civilian'>, Look> = {
  rio: { model: 'woman', top: 0x202329, bottom: 0x23272f, shoes: 0xd9d9d6, hair: 0x1a1410, amount: [1, 1, 0.9, 0.5], skin: 0xffe2cc, height: 1.03 },
  mara: { model: 'woman', top: 0x7a1f24, bottom: 0x1c1c22, shoes: 0x1a1a1a, hair: 0x3b2416, amount: [1, 1, 1, 0.7], skin: 0xffffff, height: 1.0 },
  tamsin: { model: 'woman', top: 0x5f6b45, bottom: 0x4a4038, shoes: 0x5a3a22, hair: 0xa8743c, amount: [1, 1, 1, 1], skin: 0xffe6d4, height: 0.97 },
  odessa: { model: 'woman', top: 0xc9c2b4, bottom: 0x2c3442, shoes: 0x2a2a2a, hair: 0x8a8a8a, amount: [1, 1, 1, 1], skin: 0xd9b8a0, height: 0.99 },
  // men share the (officer-derived) male body: told apart by clothing, skin, hair, build and headwear
  rook: { model: 'man', top: 0x2a2d33, bottom: 0x1d2029, shoes: 0x111111, hair: 0x1a1410, amount: [1, 1, 1, 1], skin: 0xc8a088, height: 1.12, width: 1.12, hat: 'beanie', hatColor: 0x1b1b1f },
  hale: { model: 'man', top: 0x8a7350, bottom: 0x3b3f46, shoes: 0x3a2a1e, hair: 0x9b9b9b, amount: [1, 1, 1, 1], skin: 0xffffff, height: 1.07, width: 1.2, carry: 'briefcase', carryColor: 0x3a2418 },
  // tactical gear recoloured to a dark navy police uniform
  officer: { model: 'officer', top: 0x27344a, bottom: 0, shoes: 0, hair: 0, amount: [0.9, 0, 0, 0], skin: 0xffffff, height: 1.0 },
};

// muted, realistic street palette (plus a few brighter accents)
const CIV_TOPS = [0x7a2b2b, 0x2b4a7a, 0xd8d2c4, 0x2f2f33, 0x5c7a3a, 0xa86b2c, 0x6b3a6b, 0x1e5c5c, 0x9a9a9a, 0x1b1b1f, 0xb5523b, 0x3d5a73, 0xe6e2da, 0x3a3328, 0x8c1c2c, 0x4f5d2f, 0xc4a46a, 0x26303d];
const CIV_BOTTOMS = [0x22252b, 0x3b3f4a, 0x4a3b2b, 0x1b2a40, 0x2d3a52, 0x5a5348, 0x161616, 0x6b6250, 0x2e3b5e, 0x7d7466];
const CIV_SHOES = [0x111111, 0xe8e8e8, 0x5a3a22, 0x2a2a2a, 0x8a6a4a, 0x3a2418, 0xc9c4b8];
const CIV_HAIR = [0x15100c, 0x2a1a10, 0x4a3020, 0x8a6a40, 0x111111, 0x6b4a2a, 0xb08850, 0x7a7a7a, 0x5a2a18];
const SKIN_WOMAN = [0xffffff, 0xffe8d6, 0xf2d6c4, 0xffd9bd, 0xe0c0a8, 0xc8a088];
const SKIN_MAN = [0xffffff, 0xe8c8b0, 0xc89a80, 0x9a7058, 0xf8e0d0, 0x7a5442];
const HAT_COLORS = [0x1b1b1f, 0x2b3a55, 0x7a2b2b, 0x3f4a2e, 0x8a8a86, 0xc8b89a];
const BAG_COLORS = [0x2a1d14, 0x111111, 0x5a3a22, 0x7a2b2b, 0x3a4a5a, 0xc8b89a];

function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
}

function civilianLook(seed: number): Look {
  const r = rng(seed * 2654435761);
  r();
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length) % a.length];
  const model: BodyModel = hasBody('man') && r() < 0.5 ? 'man' : 'woman';
  const man = model === 'man';
  const hatR = r();
  const carryR = r();
  return {
    model,
    top: pick(CIV_TOPS),
    bottom: pick(CIV_BOTTOMS),
    shoes: pick(CIV_SHOES),
    hair: pick(CIV_HAIR),
    // (men always recoloured: the derived male body's shirt covers areas that are skin in the texture)
    amount: [!man && r() < 0.12 ? 0 : 1, !man && r() < 0.12 ? 0 : 1, r() < 0.3 ? 0 : 1, 0.85],
    skin: man ? pick(SKIN_MAN) : pick(SKIN_WOMAN),
    height: man ? 1.04 + r() * 0.12 : 0.92 + r() * 0.11,
    width: man ? 1.08 + r() * 0.16 : 0.94 + r() * 0.12,
    hat: man ? (hatR < 0.3 ? 'cap' : hatR < 0.5 ? 'beanie' : 'none') : 'none',
    hatColor: pick(HAT_COLORS),
    carry: carryR < 0.12 ? 'bag' : carryR < 0.2 ? (man ? 'briefcase' : 'tote') : carryR < 0.26 ? 'tote' : 'none',
    carryColor: pick(BAG_COLORS),
  };
}

// ------------------------------------------------------------------ shared prop geometry

let propGeo: Record<'cap' | 'brim' | 'beanie' | 'phone' | 'bag' | 'strap' | 'briefcase' | 'handle' | 'tote', THREE.BufferGeometry> | null = null;
let phoneMat: THREE.MeshStandardMaterial | null = null;
function props() {
  if (!propGeo) {
    propGeo = {
      cap: new THREE.SphereGeometry(0.105, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.72, 1.1),
      brim: new THREE.CylinderGeometry(0.085, 0.085, 0.012, 12, 1, false).scale(1, 1, 0.9).translate(0, 0, 0.1),
      beanie: new THREE.SphereGeometry(0.108, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.56).scale(1, 0.95, 1.08),
      phone: new THREE.BoxGeometry(0.072, 0.145, 0.011),
      bag: new THREE.BoxGeometry(0.3, 0.32, 0.13).translate(0, -0.26, 0),
      strap: new THREE.TorusGeometry(0.06, 0.008, 4, 10, Math.PI).translate(0, -0.1, 0),
      briefcase: new THREE.BoxGeometry(0.42, 0.31, 0.1).translate(0, -0.2, 0),
      handle: new THREE.BoxGeometry(0.11, 0.03, 0.025).translate(0, -0.035, 0),
      tote: new THREE.BoxGeometry(0.34, 0.36, 0.08).translate(0, -0.33, 0),
    };
    phoneMat = new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.3, metalness: 0.4 });
  }
  return { g: propGeo, phoneMat: phoneMat! };
}

const AX = new THREE.Vector3(1, 0, 0);
const AY = new THREE.Vector3(0, 1, 0);
const AZ = new THREE.Vector3(0, 0, 1);
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _qc = new THREE.Quaternion();
const _m = new THREE.Matrix4();

type BoneKey =
  | 'Hips' | 'Spine' | 'Spine2' | 'Neck' | 'Head'
  | 'LeftArm' | 'LeftForeArm' | 'LeftHand' | 'RightArm' | 'RightForeArm' | 'RightHand'
  | 'LeftUpLeg' | 'LeftLeg' | 'RightUpLeg' | 'RightLeg';
const BONE_KEYS: BoneKey[] = ['Hips', 'Spine', 'Spine2', 'Neck', 'Head', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm', 'RightHand', 'LeftUpLeg', 'LeftLeg', 'RightUpLeg', 'RightLeg'];

/** Seat height (hip joint above the feet plane) when sitting on a standard 0.44 m bench. */
const SEAT_HIP = 0.56;

export class Humanoid {
  /** origin at the feet, faces +Z */
  readonly root = new THREE.Group();
  readonly variant: CharacterVariant;
  readonly model: BodyModel;
  /** inner group carrying the skinned body (lean / lying rotations live here) */
  private body = new THREE.Group();
  private skinned: THREE.Object3D;
  private meshes: THREE.Mesh[] = [];
  private mixer: THREE.AnimationMixer;
  private tpl: BodyTemplate;
  private actions: Partial<Record<ClipName | 'air', THREE.AnimationAction>> = {};
  private weights: Record<string, number> = {};
  private bones: Partial<Record<BoneKey, THREE.Object3D>> = {};
  private gaitPhase = Math.random();
  private gesture: Gesture = 'none';
  private gestureT = 0;
  private gestureW = 0;
  private posture: Posture = 'stand';
  private sitK = 0;
  private cowerK = 0;
  private downK = 0;
  private airK = 0;
  private lastYaw = 0;
  private lean = 0;
  private t = Math.random() * 10;
  private standK = 1;
  /** hip joint height above the feet in the bind pose (metres, after scaling) */
  private hipH = 0.95;
  private phone: THREE.Mesh | null = null;
  /** carried bag / briefcase (put down — hidden — while both hands are busy) */
  private carryObj: THREE.Object3D | null = null;

  constructor(variant: CharacterVariant, seed: number = Math.floor(Math.random() * 1e9)) {
    this.variant = variant;
    const look = variant === 'civilian' ? civilianLook(seed) : LOOKS[variant];
    this.tpl = getBodyTemplate(look.model);
    this.model = this.tpl.model;
    this.skinned = cloneBody(this.model);
    this.body.add(this.skinned);
    this.root.add(this.body);
    const w = look.width ?? 1;
    this.body.scale.set(look.height * w, look.height, look.height * (1 + (w - 1) * 0.7));
    const tint = instanceMaterials(this.skinned);
    tint.tintTop.value.setHex(look.top);
    tint.tintBottom.value.setHex(look.bottom);
    tint.tintShoes.value.setHex(look.shoes);
    tint.tintHair.value.setHex(look.hair);
    tint.tintAmount.value.set(...look.amount);
    tint.skinTone.value.setHex(look.skin);
    this.skinned.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) this.meshes.push(m);
      const base = o.name.replace(/^mixamorig:?/, '') as BoneKey;
      if (BONE_KEYS.includes(base) && !this.bones[base]) this.bones[base] = o;
    });

    this.mixer = new THREE.AnimationMixer(this.skinned);
    for (const [name, info] of Object.entries(this.tpl.clips)) {
      if (!info) continue;
      const a = this.mixer.clipAction(info.clip);
      a.enabled = true;
      a.setEffectiveWeight(0);
      a.play();
      this.actions[name as ClipName] = a;
      this.weights[name] = 0;
    }
    // locomotion actions are driven manually (time set from the gait phase)
    for (const k of ['walk', 'run'] as const) if (this.actions[k]) this.actions[k]!.timeScale = 0;
    // air pose: mid-stride freeze of the run clip
    const run = this.tpl.clips.run;
    if (run) {
      const air = this.mixer.clipAction(run.clip.clone());
      air.play();
      air.timeScale = 0;
      air.time = ((run.phase + 0.12) % 1) * run.clip.duration;
      air.setEffectiveWeight(0);
      this.actions.air = air;
      this.weights.air = 0;
    }
    if (this.actions.idle) {
      this.actions.idle.time = Math.random() * this.actions.idle.getClip().duration;
      this.actions.idle.timeScale = 0.9 + Math.random() * 0.2;
      this.weights.idle = 1;
      this.actions.idle.setEffectiveWeight(1);
    }
    for (const k of ['agree', 'headShake'] as const) {
      const a = this.actions[k];
      if (a) a.timeScale = 0.8;
    }
    this.mixer.update(0);
    this.root.updateMatrixWorld(true);
    const hips = this.bones.Hips;
    if (hips) this.hipH = hips.getWorldPosition(new THREE.Vector3()).y;
    if (variant === 'civilian' || look.hat || look.carry) this.addProps(look);
  }

  /** Attach an object to a bone so it sits at `local` (character space, current pose). */
  private attach(boneKey: BoneKey, obj: THREE.Object3D, pos: THREE.Vector3, yawPitch = new THREE.Euler()): void {
    const bone = this.bones[boneKey];
    if (!bone) return;
    // desired world matrix: root space (pos, rotation) with unit scale
    const want = new THREE.Matrix4().compose(
      this.root.localToWorld(pos.clone()),
      this.root.getWorldQuaternion(new THREE.Quaternion()).multiply(new THREE.Quaternion().setFromEuler(yawPitch)),
      new THREE.Vector3(1, 1, 1),
    );
    _m.copy(bone.matrixWorld).invert().multiply(want);
    _m.decompose(obj.position, obj.quaternion, obj.scale);
    bone.add(obj);
  }

  private addProps(look: Look): void {
    const { g, phoneMat } = props();
    const box = new THREE.Box3().setFromObject(this.skinned);
    const head = this.bones.Head?.getWorldPosition(new THREE.Vector3());
    const mats: THREE.Material[] = [];
    if (look.hat && look.hat !== 'none' && head) {
      const mat = new THREE.MeshStandardMaterial({ color: look.hatColor ?? 0x222222, roughness: 0.9 });
      mats.push(mat);
      const hat = new THREE.Group();
      const top = box.max.y;
      if (look.hat === 'cap') {
        hat.add(new THREE.Mesh(g.cap, mat), new THREE.Mesh(g.brim, mat));
        hat.position.set(0, -0.005, 0);
        this.attach('Head', hat, new THREE.Vector3(head.x, top - 0.085, head.z + 0.012), new THREE.Euler(-0.08, 0, 0));
      } else {
        hat.add(new THREE.Mesh(g.beanie, mat));
        this.attach('Head', hat, new THREE.Vector3(head.x, top - 0.1, head.z - 0.005), new THREE.Euler(-0.12, 0, 0));
      }
    }
    if (look.carry && look.carry !== 'none') {
      const hand = this.bones.LeftHand?.getWorldPosition(new THREE.Vector3());
      if (hand) {
        const mat = new THREE.MeshStandardMaterial({ color: look.carryColor ?? 0x2a1d14, roughness: look.carry === 'briefcase' ? 0.45 : 0.85 });
        mats.push(mat);
        const grp = new THREE.Group();
        if (look.carry === 'briefcase') grp.add(new THREE.Mesh(g.briefcase, mat), new THREE.Mesh(g.handle, mat));
        else if (look.carry === 'tote') grp.add(new THREE.Mesh(g.tote, mat), new THREE.Mesh(g.strap, mat));
        else grp.add(new THREE.Mesh(g.bag, mat), new THREE.Mesh(g.strap, mat));
        // hang beside the thigh, turned along the walking direction
        this.attach('LeftHand', grp, new THREE.Vector3(hand.x + 0.02, hand.y - 0.02, hand.z), new THREE.Euler(0, Math.PI / 2, 0));
        this.carryObj = grp;
      }
    }
    // phone prop: held in the right hand, only visible while texting / calling
    const rh = this.bones.RightHand?.getWorldPosition(new THREE.Vector3());
    if (rh) {
      const ph = new THREE.Mesh(g.phone, phoneMat);
      ph.visible = false;
      this.attach('RightHand', ph, new THREE.Vector3(rh.x, rh.y - 0.07, rh.z + 0.03), new THREE.Euler(0, 0, 0));
      this.phone = ph;
    }
    for (const m of mats) m.userData.ownedByHumanoid = true;
    this.body.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && !this.meshes.includes(mesh)) {
        mesh.castShadow = false;
        this.meshes.push(mesh);
      }
    });
  }

  /** Enable/disable shadow casting (crowd: only near characters). */
  setShadow(on: boolean): void {
    for (const m of this.meshes) m.castShadow = on;
  }

  setGesture(g: Gesture): void {
    if (g === this.gesture) return;
    this.gesture = g;
    this.gestureT = 0;
  }

  /** Stand / sit (hip joint lowered to bench height, root at the seat) / cower (crouch). */
  setPosture(p: Posture): void {
    this.posture = p;
  }

  /**
   * @param speed horizontal speed in m/s (drives idle/walk/run blend and gait rate)
   * @param pose  'ground' | 'air' | 'down'
   */
  animate(dt: number, speed: number, pose: Pose): void {
    dt = Math.min(dt, 0.25);
    this.t += dt;
    this.gestureT += dt;
    const clips = this.tpl.clips;
    const vw = clips.walk?.speed ?? 1.4;
    const vr = clips.run?.speed ?? 4;

    // ---- target weights
    const target: Record<string, number> = { idle: 0, walk: 0, run: 0, air: 0, agree: 0, headShake: 0 };
    const sp = Math.max(0, speed);
    let moving = 0;
    let runK = 0;
    if (pose === 'down') {
      target.idle = 1;
    } else if (pose === 'air') {
      target.air = 1;
    } else {
      moving = THREE.MathUtils.smoothstep(sp, 0.12, 0.7);
      runK = THREE.MathUtils.smoothstep(sp, vw * 1.15, Math.min(vr * 0.85, vw * 2.6));
      target.idle = 1 - moving;
      target.walk = moving * (1 - runK);
      target.run = moving * runK;
    }
    // talk gesture: alternate nod / head-shake clips layered over idle; listeners nod now and then
    const standing = pose === 'ground' && moving < 0.05;
    this.standK = THREE.MathUtils.damp(this.standK, standing ? 1 : 0, 6, dt);
    this.gestureW = THREE.MathUtils.damp(this.gestureW, standing && this.gesture !== 'none' ? 1 : 0, 3, dt);
    if (standing && (this.gesture === 'talk' || this.gesture === 'listen')) {
      const talk = this.gesture === 'talk';
      const which = Math.floor(this.gestureT / (talk ? 4 : 5)) % (talk ? 3 : 4);
      const k = talk && which === 1 ? 'headShake' : 'agree';
      if (this.actions[k] && (talk || which === 2)) {
        target[k] = talk ? 0.5 : 0.35;
        target.idle = 1 - target[k];
      }
    }
    const rate = pose === 'down' ? 4 : 8;
    for (const [k, a] of Object.entries(this.actions)) {
      if (!a) continue;
      const w = THREE.MathUtils.damp(this.weights[k] ?? 0, target[k] ?? 0, rate, dt);
      this.weights[k] = w;
      a.setEffectiveWeight(w);
    }
    // ---- gait phase: one normalized cycle shared by walk and run; cycle length in metres
    // blends between the two clips so foot plants match ground speed (no sliding)
    const walk = this.actions.walk;
    const run = this.actions.run;
    if (walk && run && clips.walk && clips.run) {
      const dw = vw * clips.walk.clip.duration;
      const dr = vr * clips.run.clip.duration;
      const stride = dw + (dr - dw) * runK;
      if (pose === 'ground') this.gaitPhase = (this.gaitPhase + (dt * Math.max(sp, 0.25)) / stride) % 1;
      walk.time = ((this.gaitPhase + clips.walk.phase) % 1) * clips.walk.clip.duration;
      run.time = ((this.gaitPhase + clips.run.phase) % 1) * clips.run.clip.duration;
    }
    if (this.actions.idle) this.actions.idle.timeScale = pose === 'down' ? 0 : 1;
    this.mixer.update(dt);

    // ---- body-level motion: lean into turns, postures, knocked-down lying pose
    const yaw = this.root.rotation.y;
    let dy = yaw - this.lastYaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    this.lastYaw = yaw;
    const yawRate = dt > 0 ? dy / dt : 0;
    const leanTarget = pose === 'ground' ? THREE.MathUtils.clamp(-yawRate * sp * 0.035, -0.28, 0.28) : 0;
    this.lean = THREE.MathUtils.damp(this.lean, leanTarget, 8, dt);
    this.downK = THREE.MathUtils.damp(this.downK, pose === 'down' ? 1 : 0, pose === 'down' ? 7 : 3, dt);
    this.airK = THREE.MathUtils.damp(this.airK, pose === 'air' ? 1 : 0, 10, dt);
    const ground = pose === 'ground';
    this.sitK = THREE.MathUtils.damp(this.sitK, ground && this.posture === 'sit' ? 1 : 0, 4, dt);
    this.cowerK = THREE.MathUtils.damp(this.cowerK, ground && this.posture === 'cower' ? 1 : 0, 7, dt);
    const sitDrop = Math.max(0, this.hipH - SEAT_HIP) * this.sitK;
    const cowerDrop = this.hipH * 0.42 * this.cowerK;
    this.body.rotation.set(-this.downK * Math.PI * 0.5, 0, this.lean * (1 - this.downK));
    this.body.position.set(0, this.downK * 0.13 - sitDrop - cowerDrop, -0.12 * this.cowerK);

    if (this.phone) this.phone.visible = standing && (this.gesture === 'phone' || this.gesture === 'call') && this.gestureW > 0.35;
    if (this.carryObj) this.carryObj.visible = this.cowerK < 0.3 && !((this.gesture === 'phone' || this.gesture === 'cower') && this.gestureW > 0.3);

    // ---- procedural overlays (in character space)
    const needOverlay =
      this.downK > 0.01 || this.airK > 0.01 || this.sitK > 0.01 || this.cowerK > 0.01 ||
      (this.gestureW > 0.01 && this.gesture !== 'listen');
    if (!needOverlay) return;
    this.root.updateMatrixWorld(true);
    if (this.downK > 0.01) this.poseDown(this.downK);
    if (this.sitK > 0.01) this.poseSit(this.sitK);
    if (this.cowerK > 0.01) this.poseCower(this.cowerK);
    if (this.airK > 0.01) {
      this.rot('LeftArm', AZ, 0.6 * this.airK);
      this.rot('RightArm', AZ, -0.6 * this.airK);
    }
    const g = this.gestureW * this.standK;
    if (g > 0.01) {
      const T = this.gestureT;
      switch (this.gesture) {
        case 'lookAround': {
          const yawH = Math.sin(T * 0.9) * 0.55 + Math.sin(T * 0.37) * 0.25;
          this.rot('Neck', AY, yawH * 0.4 * g);
          this.rot('Head', AY, yawH * 0.6 * g);
          break;
        }
        case 'window': {
          // browsing: slow head scan, slight bow, weight shifted
          const yawH = Math.sin(T * 0.35) * 0.35;
          this.rot('Neck', AY, yawH * 0.4 * g);
          this.rot('Head', AY, yawH * 0.5 * g);
          this.rot('Head', AX, 0.12 * g);
          this.rot('Spine', AZ, 0.05 * g);
          this.bend('LeftArm', 'LeftForeArm', 0.35 * g);
          break;
        }
        case 'phone': {
          // texting: forearms raised in front, head bowed
          this.rot('RightArm', AX, -0.3 * g);
          this.bend('RightArm', 'RightForeArm', 1.45 * g);
          this.rot('LeftArm', AX, -0.25 * g);
          this.bend('LeftArm', 'LeftForeArm', 1.3 * g);
          this.rot('Neck', AX, 0.25 * g);
          this.rot('Head', AX, 0.3 * g);
          break;
        }
        case 'call': {
          // phone held at the right ear, free hand gesturing a little
          this.rot('RightArm', AZ, -0.55 * g);
          this.rot('RightArm', AX, -0.45 * g);
          this.bend('RightArm', 'RightForeArm', 2.45 * g);
          this.rot('Head', AZ, -0.12 * g);
          this.rot('Head', AY, Math.sin(T * 0.6) * 0.25 * g);
          this.bend('LeftArm', 'LeftForeArm', (0.45 + Math.sin(T * 1.7) * 0.2) * g);
          break;
        }
        case 'talk': {
          // conversational hand gestures
          const a = Math.sin(T * 2.1) * 0.5 + Math.sin(T * 3.3) * 0.2;
          this.rot('RightArm', AX, -0.15 * g);
          this.bend('RightArm', 'RightForeArm', (0.75 + a * 0.45) * g);
          this.bend('LeftArm', 'LeftForeArm', (0.45 + Math.sin(T * 1.6 + 1) * 0.25) * g);
          this.rot('RightForeArm', AY, a * 0.3 * g);
          break;
        }
        case 'wave': {
          const w = Math.sin(T * 9) * 0.35;
          this.rot('RightArm', AZ, -2.3 * g);
          this.rot('RightArm', AX, -0.3 * g);
          this.rot('RightForeArm', AZ, (-0.5 + w) * g);
          this.rot('Head', AY, -0.2 * g);
          break;
        }
        case 'cower': {
          // arms wrapped over the head (applied on top of the crouch posture)
          this.rot('LeftArm', AX, -2.0 * g);
          this.rot('RightArm', AX, -2.0 * g);
          this.rot('LeftArm', AZ, -0.35 * g);
          this.rot('RightArm', AZ, 0.35 * g);
          this.bend('LeftArm', 'LeftForeArm', 2.0 * g);
          this.bend('RightArm', 'RightForeArm', 2.0 * g);
          this.rot('Head', AX, 0.35 * g);
          break;
        }
        default:
          break;
      }
    }
  }

  /** Sitting: thighs forward to horizontal, shins down, hands resting on the thighs. */
  private poseSit(k: number): void {
    this.rot('LeftUpLeg', AX, -1.5 * k);
    this.rot('RightUpLeg', AX, -1.5 * k);
    this.rot('LeftLeg', AX, 1.4 * k);
    this.rot('RightLeg', AX, 1.4 * k);
    this.rot('LeftUpLeg', AY, 0.1 * k);
    this.rot('RightUpLeg', AY, -0.1 * k);
    this.rot('Spine', AX, -0.08 * k);
    this.rot('LeftArm', AX, -0.35 * k);
    this.rot('RightArm', AX, -0.35 * k);
    this.bend('LeftArm', 'LeftForeArm', 0.7 * k);
    this.bend('RightArm', 'RightForeArm', 0.7 * k);
  }

  /** Cowering crouch: deep knee bend, torso folded forward, head down. */
  private poseCower(k: number): void {
    this.rot('LeftUpLeg', AX, -1.75 * k);
    this.rot('RightUpLeg', AX, -1.75 * k);
    this.rot('LeftLeg', AX, 2.15 * k);
    this.rot('RightLeg', AX, 2.15 * k);
    this.rot('LeftUpLeg', AZ, 0.15 * k);
    this.rot('RightUpLeg', AZ, -0.15 * k);
    this.rot('Spine', AX, 0.45 * k);
    this.rot('Spine2', AX, 0.25 * k);
    this.rot('Neck', AX, 0.3 * k);
  }

  /** Lying on the back after a knock-down: arms splayed, one knee drawn up, head to the side. */
  private poseDown(k: number): void {
    this.rot('LeftArm', AZ, 0.9 * k);
    this.rot('RightArm', AZ, -1.2 * k);
    this.rot('RightForeArm', AX, -0.6 * k);
    this.rot('LeftUpLeg', AX, -0.7 * k);
    this.rot('LeftLeg', AX, 1.2 * k);
    this.rot('RightUpLeg', AZ, -0.15 * k);
    this.rot('Head', AY, 0.7 * k);
  }

  /** Bend an elbow so the forearm swings forward/up, whatever the rig's bone axes are. */
  private bend(upper: BoneKey, fore: BoneKey, angle: number): void {
    const a = this.bones[upper];
    const f = this.bones[fore];
    if (!a || !f) return;
    f.updateWorldMatrix(true, false);
    const pa = a.getWorldPosition(new THREE.Vector3());
    const pf = f.getWorldPosition(new THREE.Vector3());
    // upper-arm direction in character space
    const inv = this.body.getWorldQuaternion(new THREE.Quaternion()).invert();
    const u = pf.sub(pa).applyQuaternion(inv).normalize();
    const axis = u.cross(AZ);
    if (axis.lengthSq() < 1e-6) return;
    this.rot(fore, axis.normalize(), angle);
  }

  /** Rotate a bone about an axis given in character space (+X left, +Y up, +Z forward). */
  private rot(key: BoneKey, axis: THREE.Vector3, angle: number): void {
    const bone = this.bones[key];
    if (!bone || !bone.parent || Math.abs(angle) < 1e-4) return;
    bone.parent.updateWorldMatrix(true, false);
    this.body.getWorldQuaternion(_qa);
    _qb.setFromAxisAngle(axis, angle);
    // world-space delta D = body · delta · body⁻¹ ; new local = (parent⁻¹ · D · parent) · local
    _qb.premultiply(_qa).multiply(_qa.invert());
    bone.parent.getWorldQuaternion(_qc);
    _qb.multiply(_qc).premultiply(_qc.invert());
    bone.quaternion.premultiply(_qb);
  }

  dispose(): void {
    this.root.removeFromParent();
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.skinned);
    this.skinned.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (m.isSkinnedMesh) m.skeleton.dispose();
      if (m.isMesh) {
        const mat = m.material as THREE.Material;
        // shared phone material stays; skin / hat / bag materials are per-instance
        if (mat !== phoneMat) mat.dispose();
      }
    });
  }
}
