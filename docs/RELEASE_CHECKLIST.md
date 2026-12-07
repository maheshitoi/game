# Release Checklist: MIDNIGHT ESCAPE slice

Status as of 2026-12-07 (integration pass). ✅ = verified, ⬜ = still to do. The full production release checklist (stores, ratings, localization, live ops) belongs to Milestone 12.

## Build & tests

- ✅ `game`: typecheck clean, 144/144 Vitest tests (12 files), production build succeeds (2026-12-07)
- ✅ `backend`: build, 32 unit tests and 17 e2e tests against Postgres pass
- ✅ Browser smoke test (`npm run e2e`) passes on the real GPU with no console errors (production build, 2026-12-07)
- ✅ Feature test (`npm run e2e:features`) passes on the production build with no console errors. It covers stealing a car, time and weather, the pistol, crowd panic, a map waypoint, the Tamsin call, crash deformation, the cockpit camera and gamepad bindings
- ✅ Phone and map test (`e2e/phonemap.mjs`) passes with the final bindings
- ✅ Input bindings: every action has its own key and pad button, and the Controls screen and README match
- ✅ Two-client multiplayer browser test (`npm run e2e:mp`) passes
- ✅ `npm audit`: 0 vulnerabilities in both packages
- ⬜ CI pipeline set up (see BUILD.md)
- ✅ Production build smoke-tested via `npm run preview` with `BASE_URL=http://localhost:4173` (passes, no browser errors)

## Gameplay

- ✅ Mission playable start to finish: intro → car → Pier 9 → ambush → lose police → The Cellar → rewards (automated, with teleports on the long drive legs)
- ✅ Fail states (destroyed, busted, timer, player killed) with retry from checkpoint (unit-tested; "destroyed" also seen in the browser)
- ⬜ Full human playthrough on keyboard, gamepad and touch, with no teleports
- ⬜ Playtest goals from GDD §15.2 (≥ 70% finish within 3 attempts, 5–8 min average)
- ⬜ Difficulty pass on police aggression and car damage
- ⬜ 30-minute free-roam soak test (traffic jams, stuck police, memory)

## Platforms & performance

- ✅ HD 620 at 720p with the full feature set (2026-12-07): Low 60 fps, Medium 46 fps (median of 3 `e2e/perf.mjs` runs). This meets the Low ≥ 45 fps target
- ⬜ An Auto-quality switch mid-session recompiles every shader, which causes a one-off hitch
- ⬜ 1080p measurement, memory profile
- ⬜ Mobile browser test on a real phone (touch layout, Low profile, 30 fps)
- ⬜ Safari/WebKit and Firefox compatibility pass (only Chromium tested)

## Online & security

- ✅ Server-authoritative rewards, idempotent completions, minimum-duration check, leaderboard bound to recorded runs
- ✅ No secrets in source. `.env` is git-ignored.
- ✅ Netserver validates, clamps and rate-limits input
- ⬜ TLS for API and netserver, production `CORS_ORIGIN`, a strong `JWT_SECRET` per environment
- ⬜ Redis-backed rate limiting before running multiple backend instances
- ⬜ Privacy notice for accounts (username + password hash only)

## Content & legal

- ✅ All names, brands and story are original. Third-party art and audio are CC0 or CC-BY and credited per area (`public/assets/<area>/CREDITS.md` → `CREDITS.txt`, rebuilt 2026-12-07)
- ✅ `man.glb` (a Ready Player Me sample with an unclear licence) is removed, and the male civilian body is derived in code
- ⬜ The character bodies and animations are Mixamo assets, not CC0 or CC-BY: replace them or confirm Adobe's terms before a commercial release
- ⬜ Male civilians look androgynous up close, so a licensed male body is needed
- ✅ Third-party code licences: three.js (MIT), Rapier (Apache-2.0), ws (MIT), NestJS (MIT). The Google Fonts used (Rajdhani, Inter) are OFL and fall back to system fonts offline.
- ✅ Credits screen (loads `public/assets/CREDITS.txt`)
