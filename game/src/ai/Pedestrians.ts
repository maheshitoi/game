/**
 * Pedestrian crowd of skinned, animated people (see player/Humanoid).
 *
 * Behaviour (decision logic in ./PedBrain, unit tested):
 *  - walk sidewalk loops around the blocks; at block corners some cross the road on the zebra
 *    crossing — they wait at the kerb looking around until no car is within ~25 m, then walk
 *    briskly across (running if a car shows up mid-crossing) and continue on the next block
 *  - stop for small conversations (2–3 people facing each other, talking / listening in turns)
 *  - sit on kerbside benches (seat positions come from CityBuilder), browse shop windows,
 *    make phone calls, text, look around
 *  - panic: flee in a cone away from the threat along the sidewalk ring; near gunfire some
 *    cower instead; witnesses of a hit-and-run / gunfire stop after fleeing and phone the
 *    police (Game turns that into a delayed report)
 *  - get knocked down by vehicles (reported as an offence) and tumble to the ground
 *
 * Performance: humanoids are pooled; animation runs every frame only for near pedestrians,
 * at a reduced rate further away and not at all when off-screen or beyond ~80 m; only near
 * pedestrians cast shadows; three.js frustum-culls each body.
 */
import * as THREE from 'three';
import type { V3 } from '../../shared/math';
import { SIDEWALK, CURB_HEIGHT, ROAD_WIDTH, type Block, type CityLayout } from '../world/CityLayout';
import { Humanoid, type Gesture } from '../player/Humanoid';
import {
  constrainToRing, crossingClear, crossingsAtCorner, fleeHeading, groupSlots, loopPerimeter, loopPoint, loopSide,
  pickGroup, projectToLoop, shouldCower, type CrossingRoute,
} from './PedBrain';

type PedState = 'walk' | 'idle' | 'flee' | 'down' | 'wait' | 'cross' | 'goto' | 'chat' | 'sit' | 'cower' | 'call' | 'browse';

interface Chat {
  members: Ped[];
  talker: number;
  turn: number;
  timer: number;
}

export interface BenchSpot {
  x: number;
  z: number;
  /** heading a sitter faces */
  yaw: number;
}

interface Ped {
  block: Block;
  loop: V3[];
  perimeter: number;
  s: number;
  dir: 1 | -1;
  speed: number;
  state: PedState;
  timer: number;
  /** feet position */
  pos: THREE.Vector3;
  heading: number;
  phase: number;
  lateral: number;
  downVel: THREE.Vector3;
  /** accumulated tumble spin while knocked down */
  downRot: number;
  groundY: number;
  human: Humanoid;
  /** current locomotion speed (m/s) for the animation */
  moveSpeed: number;
  /** frame number when the body was last drawn by the main camera */
  seenFrame: number;
  /** animation time not yet applied (throttled updates) */
  animDt: number;
  // ---- behaviour
  /** position driven directly (crossing, fleeing, walking to a seat) instead of by the loop */
  free: boolean;
  goal: THREE.Vector3 | null;
  goalHeading: number | null;
  after: PedState;
  route: CrossingRoute | null;
  toBlock: Block | null;
  hurry: boolean;
  lastCorner: number;
  gateT: number;
  chat: Chat | null;
  bench: { idx: number; seat: number } | null;
  fleeDir: number;
  /** will phone the police about this place once safe */
  witness: V3 | null;
  wantLateral: number;
}

export interface Threat {
  pos: V3;
  vel: V3;
  /** horn / siren / crash noise radius (0 = only physical danger) */
  noise: number;
}

const ANIM_FULL = 30;
const ANIM_MAX = 80;
const SHADOW_DIST = 35;
const VISIBLE_DIST = 140;
const CROSS_CHANCE = 0.4;
const CROSS_SPEED = 1.95;
const SEAT_OFFSETS = [-0.45, 0.45];

let frame = 0;
const camPos = new THREE.Vector3(0, 0, 0);
let camFrame = -1;

const wrapAngle = (a: number) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

export class PedestrianCrowd {
  readonly peds: Ped[] = [];
  private pool: Humanoid[] = [];
  private seed = 1;
  private lastRender = -1;
  /** kerbside benches (set by Game from the city build); occupants per seat */
  private benchSpots: BenchSpot[] = [];
  private seats: (Ped | null)[][] = [];
  private vehicles: { pos: V3; vel: V3 }[] = [];
  /** called when a vehicle knocks a pedestrian down */
  onHit: ((pos: V3, byPlayer: boolean) => void) | null = null;

  constructor(private scene: THREE.Scene, private layout: CityLayout, readonly max: number) {
    // track the main camera (for animation LOD / shadow distance) without needing it passed in
    const prev = scene.onBeforeRender;
    scene.onBeforeRender = function (renderer, sc, camera, ...rest) {
      prev.call(this, renderer, sc, camera, ...rest);
      if (!(camera as THREE.Camera & { isCamera?: boolean }).isCamera || (camera as THREE.Camera).type === 'OrthographicCamera') return;
      camPos.setFromMatrixPosition(camera.matrixWorld);
      camFrame = frame;
    };
  }

  set benches(spots: BenchSpot[]) {
    this.benchSpots = spots;
    this.seats = spots.map(() => SEAT_OFFSETS.map(() => null));
  }

  get benches(): BenchSpot[] {
    return this.benchSpots;
  }

  // ------------------------------------------------------------------ population

  maintain(focus: V3, count: number): void {
    const want = Math.min(this.max, count);
    for (let i = this.peds.length - 1; i >= 0; i--) {
      const p = this.peds[i];
      const far = Math.hypot(p.pos.x - focus.x, p.pos.z - focus.z) > 170;
      if (far || i >= want || (p.state === 'down' && p.timer <= 0)) {
        this.detach(p);
        this.release(p.human);
        this.peds.splice(i, 1);
      }
    }
    let guard = 0;
    const blocks = this.layout.blocks.filter((b) => b.kind !== 'safehouse');
    while (this.peds.length < want && guard++ < 30) {
      const r = Math.random();
      // some people spawn already sitting on a bench or chatting in a group
      const sitting = this.peds.filter((p) => p.state === 'sit').length;
      const chatting = this.peds.filter((p) => p.chat).length;
      if (r < 0.15 && sitting < Math.max(1, want * 0.15) && this.spawnSitter(focus)) continue;
      const b = blocks[Math.floor(Math.random() * blocks.length)];
      const cx = (b.minX + b.maxX) / 2;
      const cz = (b.minZ + b.maxZ) / 2;
      if (Math.hypot(cx - focus.x, cz - focus.z) > 150) continue;
      const s = Math.random() * loopPerimeter(b);
      const lateral = (Math.random() - 0.5) * 1.6;
      const xz = loopPoint(b, s, lateral);
      if (Math.hypot(xz.x - focus.x, xz.z - focus.z) < 25) continue;
      const p = this.spawn(b, s, lateral);
      if (r < 0.35 && this.peds.length + 2 <= want && chatting < want * 0.3) {
        // a conversation group: 1–2 more people around this one
        const extra = Math.random() < 0.5 ? 1 : 2;
        const members = [p];
        for (let k = 0; k < extra; k++) members.push(this.spawn(b, s + (k + 1) * 0.7, lateral));
        this.formChat(members, true);
      }
    }
  }

  private spawn(b: Block, s: number, lateral: number): Ped {
    const xz = loopPoint(b, s, lateral);
    const pos = new THREE.Vector3(xz.x, CURB_HEIGHT, xz.z);
    const human = this.acquire();
    const p: Ped = {
      block: b, loop: this.layout.sidewalkLoop(b), perimeter: loopPerimeter(b), s, dir: Math.random() < 0.5 ? 1 : -1,
      speed: 1.1 + Math.random() * 0.5, state: 'walk', timer: 5 + Math.random() * 20, pos, heading: 0,
      phase: Math.random() * 6, lateral, downVel: new THREE.Vector3(), downRot: 0, groundY: pos.y,
      human, moveSpeed: 0, seenFrame: -100, animDt: 0,
      free: false, goal: null, goalHeading: null, after: 'walk', route: null, toBlock: null, hurry: false,
      lastCorner: -1, gateT: 0, chat: null, bench: null, fleeDir: 0, witness: null, wantLateral: lateral,
    };
    // initial heading along the walking direction
    const ahead = loopPoint(b, s + p.dir, lateral);
    p.heading = Math.atan2(ahead.x - xz.x, ahead.z - xz.z);
    this.peds.push(p);
    return p;
  }

  private spawnSitter(focus: V3): boolean {
    const cands: number[] = [];
    this.benchSpots.forEach((b, i) => {
      const d = Math.hypot(b.x - focus.x, b.z - focus.z);
      if (d > 30 && d < 140 && this.seats[i].some((o) => !o)) cands.push(i);
    });
    if (!cands.length) return false;
    const idx = cands[Math.floor(Math.random() * cands.length)];
    const block = this.blockAt(this.benchSpots[idx].x, this.benchSpots[idx].z);
    if (!block) return false;
    const seat = this.seats[idx].findIndex((o) => !o);
    const p = this.spawn(block, 0, 0);
    this.claimSeat(p, idx, seat);
    const sp = this.seatPos(idx, seat);
    p.pos.set(sp.x, CURB_HEIGHT, sp.z);
    p.heading = this.benchSpots[idx].yaw;
    this.sitDown(p);
    return true;
  }

  private blockAt(x: number, z: number): Block | null {
    for (const b of this.layout.blocks) if (x >= b.minX - 0.5 && x <= b.maxX + 0.5 && z >= b.minZ - 0.5 && z <= b.maxZ + 0.5) return b;
    return null;
  }

  private acquire(): Humanoid {
    let h = this.pool.pop();
    if (!h) {
      h = new Humanoid('civilian', this.seed++ * 7919);
      h.root.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          const hh = h!;
          o.onBeforeRender = () => {
            (hh.root.userData as { seen: number }).seen = frame;
          };
        }
      });
    }
    h.root.visible = true;
    h.setGesture('none');
    h.setPosture('stand');
    this.scene.add(h.root);
    return h;
  }

  private release(h: Humanoid): void {
    h.root.removeFromParent();
    if (this.pool.length < 8) this.pool.push(h);
    else h.dispose();
  }

  // ------------------------------------------------------------------ helpers

  /** Leave any group / bench (state changes are up to the caller). */
  private detach(p: Ped): void {
    if (p.chat) {
      const c = p.chat;
      p.chat = null;
      c.members = c.members.filter((m) => m !== p);
      if (c.members.length < 2) for (const m of c.members) this.resumeWalk(m);
    }
    if (p.bench) {
      this.seats[p.bench.idx][p.bench.seat] = null;
      p.bench = null;
    }
    p.human.setPosture('stand');
  }

  /** Back to walking the loop from wherever the pedestrian stands now. */
  private resumeWalk(p: Ped): void {
    if (p.chat || p.bench) this.detach(p);
    const pr = projectToLoop(p.block, p.pos);
    p.s = pr.s;
    p.lateral = pr.lateral;
    p.wantLateral = Math.max(-1.2, Math.min(1.2, pr.lateral));
    p.free = false;
    p.goal = null;
    p.route = null;
    p.hurry = false;
    p.state = 'walk';
    p.timer = 8 + Math.random() * 18;
    p.human.setGesture('none');
    p.human.setPosture('stand');
    // keep walking roughly the way the body faces
    const a = loopPoint(p.block, p.s + 1, p.lateral);
    const fx = Math.sin(p.heading);
    const fz = Math.cos(p.heading);
    p.dir = (a.x - p.pos.x) * fx + (a.z - p.pos.z) * fz >= 0 ? 1 : -1;
    p.lastCorner = Math.round(p.s / loopSide(p.block)) % 4;
  }

  private goTo(p: Ped, x: number, z: number, heading: number | null, after: PedState): void {
    p.free = true;
    p.goal = new THREE.Vector3(x, CURB_HEIGHT, z);
    p.goalHeading = heading;
    p.after = after;
    p.state = 'goto';
    p.timer = 12;
    p.human.setGesture('none');
  }

  private formChat(members: Ped[], instant: boolean): void {
    const c: Chat = { members, talker: 0, turn: 3 + Math.random() * 3, timer: 12 + Math.random() * 22 };
    const p0 = members[0];
    // stand a little toward the building side, out of the main flow
    const centre = loopPoint(p0.block, p0.s, Math.max(-1.2, Math.min(1.4, p0.lateral + 0.6)));
    const slots = groupSlots(centre, members.length, members.length === 2 ? 0.5 : 0.62, Math.random() * Math.PI * 2);
    members.forEach((m, i) => {
      if (m.chat || m.bench) this.detach(m);
      m.chat = c;
      if (instant) {
        m.free = true;
        m.pos.set(slots[i].x, CURB_HEIGHT, slots[i].z);
        m.heading = slots[i].heading;
        m.goalHeading = slots[i].heading;
        m.state = 'chat';
        m.timer = 1e9;
        m.moveSpeed = 0;
      } else this.goTo(m, slots[i].x, slots[i].z, slots[i].heading, 'chat');
    });
  }

  private seatPos(idx: number, seat: number): { x: number; z: number } {
    const b = this.benchSpots[idx];
    const o = SEAT_OFFSETS[seat];
    // seat offset along the bench (local x), hips a little behind the seat centre
    const back = -0.05;
    return { x: b.x + Math.cos(b.yaw) * o + Math.sin(b.yaw) * back, z: b.z - Math.sin(b.yaw) * o + Math.cos(b.yaw) * back };
  }

  private claimSeat(p: Ped, idx: number, seat: number): void {
    this.seats[idx][seat] = p;
    p.bench = { idx, seat };
  }

  private sitDown(p: Ped): void {
    p.state = 'sit';
    p.free = true;
    p.timer = 15 + Math.random() * 30;
    p.moveSpeed = 0;
    p.human.setPosture('sit');
    p.human.setGesture(Math.random() < 0.35 ? 'phone' : 'none');
  }

  private standUp(p: Ped): void {
    if (p.bench) {
      const b = this.benchSpots[p.bench.idx];
      // step forward off the bench before walking on
      p.pos.x += Math.sin(b.yaw) * 0.55;
      p.pos.z += Math.cos(b.yaw) * 0.55;
    }
    this.resumeWalk(p);
  }

  private startPanic(p: Ped, from: V3, gunfire: boolean, base = 3): void {
    if (p.state === 'down') return;
    if (p.state === 'cross') {
      p.hurry = true; // finish crossing at a run
      return;
    }
    if (p.chat || p.bench) this.detach(p);
    p.free = true;
    p.goal = null;
    p.route = null;
    const d = Math.hypot(p.pos.x - from.x, p.pos.z - from.z);
    if (shouldCower(d, Math.random(), gunfire)) {
      p.state = 'cower';
      p.timer = 3 + Math.random() * 4;
      p.human.setPosture('cower');
      p.human.setGesture('cower');
      return;
    }
    p.state = 'flee';
    p.timer = base + Math.random() * 2;
    p.fleeDir = fleeHeading(p.pos, from, Math.random());
    p.human.setGesture('none');
    p.human.setPosture('stand');
  }

  /** Ground height under a free-moving pedestrian (kerb on blocks, road elsewhere). */
  private groundAt(x: number, z: number, p: Ped): number {
    const on = (b: Block | null) => !!b && x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ;
    return on(p.block) || on(p.toBlock) ? CURB_HEIGHT : 0;
  }

  /** Move toward p.goal; returns true on arrival. */
  private stepToGoal(p: Ped, speed: number, dt: number): boolean {
    const g = p.goal!;
    const dx = g.x - p.pos.x;
    const dz = g.z - p.pos.z;
    const d = Math.hypot(dx, dz);
    p.moveSpeed += THREE.MathUtils.clamp(speed - p.moveSpeed, -4 * dt, 6 * dt);
    const step = Math.max(0.3, p.moveSpeed) * dt;
    if (d <= step + 0.02) {
      p.pos.x = g.x;
      p.pos.z = g.z;
      return true;
    }
    p.pos.x += (dx / d) * step;
    p.pos.z += (dz / d) * step;
    this.turnToward(p, Math.atan2(dx, dz), dt, 8);
    return false;
  }

  private turnToward(p: Ped, want: number, dt: number, rate: number): void {
    p.heading += wrapAngle(want - p.heading) * Math.min(1, dt * rate);
  }

  // ------------------------------------------------------------------ simulation

  /**
   * @param vehicles positions/velocities of every vehicle (player first if driving)
   * @param playerVehicleIndex index in `vehicles` of the player's car, or -1
   */
  update(dt: number, vehicles: { pos: V3; vel: V3 }[], playerVehicleIndex: number, threats: Threat[]): void {
    this.vehicles = vehicles;
    for (const p of this.peds) {
      if (p.state === 'down') {
        this.updateDown(p, dt);
        continue;
      }

      // vehicle hits
      let knocked = false;
      for (let i = 0; i < vehicles.length && !knocked; i++) {
        const v = vehicles[i];
        const dx = p.pos.x - v.pos.x;
        const dz = p.pos.z - v.pos.z;
        const sp = Math.hypot(v.vel.x, v.vel.z);
        if (dx * dx + dz * dz < 2.6 * 2.6 && sp > 3.5 && Math.abs(p.pos.y - v.pos.y) < 2) {
          knocked = true;
          this.knockDownPed(p, { x: v.vel.x * 0.6, y: 3 + sp * 0.1, z: v.vel.z * 0.6 });
          this.onHit?.({ x: p.pos.x, y: p.pos.y, z: p.pos.z }, i === playerVehicleIndex);
        }
      }
      if (knocked) continue;

      // threat perception
      if (p.state !== 'flee' && p.state !== 'cower') {
        for (const t of threats) {
          const dx = p.pos.x - t.pos.x;
          const dz = p.pos.z - t.pos.z;
          const d = Math.hypot(dx, dz);
          const sp = Math.hypot(t.vel.x, t.vel.z);
          const approaching = sp > 6 && (dx * t.vel.x + dz * t.vel.z) / (d * sp + 1e-6) > 0.5 && d < 10 + sp * 0.8;
          if (d < t.noise || approaching || (sp > 4 && d < 5)) {
            this.startPanic(p, t.pos, false);
            break;
          }
        }
      }

      p.timer -= dt;
      switch (p.state) {
        case 'walk':
          this.updateWalk(p, dt);
          break;
        case 'idle':
        case 'browse':
          this.updateLoopStanding(p, dt);
          if (p.timer <= 0) this.resumeWalk(p);
          break;
        case 'wait':
          this.updateWait(p, dt);
          break;
        case 'cross':
          this.updateCross(p, dt);
          break;
        case 'goto':
          this.updateGoto(p, dt);
          break;
        case 'chat':
          this.updateChat(p, dt);
          break;
        case 'sit':
          p.moveSpeed = 0;
          if (p.timer <= 0) this.standUp(p);
          break;
        case 'flee':
          this.updateFlee(p, dt);
          break;
        case 'cower':
          p.moveSpeed = 0;
          if (p.timer <= 0) {
            p.human.setPosture('stand');
            p.human.setGesture('none');
            if (p.witness) this.startCall(p);
            else this.resumeWalk(p);
          }
          break;
        case 'call':
          p.moveSpeed = 0;
          if (p.witness) this.turnToward(p, Math.atan2(p.witness.x - p.pos.x, p.witness.z - p.pos.z), dt, 3);
          if (p.timer <= 0) {
            p.witness = null;
            this.resumeWalk(p);
          }
          break;
      }
      p.pos.y = p.free ? this.groundAt(p.pos.x, p.pos.z, p) : CURB_HEIGHT;
      p.phase += dt * (3 + p.moveSpeed * 2.2);
    }
  }

  private updateDown(p: Ped, dt: number): void {
    p.timer -= dt;
    p.downVel.y -= 9.8 * dt;
    p.pos.addScaledVector(p.downVel, dt);
    // thrown off the kerb onto the road?
    const b = p.block;
    const onBlock = p.pos.x > b.minX && p.pos.x < b.maxX && p.pos.z > b.minZ && p.pos.z < b.maxZ;
    p.groundY = onBlock ? CURB_HEIGHT : 0;
    if (p.pos.y <= p.groundY) {
      p.pos.y = p.groundY;
      // ground friction: slide to a stop
      const k = Math.max(0, 1 - dt * 3.5);
      p.downVel.x *= k;
      p.downVel.z *= k;
      p.downVel.y = 0;
    } else {
      p.downRot += dt * Math.min(6, Math.hypot(p.downVel.x, p.downVel.z) * 0.6);
    }
    p.moveSpeed = 0;
  }

  /** Walk along the loop; corners may start a crossing, the timer starts an activity. */
  private updateWalk(p: Ped, dt: number): void {
    p.moveSpeed += THREE.MathUtils.clamp(p.speed - p.moveSpeed, -4 * dt, 6 * dt);
    this.advanceOnLoop(p, dt);
    // corner: maybe cross the road
    const side = loopSide(p.block);
    const k = Math.round(p.s / side);
    const corner = ((k % 4) + 4) % 4;
    if (Math.abs(p.s - k * side) < 0.5 && corner !== p.lastCorner) {
      p.lastCorner = corner;
      if (Math.random() < CROSS_CHANCE && this.beginCrossing(p, corner)) return;
    }
    if (p.timer <= 0) this.chooseActivity(p);
  }

  private advanceOnLoop(p: Ped, dt: number): void {
    const prevX = p.pos.x;
    const prevZ = p.pos.z;
    p.lateral += THREE.MathUtils.clamp(p.wantLateral - p.lateral, -dt * 1.2, dt * 1.2);
    p.s += p.dir * p.moveSpeed * dt;
    const per = p.perimeter;
    p.s = ((p.s % per) + per) % per;
    const np = loopPoint(p.block, p.s, p.lateral);
    p.pos.x = np.x;
    p.pos.z = np.z;
    if (p.moveSpeed > 0.1) this.turnToward(p, Math.atan2(np.x - prevX, np.z - prevZ), dt, 8);
  }

  /** Standing on the loop (idle gestures / window shopping), drifting to the wanted lateral offset. */
  private updateLoopStanding(p: Ped, dt: number): void {
    p.moveSpeed += THREE.MathUtils.clamp(0 - p.moveSpeed, -4 * dt, 6 * dt);
    const before = p.lateral;
    p.lateral += THREE.MathUtils.clamp(p.wantLateral - p.lateral, -dt * 0.9, dt * 0.9);
    const np = loopPoint(p.block, p.s, p.lateral);
    p.pos.x = np.x;
    p.pos.z = np.z;
    if (p.state === 'browse') {
      // face the shop window (block interior)
      const a = loopPoint(p.block, p.s, 0);
      const b = loopPoint(p.block, p.s, 1);
      this.turnToward(p, Math.atan2(b.x - a.x, b.z - a.z), dt, Math.abs(p.lateral - before) > 1e-3 ? 3 : 5);
    }
  }

  private beginCrossing(p: Ped, corner: number): boolean {
    const routes = crossingsAtCorner(p.block, corner, ROAD_WIDTH);
    const order = Math.random() < 0.5 ? [0, 1] : [1, 0];
    for (const i of order) {
      const r = routes[i];
      const to = this.blockAt(r.to.x, r.to.z);
      if (!to || to === p.block || to.kind === 'safehouse') continue;
      p.route = r;
      p.toBlock = to;
      p.free = true;
      p.state = 'wait';
      p.timer = 14;
      p.gateT = 0.4 + Math.random() * 0.6; // look first, then decide
      // step up to the kerb edge
      const ex = r.to.x - r.from.x;
      const ez = r.to.z - r.from.z;
      const el = Math.hypot(ex, ez);
      p.goal = new THREE.Vector3(r.from.x + (ex / el) * 1.3, CURB_HEIGHT, r.from.z + (ez / el) * 1.3);
      p.human.setGesture('lookAround');
      return true;
    }
    return false;
  }

  private updateWait(p: Ped, dt: number): void {
    const r = p.route!;
    if (p.goal && this.stepToGoal(p, 1.0, dt)) p.goal = null;
    if (!p.goal) {
      p.moveSpeed += THREE.MathUtils.clamp(0 - p.moveSpeed, -4 * dt, 6 * dt);
      this.turnToward(p, Math.atan2(r.to.x - r.from.x, r.to.z - r.from.z), dt, 4);
    }
    p.gateT -= dt;
    if (p.gateT <= 0 && !p.goal) {
      p.gateT = 0.3;
      if (crossingClear(r.mid, this.vehicles, 25)) {
        p.state = 'cross';
        p.goal = new THREE.Vector3(r.to.x, CURB_HEIGHT, r.to.z);
        p.human.setGesture('none');
        p.timer = 20;
        return;
      }
    }
    if (p.timer <= 0) {
      // gave up waiting: carry on along this block
      p.toBlock = null;
      this.resumeWalk(p);
    }
  }

  private updateCross(p: Ped, dt: number): void {
    const arrived = this.stepToGoal(p, p.hurry ? 4.5 : CROSS_SPEED, dt);
    if (arrived || p.timer <= 0) {
      const r = p.route!;
      p.block = p.toBlock!;
      p.loop = this.layout.sidewalkLoop(p.block);
      p.perimeter = loopPerimeter(p.block);
      p.toBlock = null;
      this.resumeWalk(p);
      p.lastCorner = r.toCorner;
    }
  }

  private updateGoto(p: Ped, dt: number): void {
    const arrived = this.stepToGoal(p, p.speed, dt);
    if (!arrived && p.timer > 0) return;
    p.goal = null;
    p.state = p.after;
    if (p.after === 'sit' && p.bench) {
      p.heading = this.benchSpots[p.bench.idx].yaw;
      const sp = this.seatPos(p.bench.idx, p.bench.seat);
      p.pos.x = sp.x;
      p.pos.z = sp.z;
      this.sitDown(p);
    } else if (p.after === 'chat') {
      p.timer = 1e9; // the group decides when it ends
    } else this.resumeWalk(p);
  }

  private updateChat(p: Ped, dt: number): void {
    p.moveSpeed += THREE.MathUtils.clamp(0 - p.moveSpeed, -4 * dt, 6 * dt);
    const c = p.chat;
    if (!c) {
      this.resumeWalk(p);
      return;
    }
    if (p.goalHeading !== null) this.turnToward(p, p.goalHeading, dt, 4);
    // the first member runs the group clock
    if (c.members[0] !== p) return;
    c.timer -= dt;
    c.turn -= dt;
    if (c.turn <= 0) {
      c.turn = 3 + Math.random() * 4;
      c.talker = (c.talker + 1 + Math.floor(Math.random() * (c.members.length - 1))) % c.members.length;
    }
    const ready = c.members.every((m) => m.state === 'chat');
    c.members.forEach((m, i) => m.state === 'chat' && m.human.setGesture(ready && i === c.talker ? 'talk' : 'listen'));
    if (c.timer <= 0) for (const m of [...c.members]) this.resumeWalk(m);
  }

  private updateFlee(p: Ped, dt: number): void {
    p.moveSpeed += THREE.MathUtils.clamp(4.8 - p.moveSpeed, -4 * dt, 8 * dt);
    const step = p.moveSpeed * dt;
    const wantX = p.pos.x + Math.sin(p.fleeDir) * step;
    const wantZ = p.pos.z + Math.cos(p.fleeDir) * step;
    const c = constrainToRing(p.block, { x: wantX, z: wantZ }, SIDEWALK);
    const mx = c.x - p.pos.x;
    const mz = c.z - p.pos.z;
    const moved = Math.hypot(mx, mz);
    if (moved < step * 0.6) {
      // blocked by the building line / kerb: slide along it, keeping the "away" component
      const t = projectToLoop(p.block, p.pos);
      const a = loopPoint(p.block, t.s - 1, t.lateral);
      const b = loopPoint(p.block, t.s + 1, t.lateral);
      const tx = b.x - a.x;
      const tz = b.z - a.z;
      const along = Math.sin(p.fleeDir) * tx + Math.cos(p.fleeDir) * tz >= 0 ? 1 : -1;
      p.fleeDir = Math.atan2(tx * along, tz * along);
    }
    p.pos.x = c.x;
    p.pos.z = c.z;
    if (moved > 1e-4) this.turnToward(p, Math.atan2(mx, mz), dt, 10);
    if (p.timer <= 0) {
      if (p.witness) this.startCall(p);
      else this.resumeWalk(p);
    }
  }

  private startCall(p: Ped): void {
    p.state = 'call';
    p.free = true;
    p.timer = 5 + Math.random() * 3;
    p.human.setPosture('stand');
    p.human.setGesture('call');
  }

  /** Walk timer ran out: pick something to do. */
  private chooseActivity(p: Ped): void {
    const r = Math.random();
    if (r < 0.28) {
      // chat with nearby walkers on the same block
      const cands = this.peds.map((o) => ({ x: o.pos.x, z: o.pos.z, free: o !== p && o.state === 'walk' && o.block === p.block && !o.chat }));
      const self = this.peds.indexOf(p);
      cands[self].free = true;
      const g = pickGroup(self, cands, Math.random() < 0.5 ? 2 : 3, 9);
      if (g.length >= 2) {
        this.formChat(g.map((i) => this.peds[i]), false);
        return;
      }
    }
    if (r < 0.5 && this.trySit(p)) return;
    if (r < 0.68 && p.block.kind === 'buildings') {
      p.state = 'browse';
      p.wantLateral = 1.75;
      p.timer = 4 + Math.random() * 7;
      p.human.setGesture('window');
      return;
    }
    p.state = 'idle';
    p.timer = 3 + Math.random() * 7;
    const g: Gesture[] = ['call', 'phone', 'lookAround', 'call', 'phone', 'none'];
    p.human.setGesture(g[Math.floor(Math.random() * g.length)]);
  }

  private trySit(p: Ped): boolean {
    let best = -1;
    let bd = 14;
    this.benchSpots.forEach((b, i) => {
      const d = Math.hypot(b.x - p.pos.x, b.z - p.pos.z);
      if (d < bd && this.seats[i].some((o) => !o) && this.blockAt(b.x, b.z) === p.block) {
        bd = d;
        best = i;
      }
    });
    if (best < 0) return false;
    const seat = this.seats[best].findIndex((o) => !o);
    this.claimSeat(p, best, seat);
    const sp = this.seatPos(best, seat);
    const b = this.benchSpots[best];
    // walk to the spot just in front of the seat, then turn and sit
    this.goTo(p, sp.x + Math.sin(b.yaw) * 0.5, sp.z + Math.cos(b.yaw) * 0.5, b.yaw, 'sit');
    return true;
  }

  // ------------------------------------------------------------------ rendering

  /** Pose and animate the bodies. Call once per rendered frame. */
  render(): void {
    const now = performance.now();
    const dt = this.lastRender < 0 ? 0.016 : Math.min(0.1, (now - this.lastRender) / 1000);
    this.lastRender = now;
    frame++;
    const haveCam = camFrame >= 0;
    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i];
      const h = p.human;
      const r = h.root;
      r.position.copy(p.pos);
      r.rotation.y = p.heading + (p.state === 'down' ? p.downRot : 0);
      const d = haveCam ? camPos.distanceTo(p.pos) : 0;
      r.visible = d < VISIBLE_DIST;
      h.setShadow(d < SHADOW_DIST);
      const seen = ((r.userData as { seen?: number }).seen ?? -100) >= frame - 3 || d < 8;
      p.animDt += dt;
      if (!r.visible || !seen || d > ANIM_MAX) {
        p.animDt = Math.min(p.animDt, 0.5);
        continue;
      }
      // stagger reduced-rate updates across the crowd
      const every = d < ANIM_FULL ? 1 : d < 55 ? 2 : 3;
      if ((frame + i) % every !== 0) continue;
      h.animate(p.animDt, p.moveSpeed, p.state === 'down' ? 'down' : 'ground');
      p.animDt = 0;
    }
  }

  // ------------------------------------------------------------------ external API

  private knockDownPed(p: Ped, impulse: V3): void {
    this.detach(p);
    p.free = true;
    p.goal = null;
    p.route = null;
    p.witness = null;
    p.state = 'down';
    p.timer = 8;
    p.groundY = p.pos.y;
    p.downVel.set(impulse.x, impulse.y, impulse.z);
    // fall away from the impact: lie with the head pointing along the throw
    p.heading = Math.atan2(impulse.x, impulse.z) + Math.PI;
    p.downRot = 0;
    p.human.setGesture('none');
    p.human.setPosture('stand');
  }

  /** Knock pedestrian `index` down with an impulse (m/s) — used by combat (shots, punches). */
  knockDown(index: number, impulse: V3): void {
    const p = this.peds[index];
    if (!p || p.state === 'down') return;
    this.knockDownPed(p, impulse);
  }

  /** Everyone within `radius` of `pos` panics (gunfire / fight): flee in a cone or cower. One witness phones it in. */
  panicAt(pos: V3, radius: number): void {
    for (const p of this.peds) {
      if (p.state === 'down' || p.state === 'flee' || p.state === 'cower') continue;
      if (Math.hypot(p.pos.x - pos.x, p.pos.z - pos.z) > radius) continue;
      this.startPanic(p, pos, true, 4);
    }
    this.witnessCall(pos, Math.max(20, radius * 1.2), 1);
  }

  /**
   * Witnesses of an incident at `pos`: up to `max` nearest standing people within `radius`
   * get away first, then stop and phone the police. Returns whether anyone saw it.
   */
  witnessCall(pos: V3, radius: number, max = 2): boolean {
    const near = this.peds
      .filter((p) => p.state !== 'down' && Math.hypot(p.pos.x - pos.x, p.pos.z - pos.z) < radius)
      .sort((a, b) => Math.hypot(a.pos.x - pos.x, a.pos.z - pos.z) - Math.hypot(b.pos.x - pos.x, b.pos.z - pos.z));
    if (!near.length) return false;
    const callers = this.peds.filter((p) => p.witness).length;
    for (const p of near.slice(0, Math.max(0, max - callers))) {
      p.witness = { x: pos.x, y: pos.y, z: pos.z };
      if (p.state !== 'flee' && p.state !== 'cower' && p.state !== 'cross') this.startPanic(p, pos, false, 2);
    }
    return true;
  }

  /** Index of the nearest standing pedestrian within maxDist (horizontal), or -1. */
  nearest(pos: V3, maxDist: number): number {
    let best = -1;
    let bd = maxDist;
    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i];
      if (p.state === 'down') continue;
      const d = Math.hypot(p.pos.x - pos.x, p.pos.z - pos.z);
      if (d <= bd) {
        bd = d;
        best = i;
      }
    }
    return best;
  }

  /** Obstacles for traffic look-ahead. */
  obstacles(): { pos: V3; radius: number }[] {
    return this.peds.filter((p) => p.state !== 'down').map((p) => ({ pos: p.pos, radius: 0.4 }));
  }
}
