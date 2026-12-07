# PROJECT OVERDRIVE — Technical Architecture

Version 0.1 (2026-12-04) · Owner: Technical Director
Related: [GDD.md](GDD.md), [API.md](API.md), [ROADMAP.md](ROADMAP.md)

---

## 1. Platform decision

The brief targets Unreal Engine 5. The audit of the development machine on 2026-12-04 found:

| Requirement for UE5 C++ development | Dev machine | Result |
|---|---|---|
| UE5 install + Visual Studio 2022 C++ toolchain | Not installed | ✗ |
| DX12 GPU able to run Lumen and Nanite (RTX 2070 class or better) | Intel HD Graphics 620 (integrated) | ✗ |
| 8+ CPU cores for C++ and shader compiles | i5-7300U, 2 cores / 4 threads | ✗ (hours per build) |
| ~200 GB free disk | C: 36 GB, D: 103 GB | ✗ |
| Node.js, Python, Postgres | Node 22, Python 3.11, Postgres on :5433 | ✓ |

**Decision:** we build the **MIDNIGHT ESCAPE vertical slice on a web stack** that runs, and can be tested, on this machine. Designs, data formats and the backend stay engine-agnostic, so the **UE5 production path** (§9) remains open once capable hardware is available. Nothing in this document claims UE5-level fidelity for the slice.

---

## 2. Repository layout

```
/
├─ README.md                 Quick start, status, test commands
├─ docs/                     GDD, ARCHITECTURE, ROADMAP, ASSET_PLAN, API, BACKEND, BUILD, PERFORMANCE, RELEASE_CHECKLIST
├─ game/                     Game client + shared simulation + multiplayer test server (one npm package)
│  ├─ index.html             Single-player entry (MIDNIGHT ESCAPE)
│  ├─ mp.html                Two-player driving test entry
│  ├─ shared/                Simulation code with no DOM and no Three.js (runs in browser and Node)
│  │  ├─ physics.ts          Rapier init, fixed timestep, collision groups
│  │  ├─ math.ts             Allocation-light vector/quaternion helpers
│  │  ├─ vehicle/            VehicleConfig (handling profiles, upgrades), VehiclePhysics (raycast vehicle)
│  │  ├─ ai/HeatSystem.ts    Police heat state machine (pure logic)
│  │  ├─ economy.ts          Level formula, offline reward/upgrade/repair tables
│  │  └─ net/                protocol.ts (validated messages), arena.ts (shared MP arena layout)
│  ├─ src/
│  │  ├─ core/               Game (loop + MissionContext), Input, SaveSystem, Settings/quality profiles
│  │  ├─ world/              CityLayout (pure data), CityBuilder (meshes + colliders), Environment, Textures
│  │  ├─ player/             PlayerCharacter (kinematic controller), Humanoid (procedural anim), CameraRig
│  │  ├─ vehicle/            Car (physics + visual + interpolation), CarVisual (procedural models)
│  │  ├─ ai/                 AiDriver/LaneFollower, Traffic, Police, Pedestrians
│  │  ├─ mission/            MissionTypes, MissionRunner, missions/midnightEscape.ts
│  │  ├─ ui/                 Hud (incl. minimap), Menus, TouchControls, styles.css
│  │  ├─ audio/              AudioSystem (WebAudio synthesis)
│  │  ├─ fx/                 Particles (pooled point sprites)
│  │  ├─ net/                ApiClient (backend auth + sync)
│  │  └─ mp/                 Multiplayer test client
│  ├─ netserver/             Authoritative WebSocket server for the 2-player test (Node, uses game/shared)
│  └─ tests/                 Vitest: vehicle physics, heat, mission, save/economy/settings, city layout, netcode
└─ backend/                  NestJS + PostgreSQL service (separate npm package)
   ├─ src/{auth,profile,progress,missions,leaderboards,players,health,database,common}/
   ├─ migrations/            Ordered SQL migrations; scripts/migrate.js runner
   └─ test/                  Jest e2e (supertest) against a throwaway Postgres schema; unit specs live beside sources
```

`game/` and `backend/` are **independent packages** with no shared install, so either can be built, tested and deployed alone. They share only the HTTP contract in [API.md](API.md).

---

## 3. Game client (`game/`)

### 3.1 Stack

| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript (strict) | Type safety across sim, net and UI |
| Build | Vite | Fast dev server, ES modules, production bundling |
| Rendering | Three.js (WebGL2) | Mature, runs on integrated GPUs and mobile browsers |
| Physics | Rapier (`@dimforge/rapier3d-compat`, WASM) | Fast, stable rigid bodies. Same code in browser and Node. |
| Vehicle model | Custom raycast vehicle in `shared/vehicle` | Full control over drift feel. Runs on server and client. |
| Audio | WebAudio, synthesized | No asset licensing. Engine pitch follows RPM directly. |
| Tests | Vitest | Same TS toolchain as Vite |

Runtime dependencies: `three`, `@dimforge/rapier3d-compat`, `ws` (netserver only). Every visual and audio asset is generated procedurally (see ASSET_PLAN.md).

### 3.2 Game loop (`src/core/Game.ts`)

```
requestAnimationFrame →
  dt = min(0.1 s, frame delta); input.update(dt); handle edge-triggered actions (enter/exit, pause, garage…)
  while acc ≥ 1/60 (max 5 steps):
      player/vehicle input → traffic.think → police.think (LOS, heat) → car.preStep (VehiclePhysics)
      → world.step() → car.postStep → impacts/offences → missionRunner.update
  per frame: camera, pedestrians, spawning (1 Hz), dialogue, particles, GPS route (2 Hz), HUD, audio
  render with alpha = acc / (1/60) (car and character transforms interpolated)
```

- **Fixed 60 Hz simulation.** Physics, AI, the heat system and missions tick at a fixed step, so behaviour doesn't depend on frame rate.
- **Coupling:** systems are plain classes called in an explicit order from `Game`. Cross-system notifications use narrow callbacks (`police.onEvent`, `peds.onHit`, `traffic.onHorn`, `runner.onFinished`). There is no global event bus. Add one only when the callback list grows past what reads clearly.

### 3.3 Vehicle physics (`shared/vehicle`)

- Chassis: Rapier dynamic body with a box collider. Mass, a lowered centre of mass and box inertia (yaw ×1.15) come from `VehicleConfig`. CCD is on.
- Four wheels, each a downward ray against static geometry. Suspension is a spring-damper `Fz = k·compression + c·d(compression)/dt`, clamped ≥ 0.
- **Tyres:** each wheel computes the contact-point velocity in its own (steered) frame. Longitudinal force = drive + brake + rolling resistance/engine braking. Lateral force aims to cancel sideways velocity. The pair is limited by a **friction circle** `|F| ≤ μ·Fz`. Past the limit the tyre slides at `slideRatio` (78%) of it. That sliding produces drifts, and the per-wheel `slip` value drives smoke and squeal audio.
- Handbrake: rear μ × 0.42 plus rear brake force, so the rear steps out. Traction control (toggle in Settings) caps drive force below the grip limit. Turning it off allows power oversteer.
- Drivetrain: torque curve × gear ratio × final drive, automatic gearbox with shift cuts, rev limiter. Brake at standstill engages reverse unless the input sets `noReverse` (used by AI, parked units and the server's stale-input fallback).
- Nitro: torque multiplier plus a centre-of-mass thrust impulse, so the boost is felt even when grip-limited. Drifting refills the tank.
- Aero drag and speed² downforce. Mild self-righting torque when airborne. Flip detection for recovery.
- Damage: a per-step velocity change above `damageThreshold` (3.5 m/s, i.e. a collision) costs HP. Below 30% HP torque drops by 30%. At 0 the car is destroyed.
- `VehicleConfig` is pure data (Nightshade R, police interceptor, civilian sedan). `applyUpgrades()` derives engine/nitro/tyre stages.
- `tests/vehicle.test.ts` covers ride height, parked creep, acceleration and gears, braking distance, reverse, hold-without-reverse, cornering stability, steer direction, handbrake drift, nitro, wall-impact damage and upgrades.

### 3.4 AI

| System | Model |
|---|---|
| Lane graph | `CityLayout`: nodes at the 7×7 intersections, right-hand lanes offset 1.9 m, BFS routing. |
| Driving | `AiDriver`: pure-pursuit steering to a look-ahead point, speed control that slows for turns and obstacles, stuck detection with a reverse-and-turn recovery. `LaneFollower` walks the lane graph (random turns, or a planned route). |
| Traffic | Full `VehiclePhysics` cars on lanes. Corridor look-ahead for cars, the player and pedestrians. Yield to sirens by pulling right and slowing. Honk when blocked. A heavy impact turns them into a stopped wreck for 6–10 s. Recycled around the player (spawn 70–230 m, despawn > 260 m). |
| Pedestrians | Instanced crowd (6 draw calls total) walking sidewalk loops with idle pauses. They flee along the loop away from fast approaching cars, horns, sirens and crashes. Vehicles knock them down (proximity + speed). No physics colliders. |
| Police | `PoliceSystem`: real physics cars. Patrol → pursue (direct intercept with velocity lead when visible within 55 m, otherwise routed through the lane graph to the player's nearest node) → search (drive to the last known position, then sweep) → despawn when clear. LOS = staggered raycasts against static geometry (110 m). Roadblocks at heat ≥ 3 when the mission enables them: two parked units across the intersection 100–175 m ahead along the player's velocity, with a ~4 m gap. |
| Heat | `shared/ai/HeatSystem` (pure, unit-tested): heat level, phase (clear/pursuit/search/busted), last known position, escape cooldown (no LOS *and* every unit beyond the escape radius; hiding in The Cellar doubles the rate), busted timer, escalation every 60 s of continuous pursuit (heat 3 max). Offences: hitting a pedestrian (heat 2 if witnessed, otherwise heat 1 after a 5 s witness call), ramming police (2), speeding past a patrol that sees you (1). |

### 3.5 Mission runtime

`MissionRunner` interprets `MissionDef` data (GDD §10): stages with one objective each (`cutscene`, `enterVehicle`, `reach` with optional hold time and no-heat requirement, `loseHeat`), `onStart`/`onComplete` actions (`dialogue`, `setHeat`, `spawnAmbush`, `roadblocks`, `notify`, `collectItem`), checkpoints, a time limit that pauses during cutscenes, and fail conditions (vehicle destroyed, busted, time up, player killed). The game implements `MissionContext`. Objective and action types are a typed union handled in a `switch`. A new mission is a new data file; a new objective type is a small code change in one place. `tests/mission.test.ts` covers it with a fake world.

### 3.6 Save system

- **Offline-first.** `SaveSystem` keeps a versioned JSON save in `localStorage` (v2). `migrate()` upgrades v1 and clamps every field, so corrupt or hand-edited saves can't crash the game or inject impossible values. It holds cash, REP, XP, mission records (completed, attempts, best time), car state (health, paint, upgrades), stats and the sync outbox. It works with no storage at all (private mode). The save point is The Cellar: sessions always start there.
- **Online sync (optional).** Mission completions go into an outbox `{missionId, runId, durationMs}`, posted after sign-in or at session start. The server answers with the authoritative online profile. The leaderboard entry is posted after the completion, with the same `runId`. An expired session (401) clears the token, 4xx rejections are dropped from the outbox, and network errors keep the item for retry. **The online profile is the source of truth for online features. The local profile is authoritative for offline play.** The two balances are never merged by trusting client totals.

---

## 4. Backend (`backend/`)

| Concern | Choice |
|---|---|
| Framework | NestJS 11 (modules: auth, profile, missions, progress, leaderboards, players, health, database) |
| Database | PostgreSQL (`DATABASE_URL`). Plain SQL migrations applied by `scripts/migrate.js`, tracked in `schema_migrations`. |
| DB access | `pg` pool, parameterized queries only. Reward crediting happens in one transaction, idempotent on `(player_id, run_id)`. |
| Auth | Node `crypto.scrypt` password hashing. JWT access tokens (`@nestjs/jwt`, `JWT_EXPIRES_IN`, default 24 h) with the secret from env. No refresh tokens yet. |
| Validation | `class-validator` DTOs with a global `ValidationPipe` (whitelist, forbidNonWhitelisted), so a client-sent `cash` field is rejected |
| Rate limiting | `@nestjs/throttler`: auth 10/min/IP, writes 30/min/player (in memory, per instance) |
| Logging / errors | Nest's built-in logger and default exception handling. Request IDs and a structured error filter are not implemented yet (Milestone 12). |
| Tests | Jest unit specs (mocked DB) + supertest e2e against the real Postgres in a throwaway `test_<random>` schema |
| Redis | **Deferred** (no Docker daemon on the dev machine). Planned for matchmaking state, session cache and distributed rate limits in Milestone 10. Nothing in the slice needs it. |

**Tables:** `players`, `missions` (server-side reward catalogue), `mission_completions` (unique `(player_id, run_id)`), `leaderboards` (optionally bound to a mission), `leaderboard_entries` (unique `(player_id, run_id)`), `schema_migrations`. Details are in [BACKEND.md](BACKEND.md) and the contract in [API.md](API.md).

---

## 5. Trust model and security

| Data | Authority | Enforcement |
|---|---|---|
| Online cash, REP, XP | Server | The client reports events only. The server looks rewards up in the `missions` table. |
| Mission completion | Server | Idempotent on `runId`. `minDurationMs ≤ durationMs ≤ 2 h`. Rate limited. The duration itself is still client-reported. |
| Leaderboards | Server | Mission-bound boards accept only a `runId` the server already recorded for that player, and store the recorded duration (the client's time must match it). Full replay validation is planned for Milestone 10. |
| Multiplayer positions | netserver | Clients send **inputs only**, clamped and sequence-checked (replays dropped), at most 120 msgs/s (3 violations → disconnect), with a 1 KB max payload. The server simulates and broadcasts state. |
| Offline save | Client | Never trusted by the server. Can be edited locally without affecting online data. |

Other rules: secrets only in env vars (`.env` is git-ignored); parameterized SQL; CORS limited to the client origin; HTTPS/WSS in deployment (see BUILD.md).

---

## 6. Graphics quality profiles

Values from `src/core/Settings.ts` (`QUALITY_PROFILES`):

| Setting | Low | Medium | High |
|---|---|---|---|
| Pixel ratio cap × render scale | 1 × 0.75 | 1 × 1.0 | 1.5 × 1.0 |
| Antialiasing | Off | Renderer MSAA | Renderer MSAA |
| Shadows | Off | 1024² directional (PCF) | 2048² directional (PCF) |
| Pooled street-lamp point lights | 2 | 4 | 6 |
| Traffic cars / pedestrians | 7 / 10 | 11 / 18 | 15 / 24 |
| Draw distance (fog density = 1.6 / d) | 320 m | 480 m | 700 m |
| Bloom (UnrealBloomPass) | Off | Off | On |
| Particle budget | 150 | 300 | 600 |

**Techniques used at every tier:**
- All buildings merged into one mesh, with a canvas facade texture (albedo plus an emissive map for lit windows).
- Instancing for lamps, light pools, road markings, trees, containers, bollards and the pedestrian crowd.
- A small image-based environment map (PMREM of a procedural room, intensity 0.24), so PBR paint and asphalt read at night.
- A pool of point lights reassigned to the street lamps nearest the camera.

**Auto quality:** the starting tier is Low on touch devices, High with ≥ 8 logical cores, otherwise Medium. After 4 s of play the average frame time is measured once. Over 24 ms steps down one tier; under 11 ms (from Low) or 9 ms (from Medium) steps up one. A continuous governor (render-scale stepping, hysteresis) is planned. Measured numbers are in [PERFORMANCE.md](PERFORMANCE.md).

---

## 7. Mobile architecture

- **Touch controls** (`ui/TouchControls`): a DOM overlay that tracks each pointer separately (multi-touch).
  - Driving: virtual stick (steer), GAS, BRAKE (reverse), DRIFT (handbrake), NOS, EXIT, ACT.
  - On foot: stick, look-drag area, JUMP, RUN, ENTER, ACT.
  - Pause and reset sit top right.
  - Shown when the device reports a coarse pointer or touch support, or when forced on in Settings.
- **Input abstraction:** keyboard, gamepad (standard mapping, dead zones) and touch all write into one `InputState`, so gameplay code never knows the device. HUD prompt glyphs follow the last-used device.
- **Layout:** `.has-touch` rearranges the HUD (smaller minimap top right, centred speedometer). Safe-area insets are respected. Touch targets are 66 px (48 px for system buttons).
- **Performance:** Low is the default profile on touch devices. Not implemented yet: a frame cap on battery saver, thermal-throttling detection and texture compression. These are Milestone 11 items.
- **Production mobile (UE5):** native Android and iOS builds with ASTC textures, the mobile forward renderer and device-profile buckets (see §9).

---

## 8. Multiplayer test (`game/netserver`)

```
Client A ──inputs 60 Hz──►┐                         ┌──► snapshots 20 Hz ──► Client A
Client B ──inputs 60 Hz──►┤  netserver (Node, ws)   ├──► snapshots 20 Hz ──► Client B
                          │  Rapier world @ 60 Hz    │
                          │  shared/VehiclePhysics   │
                          └─────────────────────────┘
```

- **Authoritative:** the server owns the physics world (`shared/net/arena.ts`) and simulates every car from the latest validated inputs. Clients never send positions.
- **Protocol** (`shared/net/protocol.ts`, JSON):
  - Client → server: `hello{name, token?}`, `input{seq, th, br, st, hb, ni}`, `ping{c}`, `reset`.
  - Server → client: `welcome{id, token, tick, reconnected}`, `snap{tick, ack, cars[{id, name, color, connected, s: VehicleSnapshot}]}`, `pong`, `full`, `error`.
  - `parseClientMsg()` validates and clamps every field, and rejects unknown types and payloads over 512 characters.
- **Sessions:** at most 2 players; a third connection receives `full`. A dropped player keeps their car for 15 s and can reclaim it with the session token. Inputs older than 500 ms decay to a hold-brake, so a lagging client can't leave a car on full throttle.
- **Client:** renders every car **interpolated 100 ms behind** the snapshot clock, reconnects with exponential backoff, and shows RTT. The local car also renders from snapshots, so its input latency is RTT + 100 ms. That's fine on LAN or localhost and is a known limitation.
- **Deferred to Milestone 10:** client-side prediction with reconciliation, binary delta-compressed snapshots, lag compensation, dedicated-server orchestration and matchmaking (backend + Redis), and sessions tied to user accounts.
- **Isolation:** the netserver is a separate process and page, and single-player never loads netcode. Single-player's only network use is the optional backend API: a health check at boot, then sign-in and sync.

---

## 9. UE5 production path

### 9.1 System mapping

| Slice system (web) | UE5 production equivalent |
|---|---|
| Custom raycast vehicle (`shared/vehicle`) | **Chaos Vehicles** (`UChaosWheeledVehicleMovementComponent`), with tire and torque curves ported from `VehicleConfig` data. Custom C++ drift assist layer. |
| Procedural district, chunk merge | **World Partition** + **Data Layers**, HLODs, **PCG framework** for city blocks, **Nanite** for static meshes on PC |
| Three.js lighting | **Lumen** (PC high), baked/stationary lighting and screen-space GI on low-end PC and mobile, **Virtual Shadow Maps** on PC |
| Character controller | `ACharacter` + **Character Movement Component**, Motion Matching / Animation Blueprint, Motion Warping for vault and climb |
| Abilities (nitro, takedowns, gear) | **Gameplay Ability System** (attributes: Health, Stamina, Nitro, VehicleHP) |
| Input abstraction | **Enhanced Input** (contexts: OnFoot, Driving, Menu, Touch) |
| UI (DOM) | **Common UI** + UMG with platform-aware input routing |
| Traffic and pedestrians | **Mass Entity / Mass AI** (MassTraffic-style lane graph from ZoneGraph, MassCrowd for pedestrians) |
| Police AI | **StateTree** or Behavior Trees + EQS for roadblocks and search, Smart Objects for patrol stops |
| Mission runtime | `UMissionDefinition` **DataAssets** + a C++ mission subsystem. Same schema as GDD §10. |
| Particles | **Niagara** |
| Audio | **MetaSounds** (engine granular/synth), or Wwise if licensed |
| Multiplayer | **Dedicated servers**, Replication (Iris), Chaos networked physics/prediction for vehicles, Online Subsystem + our backend |
| Saves | `USaveGame` locally + backend sync (same API) |

### 9.2 UE5 module layout

| Module | Type | Contents |
|---|---|---|
| `OverdriveCore` | Runtime | Game instance, subsystems, save system, settings and scalability, event bus, shared types |
| `OverdriveVehicles` | Runtime | Vehicle pawn base, handling profiles (DataAssets), drift assist, damage, nitro (GAS), customization |
| `OverdriveAI` | Runtime | Heat subsystem, police StateTree tasks, Mass traffic and crowd processors, roadblock spawner |
| `OverdriveMissions` | Runtime | Mission definitions, runtime state machine, objectives, actions, checkpoints, rewards |
| `OverdriveUI` | Runtime | Common UI screens, HUD widgets, minimap, touch layouts |
| `OverdriveOnline` | Runtime | Backend HTTP client, auth, sync outbox, sessions, matchmaking, leaderboards |
| `OverdriveEditor` | Editor | Mission validators, lane-graph tools, handling tuning UI |

Dependency direction: `Core ← Vehicles/AI/Missions ← UI`, `Online` depends only on `Core`. Gameplay never calls `Online` directly; it goes through events and the sync outbox, which keeps single-player working offline.

### 9.3 Hardware required for UE5 production

| Role | Minimum workstation |
|---|---|
| Engineer | 12+ core CPU, 64 GB RAM, RTX 3070 / RX 6800 or better, 2 TB NVMe, VS 2022 |
| Artist | 8+ cores, 64 GB RAM, RTX 3080 or better, 2 TB NVMe |
| Build farm | Horde or Jenkins agents, shared DDC, Perforce or Git LFS server |
| Test devices | Mid and low Android (Adreno 6xx/7xx, Mali-G7x), iPhone 12 or later, Steam Deck-class PC |

### 9.4 What transfers vs. what is rewritten

| Transfers directly | Rewritten in UE5 |
|---|---|
| GDD, story, mission definitions (JSON → DataAsset import script) | Rendering and all visual assets (procedural placeholders → production art) |
| Handling profile *numbers* and tuning learnings | Vehicle physics code (→ Chaos Vehicles + custom assists) |
| Heat system rules and AI state machines (as design) | AI implementation (→ Mass AI, StateTree) |
| Economy tables, level formula, reward catalog | UI (→ Common UI) |
| Backend (NestJS + Postgres) and API contract, unchanged | Netcode (→ UE replication and dedicated servers) |
| Test cases (as specifications) | Audio implementation (→ MetaSounds/Wwise) |

---

## 10. Testing and quality

| Layer | Tooling | What is covered today |
|---|---|---|
| Shared sim + game logic | Vitest (`game/tests`, 47 tests) | Vehicle physics (ride height, creep, acceleration, gears, braking, reverse, hold, cornering, steer direction, drift, nitro, impact damage, upgrades); heat (pursuit, search, escape radius, cooldown, hiding, busted, escalation); mission runner (full Midnight Escape run, heat-gated garage, checkpoints, retry, time limit); save (round trip, idempotent rewards, corruption/migration, no-storage); economy; settings; city layout (connectivity, routing, lanes, lots vs roads, locations) |
| Netserver | Vitest (`tests/net.test.ts`) | Protocol validation/clamping; a live server with two WebSocket clients: join, authoritative movement, third player rejected, reconnect with token, replayed inputs ignored |
| Backend | Jest unit + supertest e2e against Postgres | See BACKEND.md |
| Client (browser) | Playwright scripts in `game/e2e/` (`npm run e2e`, needs dev server) | Boots on the real GPU, plays menu → intro → walk → enter car → drive → drift → pickup → ambush → pursuit/roadblocks → pause → free roam → garage; fails on any console error. `e2e/perf.mjs` measures frame time per feature/profile. |
| Performance | In-game FPS overlay (Settings → Show FPS: fps, frame ms, quality tier) + `e2e/perf.mjs` | Numbers in PERFORMANCE.md |
