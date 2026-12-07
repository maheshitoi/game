# PROJECT OVERDRIVE — Development Roadmap

Version 0.1 (2026-12-04) · Owner: Producer
Related: [GDD.md](GDD.md), [ARCHITECTURE.md](ARCHITECTURE.md)

## Ground rules

- Every milestone ends with a **working, testable build** and a milestone report: completed work, files changed, features that work, tests run, known issues, performance results, next milestone.
- No feature is reported "done" unless it runs in the build. Fallbacks and limitations are written down.
- Phase A (web vertical slice) runs on the current dev machine (Intel HD 620, 2-core CPU). Phase B (UE5 production) **requires the hardware in ARCHITECTURE §9.3** and starts only once that hardware is in place.
- Performance reference for Phase A: Intel HD 620, Chrome, 1920×1080, Medium profile. Target is ≥ 30 fps sustained and 60 fps on Low.

## Phase A: MIDNIGHT ESCAPE vertical slice (web)

Milestones 1–7 are delivered in **reduced form** as the vertical slice: one district, one car, one mission. Their full-scope versions return in Phase B.

| # | Milestone | Slice scope (reduced) | Exit criteria | Testable build |
|---|---|---|---|---|
| 1 | Project foundation & technical architecture | `game/` (Vite + TS + Three.js + Rapier), `backend/` (NestJS + Postgres), docs, git layout, test runners | `npm run build` and `npm test` pass in both packages. Backend `/api/health` reports db `up`. | Empty scene with sky at 60 fps. Backend health endpoint. |
| 2 | Character controller & camera | Walk, run, jump, third-person orbit camera, interaction prompt | Player can't fall through the world or walk through buildings. Camera never clips inside walls in the test map. | On-foot test in the district |
| 3 | Vehicle physics & driving | Raycast vehicle: acceleration, braking, steering, handbrake drift, nitro, auto gears, damage, recovery. Enter/exit. | Vitest: accelerates, brakes to stop, turns, drifts, rests stably. Manual: drifts a 90° corner on purpose. | Drive the Nightshade R |
| 4 | First playable district | Harrow Point: road grid, lane graph, buildings, streetlights, docks, The Cellar safehouse, night lighting, quality profiles | Medium ≥ 30 fps on HD 620. No holes or invisible walls on drivable roads. | Free roam |
| 5 | Traffic & NPC AI | Lane-following traffic, sidewalk pedestrians, flee and crash reactions | 30 min free roam with no stuck traffic jams lasting more than 30 s | Free roam with life |
| 6 | Police pursuit | Heat 0–3, detection, pursuit, roadblocks, search, escape, busted | Vitest on heat state machine. Manual: escape at heat 3 is possible and so is getting busted. | Free roam with police |
| 7 | Mission framework & first story mission | Data-driven mission runtime, MIDNIGHT ESCAPE (GDD §15), rewards, local save/load, optional online sync, touch controls, 2-player netserver test | Mission completable start to finish on keyboard, gamepad and touch. Sync to backend is idempotent. Two browsers drive in the MP arena. | **Vertical slice v1** |

**Phase A deliverables:** playable PC browser build, mobile-browser touch build (Low profile), backend with tests, MP test arena, docs set, performance report, slice release checklist.

### Phase A status (2026-12-04)

| # | Exit criteria status |
|---|---|
| 1 | ✅ Both packages build and pass tests. `/api/health` reports db up. |
| 2 | ✅ Walk/run/sprint/jump, orbit camera with collision pull-in, prompts. Wall and fall-through checks are manual only (no automated test yet). Climbing and parkour are **not in the slice**. |
| 3 | ✅ Covered by 12 vehicle physics tests. The "drift a 90° corner on purpose" check still needs a human playtest. |
| 4 | ✅ Medium holds 59–61 fps on HD 620 at 1280×720 while driving (see PERFORMANCE.md). 2026-12-07: Low 60 fps and Medium 46 fps (median) with the full feature set. Not yet measured at 1920×1080. |
| 5 | ⚠️ Traffic, pedestrians and reactions run. The 30-minute "no stuck jams" soak test has **not been run**. |
| 6 | ✅ Heat state machine tests pass. In the browser test, the ambush spawns 4 units and roadblocks deploy. Escape and busted are tested in logic; a human playtest of both is still needed. |
| 7 | ⚠️ The browser smoke test completes the mission start to finish on keyboard input, but it **teleports** the car for the long drive legs. Gamepad and touch are implemented but not yet tested on real devices. Sync is idempotent (verified against the real backend). Two browsers drive in the MP arena (automated). |

### Integration pass (2026-12-07)

Delivered and verified in the production build:
- **Living crowd:** pedestrians cross at zebra crossings when no car is close, talk in groups, sit on benches (68 benches), browse shop windows, text and make calls.
  - On a threat they flee in a cone away from it, and some cower.
  - Witnesses phone in hit-and-runs and gunfire.
  - The male civilian body is now derived in code from the woman body, and `man.glb` (unclear licence) is gone.
- **Car realism:**
  - Traffic and patrol cars use turn indicators, and wrecks run their hazards.
  - Lights follow the time of day, and paint looks wet in rain.
  - The cockpit camera works, with a turning steering wheel.
  - Mid-speed crashes dent more.
  - The car shader compile errors are fixed.
- **Zebra crossings** now lie across the road. They were rotated 90° before.
- **Input:** bindings de-conflicted so that every action has its own key and button. The Controls screen and README match.
  - Reload: R, pad X.
  - Recover car: Backspace, pad RB.
  - Interact on a pad: D-pad ▼.
  - Map on a pad: Back (no more tap/hold split).
  - Horn on a pad: LB.
  - Weapon cycle on a pad: D-pad ◀ ▶.
- **Tests:** 144 Vitest tests.
  - The new `npm run e2e:features` covers stealing a car, time and weather, the pistol, crowd panic, a map waypoint, the Tamsin call, crash deformation, the cockpit camera and gamepad bindings.
  - `e2e/perf.mjs` now measures Low too.
- **Performance:** Low 60 fps (median), Medium 46 fps on the HD 620 at 720p (see PERFORMANCE.md).

Next:
1. Get a licensed realistic male body, then replace the Mixamo bodies and animations before any commercial release. One candidate is Quaternius Universal Base Characters (CC0); it needs a manual itch.io download and a bone-name table.
2. Run a 30-minute free-roam soak test (traffic jams, crowd, memory) and a human playtest of the full story on keyboard, gamepad and touch.
3. Stop a quality-profile switch from hitching: precompile the other profile's shaders in the background, or apply an Auto-quality change only at a loading moment.
4. Decide whether police use indicators in a pursuit, and whether a garage repair should also fix a stolen car.
5. Find the source of the long dark or red pole that shows across some roads in screenshots. It is city geometry, not from the car code.
6. Tune hit-and-run reporting in playtests. It now needs a witness within 35 m.

## Phase B: Production (UE5)

Gate to enter Phase B: slice playtest goals met (GDD §15.2), UE5 workstations and build infrastructure available, team staffed.

| # | Milestone | Scope | Exit criteria | Testable build |
|---|---|---|---|---|
| 8 | Vehicle garage & progression | Garage UI, purchases, upgrades, tuning, PI, levels and skill tracks, economy tables from GDD §8. UE5 project bootstrap (modules per ARCHITECTURE §9.2) and slice systems ported. | Slice mission playable in UE5. Upgrades measurably change handling (telemetry). Economy simulation shows no grind wall before level 25. | UE5 slice + garage |
| 9 | Main campaign & world expansion | All 6 regions (World Partition), chapters 1–8, branching and 4 endings, world events, collectibles, day/night, weather | Campaign completable on every branch (QA branch matrix). Streaming hitches < 50 ms on reference PC. | Content-complete single-player |
| 10 | Multiplayer & dedicated servers | Dedicated authoritative servers, client prediction, reconnection, matchmaking (Redis), parties, friends, leaderboards, co-op heists, anti-cheat validation | 8-player race at 150 ms RTT / 2% loss plays correctly. Load test of 1,000 concurrent backend users. Single-player still works with the backend offline. | Online beta build |
| 11 | Mobile port & optimization | Android and iOS builds, touch UI, device profiles (low/mid/high), ASTC, LOD/HLOD, thermal governor | Mid-tier device: 30 fps sustained over 20 min with no thermal throttling below 25 fps. Install < 4 GB initial. | Mobile beta |
| 12 | QA, beta & release prep | Regression suite, crash reporting, compliance (store and ratings), localization, accessibility pass, live-ops tooling | Zero A-class bugs. Crash-free sessions ≥ 99.5%. Release checklist signed. | Release candidate |

## Risk register (top)

| Risk | Impact | Mitigation |
|---|---|---|
| Dev hardware can't run UE5 | Blocks Phase B | Phase A on web. Hardware procurement is the Phase B gate. |
| Handling feel doesn't transfer to Chaos | Rework in M8 | Keep handling data-driven. Write telemetry-based feel tests (stopping distance, lateral g, drift angle) and match them across engines. |
| Scope (6 regions) | Schedule | Ship regions in priority order. Mountain and desert can move to post-launch. |
| Cheating in online modes | Trust | Server authority from day one. No client-sent currency or results. |
| Mobile thermals | Ratings | Thermal governor, 30 fps cap, profile buckets, early device testing (M8 onward) |
