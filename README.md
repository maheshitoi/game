# PROJECT OVERDRIVE

An original open-world action-racing game. This repository holds the **MIDNIGHT ESCAPE vertical slice**: a playable night-time district (Harrow Point), one protagonist (Rio Vance), the Aurex Nightshade R plus every traffic car to steal, combat, a living crowd, police pursuits, a day/night cycle with weather, and a 4-mission story. Alongside it are a NestJS + PostgreSQL backend and a two-player authoritative multiplayer test.

The slice runs in the browser (TypeScript, Three.js, Rapier physics). The development machine has no UE5 toolchain and only an Intel HD 620 iGPU, so Unreal Engine 5 is the production target for Phase B. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) §1 and §9.

## Quick start

Requirements: Node 22+, PostgreSQL (only for online features).

```bash
# game (single player works with no backend)
cd game
npm install
npm run dev                 # http://localhost:5173

# optional: backend for accounts, sync and leaderboards
cd backend
npm install
cp .env.example .env        # set DATABASE_URL and JWT_SECRET
npm run migrate
npm run start:dev           # http://localhost:3000/api/health

# optional: 2-player driving test
cd game
npm run netserver           # ws://localhost:8090, then open http://localhost:5173/mp.html in two windows
```

## Controls

Every action has its own key and button. The only shared inputs are on-foot/driving pairs that can never be active at the same time (move/drive, jump/handbrake, sprint/nitro, and on a pad RT/LT fire/aim vs throttle/brake). In-game: **Settings → Controls**.

| Action | Keyboard / mouse | Controller | Touch |
|---|---|---|---|
| Move / drive | WASD / arrows (S brakes, then reverses) | LS, RT throttle / LT brake | Left stick, GAS / BRAKE |
| Camera | Mouse (click the game to capture) | RS | Drag right half |
| Jump / handbrake | Space | A | JUMP / DRIFT |
| Sprint / nitro | Shift | B | RUN / NOS |
| Enter / exit / steal car | F | Y | ENTER / EXIT |
| Interact (garage at The Cellar) | E | D-pad ▼ | ACT |
| Fire / aim (on foot) | Left / right mouse | RT / LT | FIRE / AIM |
| Cycle weapon · pick weapon | Wheel or Q · 1–3 | D-pad ◀ ▶ | SWAP |
| Reload | R | X | RELOAD |
| Recover car | Backspace | RB | RESET |
| Horn | H | LB | – |
| Car camera (chase / hood / cockpit) | C | R3 (RS click) | – |
| Phone | T | D-pad ▲ | phone button |
| Map | M | Back | phone → Map app |
| Pause / skip cutscene | Esc (P also pauses) | Start / A | II / tap |

Inside the phone and the map, arrows/WASD navigate, Enter selects, Esc/Backspace goes back (pad: A select, B back).

## What's in the slice

- **On foot:** kinematic character controller (walk, run, sprint with stamina, jump), skinned characters, orbit camera with collision.
- **Combat:** fists, pistol and SMG; aim camera, hitscan with spread and recoil, bullet decals, reloads, ammo; pedestrians and officers can be knocked down; police return fire; gunfire raises heat.
- **Driving:** raycast vehicle with suspension, a friction-circle tyre model, handbrake drifts, auto gearbox, nitro, smoke and fire, recovery. Chase, hood and **cockpit** cameras (the Nightshade's steering wheel turns).
- **Any car:** steal parked cars, carjack traffic and police cars; the horn makes traffic yield.
- **Car realism:** mesh deformation, cracked glass and smashed lamps on impact (repair restores them); headlights and tail lights follow the time of day; turn indicators on traffic and patrol cars before junction turns; hazards on wrecks; wet paint in rain.
- **World:** a 6×6-block district with docks and a safehouse, PBR materials, a **day/night cycle** and **dynamic weather** (clear, cloudy, rain, storm with lightning, fog), street lamps, zebra crossings, benches, 3 graphics profiles with auto selection.
- **Living crowd:** people cross at zebra crossings when the road is clear, talk in groups, sit on benches, browse shop windows, text and phone. On a threat they flee in a cone away from it (some cower), and a witness phones the police.
- **Police:** patrol, line-of-sight detection, pursuit, search, roadblocks, busted.
- **Phone and map:** the RELAY phone (contacts: Mara starts jobs, Tamsin delivers the Nightshade, Odessa gives hints; messages; jobs) and a full-screen map with waypoints and a GPS route.
- **Story:** 4 data-driven missions with cutscenes, subtitles, checkpoints, a rival race, retries and rewards; garage upgrades and paint.
- **Progression:** offline save (cash, reputation, XP/level, upgrades, paint, repairs) and optional online sync that the server validates.
- **Audio:** recorded engine layers, SFX, radio and pursuit music.
- **Input:** keyboard and mouse, gamepad, on-screen touch controls.
- **Multiplayer test:** authoritative server, 20 Hz snapshots, interpolation, reconnect.

Not in the slice: climbing and parkour, stealth, client-side prediction, native mobile builds. The full scope is planned in [docs/ROADMAP.md](docs/ROADMAP.md).

## Tests

```bash
cd game && npm test               # 144 Vitest tests (12 files): physics, heat, mission, save, city, netcode, combat, car damage, pedestrians, ...
cd game && npm run e2e            # browser smoke test: plays mission 1 (needs a dev or preview server; BASE_URL)
cd game && npm run e2e:features   # one pass over every feature: steal, time/weather, pistol, crowd, map, phone, crash, cockpit, gamepad
cd game && npm run e2e:perf       # frame times while driving on Low / Medium / High (QUALITIES=low,medium)
cd game && npm run e2e:mp         # 2-client multiplayer test (needs dev + netserver)
cd backend && npm test            # unit tests
cd backend && npm run test:e2e    # API tests against Postgres in a throwaway schema
```

## Documentation

| Doc | Contents |
|---|---|
| [GDD](docs/GDD.md) | Game design: world, systems, economy, story (THE LAST RUN), slice spec |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | Tech decisions, code layout, systems, trust model, quality profiles, UE5 path |
| [ROADMAP](docs/ROADMAP.md) | 12 milestones with exit criteria and current status |
| [ASSET_PLAN](docs/ASSET_PLAN.md) | Asset pipeline, budgets, licensing, fictional brands |
| [API](docs/API.md) / [BACKEND](docs/BACKEND.md) | Backend contract, schema, setup, security |
| [BUILD](docs/BUILD.md) | Build and deployment |
| [PERFORMANCE](docs/PERFORMANCE.md) | Measured performance on the reference iGPU |
| [RELEASE_CHECKLIST](docs/RELEASE_CHECKLIST.md) | Slice release checklist |

All code, story, names and brands are original. Third-party art and audio (cars, characters, city textures, audio) are credited per area in `game/public/assets/<area>/CREDITS.md` and on the in-game Credits screen. The character bodies and animations are Mixamo assets: see the licence caveat in `game/public/assets/characters/CREDITS.md`.
