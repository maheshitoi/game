/**
 * Game: owns the renderer, physics world and every gameplay system, runs the fixed-step
 * simulation (60 Hz) with interpolated rendering, and implements the MissionContext.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { createWorld, FIXED_DT } from '../../shared/physics';
import { NIGHTSHADE_R, applyUpgrades } from '../../shared/vehicle/VehicleConfig';
import { NEUTRAL_INPUT, HOLD_INPUT } from '../../shared/vehicle/VehiclePhysics';
import { type V3, rotate, v3, headingOf } from '../../shared/math';
import { PAINT_COLORS, UPGRADE_OFFERS, repairCost, MISSION_REWARDS } from '../../shared/economy';
import { Input, type InputState } from './Input';
import { SaveSystem, type SaveData } from './SaveSystem';
import { loadSettings, saveSettings, QUALITY_PROFILES, guessQuality, adaptQuality, safeStorage, type Settings, type QualityLevel } from './Settings';
import { CityLayout } from '../world/CityLayout';
import { buildCity } from '../world/CityBuilder';
import { Environment } from '../world/Environment';
import { PlayerCharacter } from '../player/PlayerCharacter';
import { CameraRig, type Shot } from '../player/CameraRig';
import { Car } from '../vehicle/Car';
import { loadCarAssets } from '../vehicle/CarAssets';
import { TrafficSystem } from '../ai/Traffic';
import { PoliceSystem, type PlayerTarget } from '../ai/Police';
import { PedestrianCrowd, type Threat } from '../ai/Pedestrians';
import { AudioSystem } from '../audio/AudioSystem';
import { Particles } from '../fx/Particles';
import { Hud, type MapBlip } from '../ui/Hud';
import { Menus, type MenuActions } from '../ui/Menus';
import { TouchControls } from '../ui/TouchControls';
import { ApiClient, uuid } from '../net/ApiClient';
import { MissionRunner, type MissionResult } from '../mission/MissionRunner';
import type { MissionContext, CheckpointSpec, LocationId, DialogueLine, CutsceneShot, MissionAction } from '../mission/MissionTypes';
import type { MissionDef, NpcId } from '../mission/MissionTypes';
import { STORY, nextStoryIndex, isUnlocked } from '../mission/missions/index';
import { RivalRacer } from '../ai/Rival';
import { Humanoid, type CharacterVariant, type Gesture } from '../player/Humanoid';
import { RAPIER, Group, groups } from '../../shared/physics';
import type { StoryInfo } from '../ui/Menus';
import { CarjackVictims, pickEnterTarget, theftOutcome, enterVerb, doorPoint, yawOf, JACK_TIME, type EnterCandidate, type EnterKind } from '../vehicle/Carjack'; // vehicles-any
import { Phone, deliverySpots, odessaHint, type PhoneHooks, type CallResult, type ContactId } from '../ui/Phone'; // [phone-map hook]
import { MapScreen, type MapFrame } from '../ui/MapScreen'; // [phone-map hook]
import { WeaponSystem } from '../combat/WeaponSystem'; // [combat hook]

type GameState = 'menu' | 'playing' | 'paused' | 'garage' | 'result';

/** vehicles-any: HUD names for cars the player can take */
const CAR_LABEL: Partial<Record<string, string>> = { sedan: 'sedan', hatch: 'hatchback', suv: 'SUV', pickup: 'pickup', taxi: 'taxi', police: 'police cruiser', racer: 'car' };

const FAIL_TEXT: Record<string, string> = {
  vehicle_destroyed: 'The Nightshade is wrecked.',
  busted: 'Hale\'s unit boxed you in. Busted.',
  time_up: 'Out of time. The ledger is gone.',
  abandoned: 'Mission abandoned.',
  wasted: 'Rio was taken out.',
  race_lost: 'Rook crossed the line first. The Saints keep their roads closed.',
};

const ITEM_TEXT: Record<string, string> = {
  ledger_case: 'Ledger case collected',
  trace_burned: 'Trace burned – relays dark',
};

export class Game implements MissionContext {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1500);
  private composer: EffectComposer | null = null;
  private world!: RAPIER_NS.World;
  private layout = new CityLayout();
  private input: Input;
  private settings: Settings;
  private quality: QualityLevel;
  private env!: Environment;
  private player!: PlayerCharacter;
  private rig!: CameraRig;
  /** the Nightshade R: the player's own car and the mission car */
  private car!: Car;
  /** vehicles-any: the car the player is in, or last used (this.car unless they took another) */
  private vehicle!: Car;
  /** vehicles-any: drivers pulled out of carjacked cars */
  private carjack!: CarjackVictims;
  /** vehicles-any: player is at a door pulling the driver out; enters when t <= 0 */
  private pendingJack: { car: Car; t: number } | null = null;
  /** vehicles-any: non-Nightshade cars whose destruction was already handled */
  private wrecked = new WeakSet<Car>();
  /** vehicles-any: cars the player already took (re-entering them is not a new theft) */
  private takenCars = new WeakSet<Car>();
  private traffic!: TrafficSystem;
  private police!: PoliceSystem;
  private peds!: PedestrianCrowd;
  private particles!: Particles;
  private audio = new AudioSystem();
  private hud: Hud;
  private menus: Menus;
  private touch: TouchControls;
  private saves = new SaveSystem(safeStorage());
  private api = new ApiClient();
  private runner: MissionRunner | null = null;
  private runId = '';
  private mission: MissionDef | null = null;
  private rival!: RivalRacer;
  private npcs: Humanoid[] = [];
  /** [combat hook] on-foot weapons, police return fire */
  private weapons!: WeaponSystem;

  private state: GameState = 'menu';
  private driving = false;
  private acc = 0;
  private last = performance.now();
  private maintainTimer = 0;
  private dialogueQueue: DialogueLine[] = [];
  private dialogueTimer = 0;
  private cutsceneActive = false;
  private objectiveTarget: V3 | null = null;
  private routeTimer = 0;
  private route: V3[] = [];
  private beacon!: THREE.Mesh;
  private pendingReport = -1;
  private crashThreats: { pos: V3; t: number }[] = [];
  private respawnTimer = -1;
  private fpsAcc = { frames: 0, time: 0, fps: 60, ms: 16 };
  private autoQuality = { time: 0, frames: 0, sum: 0, done: false };
  private serverUp = false;
  private destroyedHandled = false;
  private hornCooldown = 0;
  private frameCount = 0;
  // [phone-map hook] phone, full-screen map and the player's own GPS waypoint
  private phone!: Phone;
  private mapScreen!: MapScreen;
  private waypoint: V3 | null = null;
  private overlayKey = '';

  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    this.settings = loadSettings();
    const isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
    this.quality = this.settings.quality === 'auto' ? guessQuality(isTouch, navigator.hardwareConcurrency ?? 4) : this.settings.quality;
    const profile = QUALITY_PROFILES[this.quality];
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: profile.antialias, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.input = new Input(canvas);
    this.hud = new Hud(uiRoot, this.layout);
    this.touch = new TouchControls(uiRoot);
    this.menus = new Menus(uiRoot, this.menuActions());
    this.menus.setSettings(this.settings);
    this.initPhoneMap(uiRoot); // [phone-map hook]
    const wantTouch = this.settings.touchControls === 'on' || (this.settings.touchControls === 'auto' && isTouch);
    if (wantTouch) this.input.touch = this.touch;
    window.addEventListener('resize', () => this.resize());
    canvas.addEventListener('click', () => {
      this.audio.unlock();
      if (this.state === 'playing') this.input.requestPointerLock();
    });
    window.addEventListener('pointerdown', () => this.audio.unlock(), { once: true });
    window.addEventListener('keydown', () => this.audio.unlock(), { once: true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.state === 'playing') this.pause();
    });
  }

  /** Build the world. Reports progress 0..1. */
  async init(progress: (p: number) => void): Promise<void> {
    this.world = createWorld();
    progress(0.2);
    const maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    const cityAssets = await (await import('../world/CityAssets')).loadCityAssets(this.renderer, maxAniso);
    const city = buildCity(this.layout, this.world, maxAniso, cityAssets);
    this.scene.add(city.root);
    progress(0.55);
    const profile = QUALITY_PROFILES[this.quality];
    this.env = new Environment(this.scene, city.lampHeads, profile, this.renderer, cityAssets);
    this.env.attachAudio(this.audio); // [time-weather hook] rain hiss + thunder
    this.particles = new Particles(this.scene, profile.particles);
    await loadCarAssets();
    const L = this.layout.locations;
    await (await import('../player/CharacterAssets')).loadCharacterAssets();
    this.player = new PlayerCharacter(this.world, this.scene, L.cellarSpawn, L.cellarSpawnYaw);
    this.rig = new CameraRig(this.camera, this.world);
    this.car = new Car(this.world, this.scene, NIGHTSHADE_R, 'supercar', PAINT_COLORS[0].hex, 'player', L.cellarCar, L.cellarCarYaw, true);
    this.vehicle = this.car; // vehicles-any
    this.carjack = new CarjackVictims(this.scene, (v) => new Humanoid(v), (x, z) => Math.min(1.5, this.groundY(x, z)));
    this.traffic = new TrafficSystem(this.world, this.scene, this.layout, profile.trafficCars);
    // vehicles-any: kerbside parked cars (stealable); none near mission locations
    this.traffic.parkedTarget = Math.floor(profile.trafficCars / 3);
    this.traffic.noParkZones = Object.values(this.layout.locations).filter((p): p is V3 => typeof p === 'object' && p !== null && 'x' in p);
    this.traffic.onHorn = (p) => {
      const pp = this.focus();
      if (Math.hypot(p.x - pp.x, p.z - pp.z) < 40) this.audio.horn(0.05);
    };
    this.police = new PoliceSystem(this.world, this.scene, this.layout);
    this.police.onEvent = (e) => this.onHeatEvent(e);
    this.peds = new PedestrianCrowd(this.scene, this.layout, 24);
    this.peds.onHit = (pos, byPlayer) => this.onPedestrianHit(pos, byPlayer);
    this.peds.benches = city.benches; // living crowd: people sit on the kerbside benches
    this.rival = new RivalRacer(this.world, this.scene);
    // [combat hook] weapons + police return fire
    this.weapons = new WeaponSystem({
      world: this.world, scene: this.scene, camera: this.camera, rig: this.rig, particles: this.particles, audio: this.audio,
      hudRoot: this.hud.root, player: this.player, peds: this.peds, police: this.police,
      cars: () => [this.car, ...this.traffic.cars, ...this.police.cars, ...(this.rival.car ? [this.rival.car] : [])],
      reportOffence: (h, r) => this.reportOffence(h, r),
      addThreat: (pos, t) => this.crashThreats.push({ pos, t }),
      groundY: (x, z) => this.groundY(x, z),
      quality: () => this.quality,
    });
    this.player.afterAnimate = () => this.weapons.poseAfterAnimate();
    this.beacon = new THREE.Mesh(
      new THREE.CylinderGeometry(2.2, 2.2, 60, 24, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xffd34d, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    this.beacon.visible = false;
    this.scene.add(this.beacon);
    progress(0.8);
    this.applyProfile();
    this.resize();
    // Warm up: settle the car on its suspension and compile shaders.
    for (let i = 0; i < 60; i++) this.stepPhysics();
    this.rig.update(0.016, this.player.model.root.position, 0, 0, false);
    this.renderer.compile(this.scene, this.camera);
    progress(1);
    this.serverUp = await this.api.health();
    const save = this.saves.load();
    if (save?.online) this.api.token = save.online.token;
    this.showMainMenu();
    requestAnimationFrame((t) => this.frame(t));
  }

  // ------------------------------------------------------------------ menus / flow

  private menuActions(): MenuActions {
    return {
      newGame: () => {
        this.saves.startNew();
        this.startSession(STORY[0]);
      },
      continueGame: () => {
        if (!this.saves.load()) return;
        this.startSession(STORY[nextStoryIndex((id) => this.isCompleted(id))] ?? null);
      },
      playMission: (id) => {
        if (!this.saves.data && !this.saves.load()) return;
        const i = STORY.findIndex((m) => m.id === id);
        if (i < 0 || !isUnlocked(i, (mid) => this.isCompleted(mid))) return;
        this.startSession(STORY[i]);
      },
      nextMission: () => {
        if (!this.saves.data && !this.saves.load()) return;
        this.startSession(STORY[nextStoryIndex((id) => this.isCompleted(id))] ?? null);
      },
      freeRoam: () => {
        if (!this.saves.data && !this.saves.load()) this.saves.startNew();
        this.runner = null;
        this.startSession(null);
      },
      resume: () => this.resume(),
      restartCheckpoint: () => {
        if (!this.runner) return;
        this.menus.close();
        this.state = 'playing';
        this.runner.retryFromCheckpoint();
        this.input.requestPointerLock();
      },
      quitToMenu: () => {
        this.clearMissionActors();
        this.persistCar();
        this.saves.save();
        this.runner = null;
        this.showMainMenu();
      },
      openMultiplayer: () => {
        window.location.href = './mp.html';
      },
      applySettings: (s) => {
        const qualityChanged = s.quality !== this.settings.quality;
        this.settings = s;
        saveSettings(s);
        if (qualityChanged) {
          this.quality = s.quality === 'auto' ? this.quality : s.quality;
          this.autoQuality = { time: 0, frames: 0, sum: 0, done: s.quality !== 'auto' };
          this.applyProfile();
        }
        this.applySettingsRuntime();
      },
      login: async (u, p, register) => {
        try {
          const player = register ? await this.api.register(u, p) : await this.api.login(u, p);
          const d = this.saves.data ?? this.saves.load() ?? this.saves.startNew();
          d.online = { username: player.username, token: this.api.token! };
          this.saves.save();
          void this.flushSync();
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      },
      logout: () => {
        this.api.token = null;
        if (this.saves.data) {
          this.saves.data.online = null;
          this.saves.save();
        }
      },
      repairCar: () => {
        const d = this.saves.data!;
        const cost = repairCost(this.car.physics.health, this.car.physics.config.maxHealth);
        if (this.saves.spend(cost)) {
          this.car.physics.repair();
          this.persistCar();
          this.hud.toast(`Repaired for $${cost}`);
        }
        this.menus.showGarage(d, this.car.physics.config.maxHealth);
      },
      paintCar: (id) => {
        const d = this.saves.data!;
        const c = PAINT_COLORS.find((p) => p.id === id);
        if (c && this.saves.spend(400)) {
          d.car.paint = id;
          this.car.visual.setColor(c.hex);
          this.saves.save();
        }
        this.menus.showGarage(d, this.car.physics.config.maxHealth);
      },
      buyUpgrade: (kind) => {
        const d = this.saves.data!;
        const offer = UPGRADE_OFFERS.find((o) => o.kind === kind)!;
        const stage = d.car.upgrades[kind];
        if (stage < offer.prices.length && d.reputation >= offer.minRep[stage] && this.saves.spend(offer.prices[stage])) {
          d.car.upgrades[kind] = stage + 1;
          this.applyCarConfig();
          this.saves.save();
          this.audio.chime();
        }
        this.menus.showGarage(d, this.car.physics.config.maxHealth);
      },
      closeGarage: () => this.resume(),
      uiSound: () => this.audio.blip(660, 0.05, 0.05),
    };
  }

  private showMainMenu(): void {
    this.state = 'menu';
    this.input.releasePointerLock();
    this.hud.show(false);
    this.touch.setVisible(false);
    this.hud.setCinematic(false);
    this.hud.clearSubtitle();
    this.police.clearAll();
    // attract mode camera: slow orbit over the district
    this.rig.playShots([
      { from: new THREE.Vector3(-260, 120, 200), to: new THREE.Vector3(200, 140, 180), lookFrom: new THREE.Vector3(0, 20, 0), lookTo: new THREE.Vector3(-40, 10, -60), duration: 40, fov: 50 },
    ]);
    this.menus.showMain(this.saves.data ?? this.saves.load(), this.saves.data?.online?.username ?? null, this.serverUp, this.storyInfo());
  }

  private isCompleted(id: string): boolean {
    return !!this.saves.data?.missions[id]?.completed;
  }

  private storyInfo(): StoryInfo {
    const done = (id: string) => this.isCompleted(id);
    const missions = STORY.map((m, i) => ({
      id: m.id, name: m.name, chapter: m.chapter, tagline: m.tagline,
      unlocked: isUnlocked(i, done), completed: done(m.id), bestTimeMs: this.saves.data?.missions[m.id]?.bestTimeMs ?? null,
    }));
    return { next: missions[nextStoryIndex(done)] ?? null, missions };
  }

  /** Remove the rival racer and story characters placed by missions. */
  private clearMissionActors(): void {
    this.rival?.remove();
    this.clearNpcs();
  }

  private clearNpcs(): void {
    for (const n of this.npcs) {
      this.scene.remove(n.root);
      n.dispose();
    }
    this.npcs = [];
  }

  private spawnNpc(id: NpcId, at: LocationId, offset: V3 = v3(), gesture?: Gesture): void {
    const base = this.location(at);
    const x = base.x + offset.x;
    const z = base.z + offset.z;
    const h = new Humanoid(id as CharacterVariant);
    h.root.position.set(x, this.groundY(x, z), z);
    // face the meeting point (where the player's car pulls up)
    if (offset.x || offset.z) h.root.rotation.y = Math.atan2(base.x - x, base.z - z);
    if (gesture) h.setGesture(gesture);
    this.scene.add(h.root);
    this.npcs.push(h);
  }

  /** Height of the static ground (road, kerb, dock) under a point. */
  private groundY(x: number, z: number): number {
    const hit = this.world.castRay(new RAPIER.Ray({ x, y: 30, z }, { x: 0, y: -1, z: 0 }), 60, true, undefined, groups(Group.SIGHT_RAY, Group.STATIC));
    return hit ? 30 - hit.timeOfImpact : 0;
  }

  private locationYaw(id: LocationId): number {
    const L = this.layout.locations as unknown as Record<string, number>;
    return L[`${id}Yaw`] ?? this.layout.locations.cellarCarYaw;
  }

  private startSession(mission: MissionDef | null): void {
    const d = this.saves.data!;
    this.clearMissionActors();
    this.mission = mission;
    this.menus.close();
    this.hud.show(true);
    this.touch.setVisible(!!this.input.touch);
    this.police.clearAll();
    this.traffic.clear(); // also disposes any stolen car
    this.vehicle = this.car; // vehicles-any
    this.pendingJack = null;
    this.carjack.clear();
    const L = this.layout.locations;
    this.exitVehicleImmediate(L.cellarSpawn, L.cellarSpawnYaw);
    this.car.teleport(L.cellarCar, L.cellarCarYaw);
    this.car.physics.health = Math.max(1, Math.min(d.car.health, NIGHTSHADE_R.maxHealth));
    this.car.physics.destroyed = false;
    this.car.physics.nitro = 1;
    this.applyCarConfig();
    this.car.visual.setColor((PAINT_COLORS.find((p) => p.id === d.car.paint) ?? PAINT_COLORS[0]).hex);
    this.rig.mode = 'foot';
    this.rig.yaw = L.cellarSpawnYaw;
    this.state = 'playing';
    this.destroyedHandled = false;
    this.respawnTimer = -1;
    this.updateWallet();
    this.weapons.reset(); // [combat hook]
    if (mission) {
      this.runner = new MissionRunner(mission, this);
      this.runner.onFinished = (r) => this.onMissionFinished(r);
      this.runId = uuid();
      this.saves.recordAttempt(mission.id);
      this.hud.setObjective(mission.name.toUpperCase(), '');
      this.hud.banner(`${mission.chapter} · ${mission.name}`, 'good');
      this.runner.start();
    } else {
      this.runner = null;
      this.hud.setObjective('FREE ROAM', 'Explore Harrow Point. Visit The Cellar (E) to upgrade.');
      this.objectiveTarget = null;
      this.hud.setTimer(null);
    }
    this.input.requestPointerLock();
    void this.flushSync();
  }

  private pause(): void {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.input.releasePointerLock();
    this.audio.update(0, { driving: false, rpm: 0, redline: 1, throttle: 0, slip: 0, speed: 0, nitro: false, sirenDistance: Infinity, sirenPan: 0, heat: 0, paused: true });
    this.menus.showPause(!!this.runner && this.runner.status === 'running');
  }

  private resume(): void {
    this.menus.close();
    this.state = 'playing';
    this.last = performance.now();
    this.input.requestPointerLock();
    this.updateWallet();
  }

  // ------------------------------------------------------------------ main loop

  private frame(now: number): void {
    requestAnimationFrame((t) => this.frame(t));
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.measure(dt);
    this.audio.setScene(this.state, this.driving); // audio: music / world-sound state
    const input = this.overlayInput(this.input.update(dt), dt); // [phone-map hook] phone / map take input while open

    if (this.state === 'playing') {
      this.handleActions(input);
      this.acc += dt;
      let steps = 0;
      while (this.acc >= FIXED_DT && steps < 5) {
        this.fixedStep(input);
        this.acc -= FIXED_DT;
        steps++;
      }
      if (steps === 5) this.acc = 0;
      this.frameUpdate(dt, input);
    } else if (this.state === 'menu') {
      this.rig.update(dt, new THREE.Vector3(), 0, 0, false);
      if (this.rig.cinematicDone) this.showMainMenuCameraLoop();
      this.env.update(dt, new THREE.Vector3(0, 0, 0), false); // [time-weather hook] clock stopped in menus
    }
    const alpha = this.acc / FIXED_DT;
    this.car.render(dt, this.state === 'playing' ? alpha : 1);
    for (const c of this.traffic.cars) c.render(dt, alpha);
    for (const c of this.police.cars) c.render(dt, alpha);
    this.rival.car?.render(dt, alpha);
    for (const n of this.npcs) n.animate(dt, 0, 'ground');
    if (this.state === 'playing') this.carjack.update(dt); // vehicles-any: pulled-out drivers
    this.player.render(dt, alpha);
    this.weapons.render(dt); // [combat hook] officers returning fire
    this.peds.render();
    this.particles.update(dt);
    this.hud.tick(dt);
    // below High, re-render the moon shadow map every other frame (saves ~1.5 ms on an iGPU; the
    // shadow frustum follows the player, so 30 Hz updates are not visible at driving speed)
    const sm = this.renderer.shadowMap;
    sm.autoUpdate = this.quality === 'high';
    if (!sm.autoUpdate) sm.needsUpdate = (this.frameCount++ & 1) === 0;
    if (this.mapScreen.isOpen) return; // [phone-map hook] the opaque full-screen map hides the 3D view: skip rendering it
    if (this.composer) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  private showMainMenuCameraLoop(): void {
    this.rig.playShots([
      { from: new THREE.Vector3(200, 140, 180), to: new THREE.Vector3(-260, 120, 200), lookFrom: new THREE.Vector3(-40, 10, -60), lookTo: new THREE.Vector3(0, 20, 0), duration: 40, fov: 50 },
      { from: new THREE.Vector3(-260, 120, 200), to: new THREE.Vector3(200, 140, 180), lookFrom: new THREE.Vector3(0, 20, 0), lookTo: new THREE.Vector3(-40, 10, -60), duration: 40, fov: 50 },
    ]);
  }

  private handleActions(input: InputState): void {
    if (input.pausePressed && !this.cutsceneActive) {
      this.pause();
      return;
    }
    if (this.cutsceneActive) {
      if (input.skipPressed) {
        this.rig.skipCinematic();
        this.dialogueQueue = [];
        this.dialogueTimer = 0;
        this.hud.clearSubtitle();
      }
      return;
    }
    if (this.respawnTimer >= 0) return;
    if (this.pendingJack) return; // vehicles-any: busy pulling a driver out
    if (input.cameraPressed && this.driving) this.rig.mode = this.vehicle.visual.nextCamera(this.rig.mode); // [car-realism hook] chase -> hood -> cockpit
    if (input.enterExitPressed) {
      if (this.driving) {
        if (this.vehicle.physics.kmh > 15) this.hud.toast('Slow down to get out', 'warn', 2);
        else this.exitVehicle();
      } else {
        // vehicles-any: enter / steal / carjack the nearest car
        const target = this.enterTarget();
        if (target) this.tryEnter(target);
      }
    }
    if (input.resetPressed && this.driving) this.recoverCar();
    if (input.horn && this.driving && this.hornCooldown <= 0) {
      this.audio.horn(0.1);
      this.hornCooldown = 0.5;
      this.crashThreats.push({ pos: { ...this.vehicle.position }, t: 1.5 });
      this.traffic.playerHorn(this.vehicle.position, this.vehicle.physics.forward); // vehicles-any: traffic reacts
    }
    if (input.interactPressed && this.atGarage() && this.police.heat.heat === 0) this.openGarage();
  }

  private fixedStep(input: InputState): void {
    const dt = FIXED_DT;
    const ctrl = !this.cutsceneActive && this.respawnTimer < 0 && !this.pendingJack;
    // vehicles-any: the driven car is this.vehicle; the Nightshade holds its brakes when not driven
    // (a driverless traffic-owned car gets HOLD from traffic.think)
    if (this.driving) {
      this.vehicle.input = ctrl
        ? { throttle: input.throttle, brake: input.brake, steer: input.steer, handbrake: input.handbrake, nitro: input.nitro }
        : this.cutsceneActive ? { ...HOLD_INPUT, brake: 0.6 } : { ...NEUTRAL_INPUT };
    }
    if (!this.driving || this.vehicle !== this.car) this.car.input = { ...HOLD_INPUT };
    if (!this.driving) this.player.step(dt, ctrl ? input : idleInput(), this.rig.viewYaw);
    // vehicles-any: carjack in progress -> get in once the driver is out
    if (this.pendingJack && (this.pendingJack.t -= dt) <= 0) {
      const car = this.pendingJack.car;
      this.pendingJack = null;
      if (!car.physics.destroyed) this.enterVehicle(car);
    }

    // AI
    const pTarget = this.playerTarget();
    const sirens = this.police.sirenPositions();
    const obstacles = [...this.peds.obstacles(), { pos: this.focus(), radius: this.driving ? 1.2 : 0.5 }];
    if (this.rival.car) obstacles.push({ pos: this.rival.car.position, radius: 1.2 });
    if (this.driving && this.vehicle !== this.car) obstacles.push({ pos: this.car.position, radius: 1.2 }); // parked Nightshade
    this.traffic.playerCar = this.driving && this.traffic.owns(this.vehicle) ? this.vehicle : null; // vehicles-any
    this.traffic.think(dt, obstacles, sirens, { pos: this.focus(), car: this.driving ? this.vehicle : null });
    this.police.think(dt, pTarget, this.camera.position);
    this.updateRival(dt);

    // physics
    this.stepPhysics();

    // player car impacts (vehicles-any: whichever car is driven; the parked Nightshade's are dropped)
    for (const hit of this.vehicle.physics.takeImpacts()) this.onPlayerImpact(hit.strength);
    if (this.vehicle !== this.car) this.car.physics.takeImpacts();

    // car on fire / destroyed
    const phys = this.car.physics;
    if (phys.destroyed && !this.destroyedHandled) {
      this.destroyedHandled = true;
      const p = this.car.position;
      this.particles.explosion(p.x, p.y, p.z);
      this.audio.explosion();
      this.rig.addShake(1);
      if (this.driving && this.vehicle === this.car) {
        this.exitVehicle(true);
        this.player.health = Math.max(5, this.player.health - 40);
      }
      if (!this.runner || this.runner.status !== 'running') {
        if (this.vehicle === this.car) this.respawnTimer = 3;
        else this.towNightshade(); // vehicles-any: player is elsewhere in another car
      }
    }
    // vehicles-any: a taken car blew up (no tow/respawn: you just lose the car)
    const v = this.vehicle;
    if (v !== this.car && v.physics.destroyed && !this.wrecked.has(v)) {
      this.wrecked.add(v);
      const p = v.position;
      this.particles.explosion(p.x, p.y, p.z);
      this.audio.explosion();
      this.rig.addShake(1);
      if (this.driving) {
        this.exitVehicle(true);
        this.player.health = Math.max(5, this.player.health - 40);
      }
    }

    // [combat hook] shot down on foot: same fail / respawn as being run over (checked before the health regen below)
    if (!this.driving && this.player.active && this.player.health <= 0 && this.respawnTimer < 0) {
      if (this.runner?.status === 'running') this.runner.failWith('wasted');
      else this.respawnAtCellar('Rio was patched up at The Cellar.');
    }
    // run over on foot
    if (!this.driving && this.player.active) this.checkPlayerRunOver();

    // mission
    this.runner?.update(dt);
  }

  private updateRival(dt: number): void {
    const o = this.runner?.status === 'running' && !this.cutsceneActive ? this.runner.stage?.objective : undefined;
    if (this.rival.car && o?.type === 'race' && o.opponent && !this.rival.racing) this.rival.start(o.checkpoints);
    this.rival.think(dt, this.runner?.raceIndex ?? 0, this.focus());
  }

  private stepPhysics(): void {
    // (vehicles-any: a car the player took lives in traffic.cars, so it is stepped there)
    const cars = [this.car, ...(this.traffic?.cars ?? []), ...(this.police?.cars ?? []), ...(this.rival?.car ? [this.rival.car] : [])];
    for (const c of cars) c.preStep(FIXED_DT);
    this.world.step();
    for (const c of cars) c.postStep();
  }

  private frameUpdate(dt: number, input: InputState): void {
    const phys = this.vehicle.physics; // vehicles-any: the driven / last used car
    this.hornCooldown -= dt;
    if (!this.cutsceneActive) this.rig.look_(input.lookX, input.lookY);
    const focus = this.focus();
    const focusV = new THREE.Vector3(focus.x, focus.y, focus.z);
    if (this.cutsceneActive) {
      this.rig.update(dt, focusV, 0, 0, false);
    } else if (this.driving) {
      const fwd = rotate(phys.rotation, v3(0, 0, 1));
      this.rig.update(dt, this.vehicle.visual.root.position, headingOf(fwd), phys.speed, phys.nitroActive);
    } else {
      this.rig.update(dt, this.player.model.root.position, 0, 0, false);
    }
    // [combat hook] aim camera, weapon switching/firing, police return fire, weapon HUD
    this.weapons.update(dt, input, { onFoot: !this.driving && !this.cutsceneActive, controllable: !this.cutsceneActive && this.respawnTimer < 0 && !this.pendingJack, touch: !!this.input.touch });

    // world population (throttled)
    this.maintainTimer -= dt;
    if (this.maintainTimer <= 0) {
      this.maintainTimer = 1;
      const profile = QUALITY_PROFILES[this.quality];
      this.traffic.targetCount = profile.trafficCars;
      this.traffic.parkedTarget = Math.floor(profile.trafficCars / 3); // vehicles-any
      const avoid = [focus, this.car.position, ...this.police.cars.map((c) => c.position)];
      this.traffic.maintain(focus, avoid);
      this.peds.maintain(focus, profile.pedestrians);
    }

    // pedestrians
    const vehicles = [
      ...(this.driving ? [{ pos: phys.position, vel: phys.body.linvel() }] : []),
      // vehicles-any: the driven car is entry 0 (player); skip it in the traffic list
      ...this.traffic.cars.filter((c) => !this.driving || c !== this.vehicle).map((c) => ({ pos: c.position, vel: c.physics.body.linvel() })),
      ...this.police.cars.map((c) => ({ pos: c.position, vel: c.physics.body.linvel() })),
      ...(this.rival.car ? [{ pos: this.rival.car.position, vel: this.rival.car.physics.body.linvel() }] : []),
    ];
    const threats: Threat[] = [];
    if (this.driving) threats.push({ pos: phys.position, vel: phys.body.linvel(), noise: 0 });
    for (const s of this.police.sirenPositions()) threats.push({ pos: s, vel: v3(), noise: 14 });
    this.crashThreats = this.crashThreats.filter((t) => (t.t -= dt) > 0);
    for (const t of this.crashThreats) threats.push({ pos: t.pos, vel: v3(), noise: 22 });
    this.peds.update(dt, vehicles, this.driving ? 0 : -1, threats);

    // speeding past a patrol that can see you
    this.speedingCheckTimer -= dt;
    if (this.speedingCheckTimer <= 0) {
      this.speedingCheckTimer = 0.5;
      if (this.driving && phys.kmh > 120 && this.police.heat.heat === 0 && this.police.witnessed() && this.police.nearestUnitDistance(focus) < 40) {
        this.reportOffence(1, 'Speeding past a patrol');
      }
    }

    // delayed witness report
    if (this.pendingReport > 0) {
      this.pendingReport -= dt;
      if (this.pendingReport <= 0) {
        this.reportOffence(1, 'A witness called the police');
        this.pendingReport = -1;
      }
    }

    // free-roam respawn after wreck
    if (this.respawnTimer >= 0) {
      this.respawnTimer -= dt;
      if (this.respawnTimer < 0) this.respawnAtCellar('Your car was towed back to The Cellar.');
    }

    // dialogue
    if (this.dialogueTimer > 0) this.dialogueTimer -= dt;
    if (this.dialogueTimer <= 0 && this.dialogueQueue.length) {
      const line = this.dialogueQueue.shift()!;
      if (this.settings.subtitles) this.hud.subtitle(line.speaker, line.text, line.duration);
      this.dialogueTimer = line.duration;
      this.audio.blip(520, 0.04, 0.03);
    }

    // effects: tyre smoke, damage smoke, fire
    if (this.driving || phys.speed > 1) this.emitCarEffects(this.vehicle, dt);
    for (const c of this.police.cars) if (c.physics.drifting || c.physics.health < c.physics.config.maxHealth * 0.4) this.emitCarEffects(c, dt);

    // objective beacon + GPS route
    this.routeTimer -= dt;
    if (this.routeTimer <= 0) {
      this.routeTimer = 0.5;
      const gps = this.gpsTarget(); // [phone-map hook] job objective, else the player's waypoint
      this.route = gps ? this.computeRoute(focus, gps) : [];
    }
    const gpsT = this.gpsTarget(); // [phone-map hook]
    this.beacon.visible = !!gpsT && !this.cutsceneActive;
    if (gpsT) this.beacon.position.set(gpsT.x, 30, gpsT.z);
    (this.beacon.material as THREE.MeshBasicMaterial).color.setHex(this.objectiveTarget ? 0xffd34d : 0x36e0ff); // [phone-map hook]

    // stats
    const d = this.saves.data;
    if (d) {
      d.stats.playSeconds += dt;
      if (this.driving) d.stats.distanceKm += (phys.speed * dt) / 1000;
      if (phys.drifting) d.stats.driftSeconds += dt;
    }

    this.env.update(dt, focusV);
    if (this.car.visual.spot) this.car.visual.spot.intensity = 70 * this.env.headlightFactor; // [time-weather hook] headlights dim by day
    Car.setWorldState(this.env.lightsOn, this.env.weather.wetness, this.quality, this.particles, this.camera.position, dt); // [car-realism hook] night beams, wet paint, glass shards
    this.rig.cockpit = this.driving ? this.vehicle.visual : null; // [car-realism hook] cockpit camera source
    if (this.composer) this.env.tuneBloom(this.composer.passes); // [time-weather hook] no daylight bloom blow-out (High)
    this.updateHud();
    this.updateAudio();
    this.autoTuneQuality(dt);
  }

  // ------------------------------------------------------------------ player / vehicle

  private focus(): V3 {
    return this.driving ? this.vehicle.position : this.player.position;
  }

  private playerTarget(): PlayerTarget {
    const phys = this.vehicle.physics; // vehicles-any
    const pos = this.focus();
    const garage = this.layout.locations.cellarGarage;
    const inGarage = Math.hypot(pos.x - garage.x, pos.z - garage.z) < 10;
    return {
      pos,
      vel: this.driving ? phys.body.linvel() : v3(),
      speedKmh: this.driving ? phys.speed * 3.6 : this.player.speed * 3.6,
      inVehicle: this.driving,
      hidden: inGarage && (!this.driving || phys.speed < 1),
      armed: !this.driving && !!this.weapons?.armed, // [combat hook]
    };
  }

  // ---- vehicles-any: enter / steal / carjack any car ------------------------------------

  /** Nearest car the player could get into on foot (Nightshade, traffic, parked, police). */
  private enterTarget(): EnterCandidate<Car> | null {
    if (this.driving || this.pendingJack || !this.player.active) return null;
    const cands: EnterCandidate<Car>[] = [];
    const add = (car: Car, kind: EnterKind) => cands.push({ item: car, pos: car.position, kind, speedKmh: car.physics.kmh, destroyed: car.physics.destroyed });
    add(this.car, 'own');
    for (const c of this.traffic.cars) add(c, this.takenCars.has(c) ? 'own' : this.traffic.isOccupied(c) ? 'traffic' : 'parked');
    for (const u of this.police.units) add(u.car, 'police');
    return pickEnterTarget(this.player.position, cands);
  }

  /** F pressed next to `target`: get in, steal it, or start pulling the driver out. */
  private tryEnter(target: EnterCandidate<Car>): void {
    const car = target.item;
    if (target.kind === 'own') {
      this.enterVehicle(car);
      return;
    }
    // take the car away from its AI owner
    let occupied = false;
    if (target.kind === 'police') {
      const i = this.police.units.findIndex((u) => u.car === car);
      if (i >= 0) this.police.units.splice(i, 1); // the cruiser leaves the police system (no Police.ts change needed)
      car.visual.sirenOn = false;
      car.physics.tractionControl = true;
      this.traffic.takeOver(car);
      occupied = true;
    } else {
      occupied = this.traffic.takeOver(car);
    }
    this.takenCars.add(car);
    car.physics.nitro = 0; // only the Nightshade has nitro
    // heat: police see it -> now; a civilian sees it -> phone call in 5 s
    const pp = this.player.position;
    const civilianSees = this.peds.peds.some((p) => p.state !== 'down' && Math.hypot(p.pos.x - pp.x, p.pos.z - pp.z) < 25);
    const out = theftOutcome(target.kind, this.police.witnessed(), civilianSees);
    if (out.heat > 0) this.reportOffence(out.heat, out.reason);
    else if (out.delayedWitness && this.pendingReport < 0) {
      this.pendingReport = 5;
      this.peds.witnessCall(pp, 25, 1); // the civilian who saw it makes the call
    }
    if (!occupied) {
      this.enterVehicle(car);
      return;
    }
    // carjack: stand at the driver's door, the driver is dragged out, then get in
    const yaw = yawOf(car.physics.forward);
    const door = doorPoint(car.position, yaw, 2.1);
    if (this.player.isSpaceFree({ x: door.x, y: car.position.y + 0.4, z: door.z })) this.player.teleport({ x: door.x, y: car.position.y + 0.4, z: door.z }, yaw - Math.PI / 2);
    this.carjack.spawn(car.position, yaw, target.kind === 'police' ? 'officer' : 'civilian', pp);
    this.crashThreats.push({ pos: { ...car.position }, t: 3 }); // bystanders scatter
    this.audio.door();
    this.pendingJack = { car, t: JACK_TIME };
  }

  /** Get into `car` (defaults to the Nightshade). A previously driven car stays parked where it is. */
  private enterVehicle(car: Car = this.car): void {
    if (car !== this.vehicle && this.traffic.playerCar === this.vehicle) this.traffic.playerCar = null;
    this.vehicle = car;
    if (car !== this.car) car.physics.tractionControl = this.settings.tractionControl;
    this.traffic.playerCar = this.traffic.owns(car) ? car : null;
    this.driving = true;
    this.player.setActive(false);
    this.rig.mode = 'car';
    this.touch.setMode('drive');
    this.audio.door();
  }

  /** Back to the Nightshade as "the" vehicle (session start, respawn, checkpoint); the taken car stays as traffic. */
  private resetToNightshade(): void {
    this.pendingJack = null;
    this.traffic.playerCar = null;
    this.vehicle = this.car;
  }

  /** Free roam: the Nightshade was wrecked while the player was away in another car. */
  private towNightshade(): void {
    const L = this.layout.locations;
    this.car.physics.repair();
    this.car.teleport(L.cellarCar, L.cellarCarYaw);
    this.destroyedHandled = false;
    this.persistCar();
    this.hud.toast('Your Nightshade was wrecked – towed back to The Cellar.', 'warn', 4);
  }

  /** Exit to the driver side if free, else passenger side, else on the roof. */
  private exitVehicle(force = false): void {
    const phys = this.vehicle.physics; // vehicles-any
    const rot = phys.rotation;
    const pos = phys.position;
    const left = rotate(rot, v3(1, 0, 0));
    const yaw = headingOf(rotate(rot, v3(0, 0, 1)));
    const candidates = [2.0, -2.0].map((s) => ({ x: pos.x + left.x * s, y: pos.y + 0.4, z: pos.z + left.z * s }));
    let spot = candidates.find((c) => this.player.isSpaceFree(c));
    if (!spot) {
      if (!force) {
        this.hud.toast('No room to get out', 'warn', 2);
        return;
      }
      spot = { x: pos.x, y: pos.y + 2.2, z: pos.z };
    }
    if (!force) this.audio.door();
    this.exitVehicleImmediate(spot, yaw);
  }

  private exitVehicleImmediate(spot: V3, yaw: number): void {
    this.driving = false;
    this.player.teleport(spot, yaw);
    this.player.setActive(true);
    this.rig.mode = 'foot';
    this.rig.yaw = yaw;
    this.touch.setMode('foot');
  }

  private recoverCar(): void {
    const phys = this.vehicle.physics; // vehicles-any
    if (phys.speed > 6) return;
    const p = phys.position;
    const yaw = headingOf(rotate(phys.rotation, v3(0, 0, 1)));
    this.vehicle.teleport({ x: p.x, y: Math.max(p.y, 0.5) + 1.2, z: p.z }, yaw);
    this.hud.toast('Vehicle recovered', '', 1.5);
  }

  private applyCarConfig(): void {
    const up = this.saves.data?.car.upgrades ?? { engine: 0, nitro: 0, tires: 0 };
    this.car.physics.config = applyUpgrades(NIGHTSHADE_R, up);
    this.car.physics.tractionControl = this.settings.tractionControl;
  }

  private persistCar(): void {
    const d = this.saves.data;
    if (!d) return;
    d.car.health = this.car.physics.destroyed ? 100 : this.car.physics.health;
  }

  private atGarage(): boolean {
    const g = this.layout.locations.cellarGarage;
    const p = this.focus();
    // vehicles-any: the garage serves the Nightshade only (on foot or in it)
    return Math.hypot(p.x - g.x, p.z - g.z) < 11 && (!this.driving || (this.vehicle === this.car && this.car.physics.speed < 2));
  }

  private openGarage(): void {
    if (this.runner && this.runner.status === 'running') {
      this.hud.toast('The garage is closed during the job', 'warn', 2);
      return;
    }
    this.state = 'garage';
    this.input.releasePointerLock();
    this.persistCar();
    this.saves.save();
    this.menus.showGarage(this.saves.data!, this.car.physics.config.maxHealth);
  }

  private respawnAtCellar(message: string): void {
    const L = this.layout.locations;
    this.police.clearAll();
    this.car.physics.repair();
    this.car.teleport(L.cellarCar, L.cellarCarYaw);
    this.destroyedHandled = false;
    this.exitVehicleImmediate(L.cellarSpawn, L.cellarSpawnYaw);
    this.resetToNightshade(); // vehicles-any: a taken car is left behind (traffic despawns it)
    this.player.health = 100;
    this.persistCar();
    this.saves.save();
    this.hud.toast(message, 'warn', 4);
  }

  private checkPlayerRunOver(): void {
    const p = this.player.position;
    for (const c of [...this.traffic.cars, ...this.police.cars, ...(this.rival.car ? [this.rival.car] : [])]) {
      const q = c.position;
      const v = c.physics.speed;
      if (v > 5 && Math.hypot(p.x - q.x, p.z - q.z) < 2.2 && Math.abs(p.y - q.y) < 2) {
        this.player.health -= v * 4;
        this.rig.addShake(0.6);
        const vel = c.physics.body.linvel();
        const sp = Math.hypot(vel.x, vel.z) || 1;
        this.player.teleport({ x: p.x + (vel.x / sp) * 2.5, y: p.y + 0.3, z: p.z + (vel.z / sp) * 2.5 }, this.player.yaw);
        if (this.player.health <= 0) {
          if (this.runner?.status === 'running') this.runner.failWith('wasted');
          else this.respawnAtCellar('Rio was patched up at The Cellar.');
        }
        break;
      }
    }
    this.player.health = Math.min(100, this.player.health + 2 * FIXED_DT);
  }

  // ------------------------------------------------------------------ police & offences

  private onPlayerImpact(strength: number): void {
    const p = this.vehicle.position; // vehicles-any
    this.audio.impact(strength);
    this.rig.addShake(Math.min(0.8, strength * 0.06));
    this.particles.burstSparks(p.x, p.y, p.z, Math.min(30, Math.floor(strength * 2)));
    this.crashThreats.push({ pos: { ...p }, t: 2.5 });
    // rammed a police unit?
    for (const c of this.police.cars) {
      const q = c.position;
      if (Math.hypot(p.x - q.x, p.z - q.z) < 5.5 && strength > 4) {
        this.reportOffence(2, 'Assaulting an officer');
        break;
      }
    }
  }

  private onPedestrianHit(pos: V3, byPlayer: boolean): void {
    this.crashThreats.push({ pos, t: 3 });
    if (!byPlayer) return;
    this.audio.impact(4);
    if (this.police.witnessed()) this.reportOffence(2, 'Hit and run – witnessed by police');
    // a bystander who saw it gets clear, then phones the police (visible 'call' gesture)
    else if (this.pendingReport < 0 && this.peds.witnessCall(pos, 35)) this.pendingReport = 5;
  }

  private reportOffence(minHeat: number, reason: string): void {
    const before = this.police.heat.heat;
    const events = this.police.heat.reportOffence(minHeat, this.focus());
    if (this.police.heat.heat > before) this.hud.toast(reason, 'bad');
    for (const e of events) this.onHeatEvent(e);
  }

  private speedingCheckTimer = 0;
  private onHeatEvent(e: string): void {
    switch (e) {
      case 'pursuit_started':
        this.hud.toast('Police pursuit!', 'bad');
        break;
      case 'lost_sight':
        this.hud.toast('Lost visual – stay hidden', 'warn', 2.5);
        break;
      case 'escalated':
        this.hud.toast(`Heat level ${this.police.heat.heat}`, 'bad');
        break;
      case 'escaped':
        this.hud.banner('Escaped', 'good');
        this.audio.chime();
        if (this.saves.data) this.saves.data.stats.escapes++;
        break;
      case 'busted':
        this.hud.banner('Busted', 'bad');
        if (this.saves.data) this.saves.data.stats.busted++;
        if (!this.runner || this.runner.status !== 'running') {
          const fine = Math.min(500, this.saves.data?.cash ?? 0);
          this.saves.spend(fine);
          this.respawnTimer = 2.5;
          this.hud.toast(`Fined $${fine}`, 'bad', 4);
        }
        break;
    }
  }

  // ------------------------------------------------------------------ MissionContext

  playerPosition(): V3 {
    return this.focus();
  }
  isInMissionVehicle(): boolean {
    return this.driving && this.vehicle === this.car; // vehicles-any: the Nightshade specifically
  }
  vehicleSpeedKmh(): number {
    return this.car.physics.kmh;
  }
  vehicleDestroyed(): boolean {
    return this.car.physics.destroyed;
  }
  heatLevel(): number {
    return this.police.heat.heat;
  }
  busted(): boolean {
    return this.police.heat.phase === 'busted';
  }
  location(id: LocationId): V3 {
    return this.layout.locations[id];
  }
  cutsceneDone(): boolean {
    const done = this.rig.cinematicDone && this.dialogueQueue.length === 0 && this.dialogueTimer <= 0;
    if (done && this.cutsceneActive) {
      this.cutsceneActive = false;
      this.hud.setCinematic(false);
      this.rig.mode = this.driving ? 'car' : 'foot';
    }
    return done;
  }

  playCutscene(shot: CutsceneShot, lines: DialogueLine[]): void {
    this.cutsceneActive = true;
    this.hud.setCinematic(true);
    this.dialogueQueue = [...lines];
    this.dialogueTimer = 0;
    const total = lines.reduce((s, l) => s + l.duration, 0) + 0.5;
    this.rig.playShots(this.makeShots(shot, total));
  }

  runAction(a: MissionAction): void {
    switch (a.type) {
      case 'dialogue':
        this.dialogueQueue.push(...a.lines);
        break;
      case 'setHeat':
        this.police.heat.setHeat(a.level, this.focus());
        break;
      case 'spawnAmbush':
        this.police.spawnAmbush(this.location(a.near), a.units, this.focus());
        break;
      case 'roadblocks':
        this.police.heat.roadblocksEnabled = a.enabled;
        break;
      case 'notify':
        this.hud.toast(a.text, 'warn');
        break;
      case 'collectItem':
        this.audio.chime();
        this.hud.toast(ITEM_TEXT[a.item] ?? 'Item collected');
        break;
      case 'placeCar': {
        const yaw = this.locationYaw(a.at);
        this.car.teleport(this.location(a.at), yaw);
        this.car.physics.nitro = 1;
        this.rig.yaw = yaw;
        break;
      }
      case 'spawnRival': {
        const base = this.location(a.at);
        const yaw = Math.atan2(a.faceToward.x - base.x, a.faceToward.z - base.z);
        // grid slot 4.5 m to the right of the spot
        this.rival.spawn({ x: base.x - Math.cos(yaw) * 4.5, y: 1.0, z: base.z + Math.sin(yaw) * 4.5 }, yaw);
        break;
      }
      case 'removeRival':
        this.rival.remove();
        break;
      case 'spawnNpc':
        this.spawnNpc(a.npc, a.at, a.offset, a.gesture);
        break;
      case 'clearNpcs':
        this.clearNpcs();
        break;
    }
  }

  restoreCheckpoint(spec: CheckpointSpec): void {
    this.police.clearAll();
    this.cutsceneActive = false;
    this.hud.setCinematic(false);
    this.dialogueQueue = [];
    this.hud.clearSubtitle();
    this.respawnTimer = -1;
    this.car.physics.repair();
    this.car.physics.nitro = 1;
    this.destroyedHandled = false;
    this.player.health = 100;
    this.clearMissionActors();
    const carPos = this.location(spec.car);
    const yaw = this.locationYaw(spec.car);
    this.car.teleport(carPos, yaw);
    this.resetToNightshade(); // vehicles-any: checkpoints always restore the Nightshade
    if (spec.inVehicle) {
      this.exitVehicleImmediate(this.location(spec.player), yaw);
      this.enterVehicle();
      this.rig.yaw = yaw;
    } else {
      this.exitVehicleImmediate(this.location(spec.player), this.layout.locations.cellarSpawnYaw);
    }
  }

  opponentFinished(): boolean {
    return this.rival.finished;
  }

  raceCheckpoint(index: number, total: number): void {
    this.audio.chime();
    this.hud.toast(index + 1 >= total ? 'Finish!' : `Checkpoint ${index + 1}/${total}`, '', 1.4);
  }

  setObjective(text: string, target: V3 | null): void {
    this.objectiveTarget = target;
    this.hud.setObjective(this.runner ? this.runner.def.name.toUpperCase() : 'FREE ROAM', text);
    this.routeTimer = 0;
  }

  private makeShots(shot: CutsceneShot, total: number): Shot[] {
    const V = (p: V3, dx = 0, dy = 0, dz = 0) => new THREE.Vector3(p.x + dx, p.y + dy, p.z + dz);
    const L = this.layout.locations;
    const car = (this.driving ? this.vehicle : this.car).position; // vehicles-any: frame the car the player is in
    switch (shot) {
      case 'district_flyover':
        return [
          { from: new THREE.Vector3(120, 150, 320), to: new THREE.Vector3(-80, 90, 40), lookFrom: new THREE.Vector3(0, 10, 0), lookTo: V(L.cellarSpawn), duration: total * 0.55, fov: 45 },
          { from: V(L.cellarSpawn, 14, 5, 12), to: V(L.cellarSpawn, 5, 2.2, 5), lookFrom: V(L.cellarCar, 0, 1, 0), lookTo: V(L.cellarSpawn, 0, 1.4, 0), duration: total * 0.45, fov: 42 },
        ];
      case 'ambush_reveal':
        return [
          { from: V(car, 9, 2.2, 7), to: V(car, -5, 2.6, 9), lookFrom: V(car, 0, 0.8, 0), lookTo: V(car, 0, 1.2, 0), duration: total * 0.35, fov: 42 },
          { from: V(car, -4, 3, 10), to: V(car, -2, 4, 6), lookFrom: V(L.pier9, 0, 20, 14), lookTo: V(L.pier9, 0, 24, 18), duration: total * 0.3, fov: 38 },
          { from: V(L.pier9, 0, 34, -40), to: V(L.pier9, 0, 22, -24), lookFrom: V(car), lookTo: V(car, 0, 0, -50), duration: total * 0.35, fov: 52 },
        ];
      case 'garage_close':
        return [{ from: V(L.cellarGarage, 9, 3, 9), to: V(L.cellarGarage, 4, 1.8, 6), lookFrom: V(car, 0, 1, 0), lookTo: V(car, 0, 0.8, 0), duration: total, fov: 40 }];
      case 'cellar_briefing':
        return [
          { from: V(L.cellarCar, 16, 9, -14), to: V(L.cellarCar, 9, 4, -8), lookFrom: V(L.cellarSpawn, 0, 2, 0), lookTo: V(L.cellarCar, 0, 1, 0), duration: total * 0.4, fov: 46 },
          { from: V(L.cellarCar, 3.5, 1.7, 6.5), to: V(L.cellarCar, -1.5, 1.6, 6.8), lookFrom: V(L.cellarCar, -2.2, 1.4, 2.5), lookTo: V(L.cellarCar, -1, 1.2, 1), duration: total * 0.6, fov: 38 },
        ];
      case 'market_meet':
        return [
          { from: V(L.nightMarket, -14, 4, -10), to: V(L.nightMarket, -6, 2.6, -8), lookFrom: V(car, 0, 1, 0), lookTo: V(L.nightMarket, 6, 1.5, 2), duration: total * 0.4, fov: 44 },
          { from: V(L.nightMarket, 2, 1.7, -2), to: V(L.nightMarket, 3, 1.6, 0), lookFrom: V(L.nightMarket, 6, 1.6, 2), lookTo: V(L.nightMarket, 6, 1.6, 2), duration: total * 0.6, fov: 36 },
        ];
      case 'market_raid':
        return [
          { from: V(L.nightMarket, -10, 22, -26), to: V(L.nightMarket, -18, 14, -18), lookFrom: V(L.nightMarket, -20, 0, 0), lookTo: V(L.nightMarket, -30, 0, 10), duration: total * 0.5, fov: 50 },
          { from: V(car, 7, 2, 6), to: V(car, 4, 1.4, 7), lookFrom: V(car, 0, 0.8, 0), lookTo: V(car, -6, 1, 0), duration: total * 0.5, fov: 40 },
        ];
      case 'tower_arrival':
        return [
          { from: V(L.craneTower, 14, 1.4, 12), to: V(L.craneTower, -12, 2, 14), lookFrom: V(L.craneTower, 0, 25, -30), lookTo: V(L.craneTower, 0, 70, -32), duration: total * 0.45, fov: 52 },
          { from: V(L.craneTower, 2, 1.7, -1), to: V(L.craneTower, 0.5, 1.6, -1.5), lookFrom: V(L.craneTower, -3, 1.6, -6), lookTo: V(L.craneTower, -3, 1.6, -6), duration: total * 0.55, fov: 36 },
        ];
      case 'saints_yard':
        return [
          { from: V(L.saintsYard, 20, 6, 16), to: V(L.saintsYard, 8, 3, 14), lookFrom: V(L.saintsYard, 0, 1, 0), lookTo: V(L.saintsYard, 2, 1.2, 0), duration: total * 0.45, fov: 44 },
          { from: V(L.saintsYard, 1, 1.7, 9), to: V(L.saintsYard, 2, 1.6, 7.5), lookFrom: V(L.saintsYard, 4, 1.6, 3), lookTo: V(L.saintsYard, 4, 1.6, 3), duration: total * 0.55, fov: 36 },
        ];
      case 'race_finish':
        return [
          { from: V(car, 8, 1.2, 8), to: V(car, -6, 1.6, 9), lookFrom: V(car, 0, 0.7, 0), lookTo: V(car, 0, 0.9, 0), duration: total * 0.4, fov: 42 },
          { from: V(L.saintsYard, 0, 1.7, 9), to: V(L.saintsYard, 1, 1.6, 8), lookFrom: V(L.saintsYard, 3, 1.6, 4), lookTo: V(L.saintsYard, 3, 1.6, 4), duration: total * 0.6, fov: 36 },
        ];
      case 'static_call':
        return [
          { from: V(L.cellarGarage, 10, 6, 12), to: V(L.cellarGarage, 5, 2, 7), lookFrom: V(car, 0, 1, 0), lookTo: V(car, 0, 0.9, 0), duration: total * 0.6, fov: 40 },
          { from: V(L.cellarGarage, -30, 60, 60), to: V(L.cellarGarage, -40, 90, 120), lookFrom: V(L.cellarGarage), lookTo: V(L.cellarGarage, 120, 0, 120), duration: total * 0.4, fov: 50 },
        ];
      default:
        return [{ from: V(car, 8, 4, 8), to: V(car, 6, 3, 6), lookFrom: V(car), lookTo: V(car), duration: total }];
    }
  }

  private onMissionFinished(r: MissionResult): void {
    this.objectiveTarget = null;
    this.state = 'result';
    this.input.releasePointerLock();
    this.hud.setTimer(null);
    this.police.heat.roadblocksEnabled = false;
    this.clearMissionActors();
    if (r.status === 'completed') {
      const reward = MISSION_REWARDS[r.missionId];
      this.saves.completeMission(r.missionId, this.runId, r.durationMs, reward);
      this.phone.notifyMission(r.missionId); // [phone-map hook] story texts arrive
      this.persistCar();
      this.saves.save();
      this.updateWallet();
      this.audio.chime();
      this.audio.missionPassed();
      const next = STORY[nextStoryIndex((id) => this.isCompleted(id))] ?? null;
      this.menus.showResult({
        success: true, title: 'Mission passed', detail: this.mission?.outroText ?? '', reward, timeMs: r.durationMs,
        online: this.api.token ? 'Sending result to server…' : 'Offline – sign in to sync', canRetry: false,
        next: next ? { name: next.name, chapter: next.chapter, tagline: next.tagline } : null,
      });
      void this.flushSync().then((msg) => msg && this.menus.updateOnlineNote(msg));
    } else {
      this.menus.showResult({ success: false, title: 'Mission failed', detail: FAIL_TEXT[r.reason ?? 'abandoned'], canRetry: true });
    }
  }

  /** Send queued mission completions to the server; server decides rewards. */
  private async flushSync(): Promise<string | null> {
    const d = this.saves.data;
    if (!d || !this.api.token || !d.pendingSync.length) return null;
    let msg: string | null = null;
    for (const p of [...d.pendingSync]) {
      try {
        const res = await this.api.completeMission(p.missionId, p.runId, p.durationMs);
        d.pendingSync = d.pendingSync.filter((x) => x.runId !== p.runId);
        msg = res.alreadyRecorded ? 'Already recorded on server' : `Server confirmed +$${res.reward.cash} (online balance $${res.player.cash.toLocaleString('en-US')})`;
        void this.api.submitTime(`${p.missionId}_time`, p.runId, p.durationMs).catch(() => undefined);
      } catch (e) {
        const status = (e as { status?: number }).status ?? 0;
        if (status === 401) {
          d.online = null;
          this.api.token = null;
          msg = 'Session expired – sign in again to sync';
          break;
        }
        if (status >= 400 && status < 500) {
          d.pendingSync = d.pendingSync.filter((x) => x.runId !== p.runId); // rejected permanently
          msg = `Server rejected result: ${(e as Error).message}`;
        } else {
          msg = 'Server unreachable – will retry later';
          break;
        }
      }
    }
    this.saves.save();
    return msg;
  }

  // ------------------------------------------------------------------ HUD / audio / fx

  private updateWallet(): void {
    const d = this.saves.data;
    if (d) this.hud.setWallet(d.cash, d.reputation, this.saves.level);
  }

  private updateHud(): void {
    const phys = this.vehicle.physics; // vehicles-any: speed/gear/health of the driven car
    const heat = this.police.heat;
    this.hud.setHeat(heat.heat, heat.phase, heat.escapeProgress, heat.bustProgress);
    this.hud.setVitals(this.player.health, this.player.stamina);
    // vehicles-any: cars without a nitro kit show an empty gauge
    this.hud.setVehicle(this.driving, phys.kmh, phys.gear, phys.rpm / phys.config.redlineRpm, phys.config.nitroBoost > 1 ? phys.nitro : 0, phys.nitroActive, phys.health / phys.config.maxHealth);
    if (this.runner && this.runner.status === 'running' && !this.cutsceneActive) this.hud.setTimer(this.runner.stageTimeLeft ?? this.runner.timeLeft);
    else if (!this.runner) this.hud.setTimer(null);
    let prompt: string | null = null;
    if (!this.cutsceneActive && this.respawnTimer < 0) {
      const kb = this.input.lastDevice === 'gamepad';
      const enter = this.pendingJack ? null : this.enterTarget(); // vehicles-any
      if (enter) prompt = `${kb ? 'Ⓨ' : '<span class="kbd">F</span>'} ${enterVerb(enter.kind)} ${enter.item === this.car ? 'Nightshade R' : CAR_LABEL[enter.item.style] ?? 'car'}`;
      else if (this.atGarage() && heat.heat === 0 && (!this.runner || this.runner.status !== 'running')) prompt = `${kb ? 'D-pad ▼' : '<span class="kbd">E</span>'} Garage`;
      else if (this.driving && phys.flippedTime > 1.5) prompt = `${kb ? 'RB' : '<span class="kbd">Backspace</span>'} Recover vehicle`;
    }
    this.hud.setPrompt(prompt);
    // minimap
    const blips: MapBlip[] = [];
    // vehicles-any: the Nightshade keeps its blip whenever the player is not in it; a taken car you left gets a small one
    if (!this.driving || this.vehicle !== this.car) blips.push({ pos: this.car.position, color: '#ff3fb4', size: 5 });
    for (const c of this.police.cars) blips.push({ pos: c.position, color: Math.floor(performance.now() / 250) % 2 ? '#ff2b3a' : '#2f6bff', size: 5 });
    for (const c of this.traffic.cars) {
      if (this.driving && c === this.vehicle) continue;
      blips.push(c === this.vehicle ? { pos: c.position, color: '#d9c7ff', size: 3.5 } : { pos: c.position, color: '#6b7385', size: 2.5 });
    }
    if (this.rival.car) blips.push({ pos: this.rival.car.position, color: '#f2f2f2', size: 5 });
    blips.push({ pos: this.layout.locations.cellarGarage, color: '#ff4fd8', size: 6 });
    const heading = this.driving ? headingOf(rotate(phys.rotation, v3(0, 0, 1))) : this.rig.viewYaw;
    this.hud.drawMinimap(this.focus(), heading, blips, this.route, this.gpsTarget(), !this.objectiveTarget && !!this.waypoint); // [phone-map hook]
    this.hud.setFps(this.settings.showFps, this.fpsAcc.fps, this.fpsAcc.ms, this.quality);
    this.hud.setClock(this.env.clockText, this.env.weatherIcon); // [time-weather hook] HUD clock
  }

  private updateAudio(): void {
    const phys = this.vehicle.physics; // vehicles-any
    const p = this.focus();
    let nearest = Infinity;
    let pan = 0;
    for (const s of this.police.sirenPositions()) {
      const d = Math.hypot(s.x - p.x, s.z - p.z);
      if (d < nearest) {
        nearest = d;
        // pan relative to camera right
        const camYaw = this.rig.viewYaw;
        const rx = -Math.cos(camYaw);
        const rz = Math.sin(camYaw);
        pan = ((s.x - p.x) * rx + (s.z - p.z) * rz) / Math.max(1, d);
      }
    }
    const slip = this.driving ? Math.max(...phys.wheels.map((w) => (w.grounded ? w.slip : 0))) : 0;
    this.audio.update(0, {
      driving: this.driving && !phys.destroyed, rpm: phys.rpm, redline: phys.config.redlineRpm, throttle: this.vehicle.input.throttle,
      slip: phys.speed > 3 ? slip : 0, speed: this.driving ? phys.speed : 0, nitro: phys.nitroActive,
      sirenDistance: nearest, sirenPan: pan, heat: this.police.heat.heat, paused: this.state !== 'playing',
      gear: phys.gear, dialogue: this.dialogueTimer > 0,
    });
  }

  private emitCarEffects(car: Car, dt: number): void {
    const phys = car.physics;
    const rot = phys.rotation;
    if (phys.speed > 4) {
      for (const w of phys.wheels) {
        if (w.isFront || !w.grounded || !w.contact || w.slip < 0.45) continue;
        if (Math.random() < dt * 24 * w.slip) {
          this.particles.smoke.emit(w.contact.x, w.contact.y + 0.2, w.contact.z, (Math.random() - 0.5) * 1.5, 0.6 + Math.random(), (Math.random() - 0.5) * 1.5, 1.1 + Math.random() * 0.6, 0.9, 1.5);
        }
      }
    }
    const hp = phys.health / phys.config.maxHealth;
    if (hp < 0.5) {
      const hood = rotate(rot, v3(0, 0.4, 1.6));
      const p = phys.position;
      if (Math.random() < dt * (hp < 0.25 ? 30 : 12)) this.particles.darkSmoke.emit(p.x + hood.x, p.y + hood.y, p.z + hood.z, (Math.random() - 0.5) * 0.6, 1.5 + Math.random(), (Math.random() - 0.5) * 0.6, 1.8, 1.0, 1.6);
      if (hp < 0.2 && Math.random() < dt * 25) this.particles.fire.emit(p.x + hood.x, p.y + hood.y, p.z + hood.z, (Math.random() - 0.5) * 0.5, 1.2, (Math.random() - 0.5) * 0.5, 0.5, 0.7, 0.4);
    }
  }

  private computeRoute(from: V3, to: V3): V3[] {
    const a = this.layout.nearestNode(from.x, from.z);
    const b = this.layout.nearestNode(to.x, to.z);
    const ids = this.layout.route(a.id, b.id);
    return [from, ...ids.map((id) => ({ x: this.layout.node(id).x, y: 0, z: this.layout.node(id).z })), to];
  }

  // ------------------------------------------------------------------ [phone-map hook] phone + full-screen map
  // (UI lives in src/ui/Phone.ts and src/ui/MapScreen.ts; this block only wires them to the game)

  /** The GPS goal: the active job objective wins, else the player's own waypoint. */
  private gpsTarget(): V3 | null {
    return this.objectiveTarget ?? this.waypoint;
  }

  private initPhoneMap(uiRoot: HTMLElement): void {
    this.mapScreen = new MapScreen(uiRoot, this.layout);
    this.mapScreen.onWaypoint = (p) => {
      this.waypoint = p;
      this.routeTimer = 0;
      this.audio.blip(p ? 980 : 520, 0.06, 0.05);
    };
    this.mapScreen.onClose = () => this.afterOverlayClosed();
    this.phone = new Phone(uiRoot, this.phoneHooks());
    this.phone.onClose = () => this.afterOverlayClosed();
  }

  private afterOverlayClosed(): void {
    if (this.state === 'playing' && !this.phone.isOpen && !this.mapScreen.isOpen) this.input.requestPointerLock();
  }

  private openMapScreen(): void {
    if (this.state !== 'playing') return;
    this.phone.close();
    this.input.releasePointerLock();
    const dev = this.input.lastDevice === 'gamepad' ? 'gamepad' : this.input.touch ? 'touch' : this.input.lastDevice;
    this.mapScreen.open(this.mapFrame(), dev);
  }

  private mapFrame(): MapFrame {
    const phys = this.vehicle.physics;
    return {
      player: this.focus(),
      heading: this.driving ? headingOf(rotate(phys.rotation, v3(0, 0, 1))) : this.rig.viewYaw,
      nightshade: !this.driving || this.vehicle !== this.car ? this.car.position : null,
      police: this.police.cars.map((c) => c.position),
      rival: this.rival.car?.position ?? null,
      car: !this.driving && this.vehicle !== this.car ? this.vehicle.position : null,
      target: this.objectiveTarget,
      waypoint: this.waypoint,
      route: this.route,
      clock: this.env?.clockText,
    };
  }

  /** Runs every frame before gameplay: toggles, overlay updates; returns neutral input while one is open. */
  private overlayInput(input: InputState, dt: number): InputState {
    const active = this.state === 'playing' && !this.cutsceneActive;
    const key = `${active}|${!!this.input.touch}`;
    if (key !== this.overlayKey) {
      this.overlayKey = key;
      this.phone.setActive(active, !!this.input.touch);
      if (!active) this.mapScreen.close();
    }
    this.phone.update(dt);
    if (!active) return input;
    // arrived at the waypoint
    if (this.waypoint) {
      const f = this.focus();
      if (Math.hypot(f.x - this.waypoint.x, f.z - this.waypoint.z) < 14) {
        this.waypoint = null;
        this.routeTimer = 0;
        this.hud.toast('Waypoint reached', '', 2);
        this.audio.blip(1180, 0.08, 0.06);
      }
    }
    if (input.mapPressed) {
      if (this.mapScreen.isOpen) this.mapScreen.close();
      else this.openMapScreen();
    } else if (input.phonePressed && !this.mapScreen.isOpen) {
      if (!this.phone.isOpen) {
        this.input.releasePointerLock();
        this.phone.open();
      } else if (this.input.lastDevice !== 'gamepad') this.phone.close(); // on a pad D-pad up navigates; B closes
    }
    if (this.mapScreen.isOpen) this.mapScreen.update(dt, this.mapFrame());
    if (!this.phone.isOpen && !this.mapScreen.isOpen) return input;
    if (input.pausePressed) {
      if (this.mapScreen.isOpen) this.mapScreen.close();
      else this.phone.back();
    }
    return idleInput();
  }

  private phoneHooks(): PhoneHooks {
    return {
      clock: () => this.env?.clockText ?? '--:--',
      completed: (id) => this.isCompleted(id),
      call: (who) => this.phoneCall(who),
      openMap: () => this.openMapScreen(),
      openSettings: () => {
        this.pause();
        this.menus.showSettings(null, () => this.menus.showPause(!!this.runner && this.runner.status === 'running'));
      },
      jobs: () => this.storyInfo().missions,
      playJob: (id) => {
        if (this.runner?.status === 'running') return 'Finish the current job first (or abandon it from the pause menu).';
        if (this.police.heat.heat > 0) return 'Lose the police before taking a job.';
        this.menuActions().playMission(id);
        return null;
      },
      sound: (k) => {
        if (k === 'text') this.audio.chime();
        else if (k === 'ring') [0, 450].forEach((t) => setTimeout(() => this.audio.blip(480, 0.35, 0.04), t));
        else this.audio.blip(k === 'open' ? 720 : 1250, k === 'open' ? 0.07 : 0.025, 0.035);
      },
    };
  }

  private phoneCall(who: ContactId): CallResult {
    const running = this.runner?.status === 'running';
    const heat = this.police.heat.heat;
    if (who === 'mara') {
      if (running) return { lines: ['You are mid-job, Rio. Call me when it is done.'] };
      if (heat > 0) return { lines: ['I can hear sirens. Lose them first, then call me back.'] };
      const next = STORY[nextStoryIndex((id) => this.isCompleted(id))];
      if (!next) return { lines: ['Nothing on the board tonight. Keep the phone close.'] };
      return {
        lines: [`Good timing. "${next.name}" is ready when you are.`, 'Get back to the Cellar. I will brief you there.'],
        closeAfter: true,
        action: () => {
          if (this.state === 'playing' && this.runner?.status !== 'running') this.menuActions().nextMission();
        },
      };
    }
    if (who === 'tamsin') {
      if (running) return { lines: ['Not during a job. Mara would have my head.'] };
      if (heat > 0) return { lines: ['With the cops on you? No chance. Call when it is quiet.'] };
      if (this.driving && this.vehicle === this.car) return { lines: ['You are sitting in it, Rio.'] };
      if (this.car.physics.destroyed || this.respawnTimer >= 0) return { lines: ['It is on the flatbed back to the Cellar. Give me a minute.'] };
      return { lines: ['On my way. Try not to scratch it this time.', 'Done. She is parked on the street right next to you.'], action: () => this.deliverNightshade() };
    }
    const o = this.runner?.status === 'running' ? (this.runner.stage?.objective as { text?: string } | undefined) : undefined;
    const next = STORY[nextStoryIndex((id) => this.isCompleted(id))];
    return {
      lines: [
        odessaHint({
          heat, missionRunning: running, objective: o?.text ?? '', nextMission: next?.name ?? null,
          carHealth: this.car.physics.health / this.car.physics.config.maxHealth, hasWaypoint: !!this.waypoint, cash: this.saves.data?.cash ?? 0,
        }),
      ],
    };
  }

  /** Tamsin drops the Nightshade on the nearest free lane spot next to the player. */
  private deliverNightshade(): void {
    if (this.state !== 'playing' || (this.driving && this.vehicle === this.car)) return;
    const others = [...this.traffic.cars, ...this.police.cars, ...(this.rival.car ? [this.rival.car] : [])].map((c) => c.position);
    const spots = deliverySpots(this.layout, this.focus());
    const spot = spots.find((s) => others.every((p) => Math.hypot(p.x - s.pos.x, p.z - s.pos.z) > 6)) ?? spots[0];
    this.car.teleport(spot.pos, spot.yaw);
    this.car.physics.nitro = Math.max(this.car.physics.nitro, 0.5);
    this.hud.toast('Tamsin dropped the Nightshade R nearby', '', 3.5);
    this.audio.door();
  }

  // ------------------------------------------------------------------ rendering / quality

  private resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const profile = QUALITY_PROFILES[this.quality];
    const pr = Math.min(window.devicePixelRatio || 1, profile.pixelRatioCap) * profile.renderScale;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.composer?.setPixelRatio(pr);
    this.composer?.setSize(w, h);
  }

  private applyProfile(): void {
    const profile = QUALITY_PROFILES[this.quality];
    this.renderer.shadowMap.enabled = profile.shadows;
    this.env?.applyProfile(profile);
    this.camera.far = profile.drawDistance + 400;
    (this.scene.fog as THREE.FogExp2).density = 1.6 / profile.drawDistance;
    if (profile.bloom && !this.composer) {
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(window.innerWidth / 2, window.innerHeight / 2), 0.7, 0.5, 0.82));
      this.composer.addPass(new OutputPass());
    } else if (!profile.bloom && this.composer) {
      this.composer.dispose();
      this.composer = null;
    }
    this.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (m) (Array.isArray(m) ? m : [m]).forEach((mm) => (mm.needsUpdate = true));
    });
    this.applySettingsRuntime();
    this.resize();
  }

  private applySettingsRuntime(): void {
    const s = this.settings;
    this.audio.volumes = { master: s.masterVolume, music: s.musicVolume, sfx: s.sfxVolume };
    this.audio.applyVolumes();
    this.audio.setRadioStation(s.radioStation);
    if (this.rig) {
      this.rig.sensitivity = s.cameraSensitivity;
      this.rig.invertY = s.invertY;
    }
    if (this.car) this.car.physics.tractionControl = s.tractionControl;
    if (this.vehicle) this.vehicle.physics.tractionControl = s.tractionControl; // vehicles-any
    const isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
    const wantTouch = s.touchControls === 'on' || (s.touchControls === 'auto' && isTouch);
    this.input.touch = wantTouch ? this.touch : null;
    this.touch.setVisible(wantTouch && this.state !== 'menu');
  }

  private measure(dt: number): void {
    const f = this.fpsAcc;
    f.frames++;
    f.time += dt;
    if (f.time >= 0.5) {
      f.fps = f.frames / f.time;
      f.ms = (f.time / f.frames) * 1000;
      f.frames = 0;
      f.time = 0;
    }
  }

  /** 'auto' quality: after 3 s of gameplay, step the profile up/down once based on frame time. */
  private autoTuneQuality(dt: number): void {
    const a = this.autoQuality;
    if (a.done || this.settings.quality !== 'auto') return;
    a.time += dt;
    if (a.time < 1) return; // ignore warm-up
    a.frames++;
    a.sum += dt * 1000;
    if (a.time >= 4) {
      const next = adaptQuality(this.quality, a.sum / a.frames);
      a.done = true;
      if (next !== this.quality) {
        this.quality = next;
        this.applyProfile();
        this.hud.toast(`Graphics set to ${next.toUpperCase()} for smooth play`, '', 3);
      }
    }
  }
}

function idleInput(): InputState {
  return {
    moveX: 0, moveY: 0, lookX: 0, lookY: 0, throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false,
    sprint: false, jump: false, horn: false, enterExitPressed: false, interactPressed: false, pausePressed: false,
    resetPressed: false, cameraPressed: false, skipPressed: false,
  };
}

export type { SaveData };
