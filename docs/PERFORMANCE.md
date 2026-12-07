# Performance Report: MIDNIGHT ESCAPE slice

Measured 2026-12-04 on the reference dev machine.

| | |
|---|---|
| GPU | Intel HD Graphics 620 (ANGLE / Direct3D 11) |
| CPU | Intel Core i5-7300U (2 cores / 4 threads) |
| RAM | 16 GB |
| Browser | Chromium 140 (Playwright, GPU enabled), 1280×720 viewport, 60 Hz vsync |
| Method | `game/e2e/perf.mjs` drives the Nightshade R down a city avenue and records 150 consecutive `requestAnimationFrame` intervals per configuration |

## Results

| Configuration | Avg frame | FPS | p95 frame |
|---|---|---|---|
| Medium (default for this machine), straight driving | 16.9 ms | 59 | 16.8 ms |
| Medium, handbrake drift with tyre smoke | 16.4 ms | 61 | – |
| High (2048² shadows + bloom), straight driving | 19.9 ms | 50 | 33.4 ms |
| High, drift | 19.2 ms | 52 | – |

Medium is vsync-locked. Turning features off one at a time (lamp lights, shadows, environment map, headlight, half resolution) didn't change it measurably, so this machine has headroom on Medium at 720p.

The browser smoke test logs lower spot readings (around 48 fps) right after crashes and drifts. Those samples include shader warm-up for newly visible materials and the particle bursts from the crash.

**Fix made during measurement:** the first build dropped to about 42 fps while drifting because of tyre-smoke overdraw (large overlapping sprites). Smoke now comes only from the rear tyres, at a lower rate and with smaller, alpha-faded sprites, and drifting is back at 61 fps.

## 2026-12-05: after the realism pass (real cars, characters, PBR city, audio)

Same machine, idle, production build served by `vite preview`, measured with `e2e/perf.mjs`.

| Configuration | FPS | Notes |
|---|---|---|
| Low (Auto picks this on the HD 620) | 48 avg, 90% of frames on time | still has the PBR city, the real cars and the skinned crowd |
| Medium | 36–39 avg; 56 spot reading in the smoke test | 90% resolution, 3 lamp lights, 12 pedestrians, shadows at 30 Hz, no window interiors |
| High | 18–24 | meant for discrete GPUs |

Where a Medium frame goes on this iGPU:
- **GPU:** about 15 ms for a full frame. The sky now draws last, which saved about 3 ms.
- **People:** skinned characters cost about 4 ms.
- **Physics:** about 2 ms per step. A slow frame needs two steps, so it gets slower still.
- **Bottleneck:** the 2-core CPU and the GPU each sit near the 16.7 ms budget.

Next levers: GPU skinning LOD or impostors for distant pedestrians, a cheaper facade shader variant for Medium, and fewer physics steps for cars far from the player.

## 2026-12-07: integration pass (crowd life, car realism, combat, phone/map, day/night + weather)

Same machine, nothing else running, production build served by `vite preview`. `e2e/perf.mjs` now measures **every** profile and does one unlogged warm-up drive first. Before this pass it skipped Low, and its "medium" run never actually applied the profile. Each row is the median of 3 runs (150 frames straight, 90 frames drifting with tyre smoke), 1280×720, the mission's start area with its traffic, crowd and police.

| Configuration | Straight (avg) | Drift (avg) | p95 straight | The 3 runs (straight / drift) |
|---|---|---|---|---|
| Low (Auto picks this on the HD 620) | **60 fps** (16.8 ms) | **58 fps** (17.2 ms) | 16.8 ms | 50/60/60 · 58/58/59 |
| Medium | **46 fps** (21.7 ms) | **48 fps** (20.7 ms) | 33.4 ms | 43/48/46 · 43/48/49 |
| High (single run) | 30 fps | 29 fps | 50 ms | meant for discrete GPUs |

Other readings from the same session:
- `e2e/features.mjs` on Low: 48–54 fps on the in-game meter at the end of the run (crowd panicking, police active).
- `e2e/smoke.mjs` spot reading while driving: 50 fps.
- On foot with the living crowd (from the crowd pass, `e2e/npc-perf.mjs`): Low 57 fps, Medium 49 fps.
- Night driving with car beams (from the car pass): Low 59 fps, Medium 40 fps. The beams cost nothing measurable.

**Variance.** The 2-core CPU makes single runs noisy. Two of the 9 Low runs in this session had sustained dips: one straight run at 35–41 fps and one drift at 30–38 fps.
- An A/B pass turned off tyre smoke, car denting, the crowd, traffic, police and audio one at a time. None of them reproduced or removed the dips on demand, and re-runs with everything on were back at 58–60 fps.
- A CPU profile of the slow runs showed shader compiles (`getProgramInfoLog`, about 11% of samples). Logging the program list showed these happen only in the first frames after a quality-profile switch, which changes the shader defines so every material recompiles once.
- No programs are created or released in steady play. In a normal session the profile is fixed at boot and compiled while loading.
- The remaining dips look like OS or background CPU contention.

**Low stays at or above 45 fps in the median, so no new quality gate was added.**

Cost limits already in place, by profile:
- **Car beams:** Low draws only the road light pools within 55 m. Medium adds cones within 85 m; High reaches 120 m.
- **Car denting:** on Low, AI cars more than 45 m from the camera skip body denting. Their glass and lamps still break.
- **Crowd:** Low 10, Medium 12, High 24 people. At most about 15% of them sit on benches at once.
- **Shadows:** off on Low and updated at 30 Hz on Medium. Window interiors are drawn on High only.

## Load and memory

| Metric | Value |
|---|---|
| Boot to main menu (dev server, warm cache) | 4–10 s (Rapier WASM init, city build, shader compile) |
| Production bundle | 4.94 MB JS raw / 1.82 MB gzip (Rapier WASM inlined in the compat build + three.js) |
| Draw-call strategy | Buildings in 1 merged mesh. Lamps, pools, markings, trees, containers, bollards and the pedestrian crowd are instanced. Each car is roughly 25 small meshes. |
| Simulation | 60 Hz fixed step. About 20 physics vehicles (player + 11 traffic + up to 6 police + roadblocks) × 4 wheel rays. Police line-of-sight rays are staggered every 0.2–0.3 s. |

## Not yet measured (to do before calling the slice done)

- An Auto-quality session where the profile changes mid-game. Every shader recompiles once, which causes a visible hitch.
- 1920×1080, the roadmap's reference resolution.
- Memory profile (JS heap and GPU memory) over a 30-minute session, plus a leak check across repeated mission retries.
- A real mobile device (touch, Low profile, thermals).
- netserver CPU per room. Locally, round-trip time is 1–3 ms.
- Physics time per step. The in-game overlay shows fps, frame time and quality tier only; per-system timing would need a profiler build.

## Budgets going forward

| Tier | Target | Frame budget |
|---|---|---|
| Low (phones, weak iGPU) | 30 fps sustained | 33 ms |
| Medium (HD 620-class iGPU) | 60 fps at 720p, ≥ 30 fps at 1080p | 16.7 / 33 ms |
| High (discrete GPU) | 60 fps at 1080p | 16.7 ms |
