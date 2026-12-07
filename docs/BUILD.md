# Build and Deployment

Applies to the Phase A web slice. UE5 build pipelines are in ARCHITECTURE §9.

## Prerequisites

| Tool | Version | Used for |
|---|---|---|
| Node.js | 22 LTS or newer | Game build, netserver, backend |
| PostgreSQL | 14+ | Backend (optional for single player) |
| Chromium via Playwright | installed by `npx playwright install chromium` | Browser e2e tests only |

## Game client (`game/`)

```bash
cd game
npm ci
npm run typecheck
npm test                    # unit + netcode tests
npm run build               # → game/dist (index.html, mp.html, assets/)
npm run preview             # serve the production build on :4173
```

- **Output:** a static site. Host `game/dist` on any static host or CDN. It needs no server-side code. Serve `*.wasm`/`*.js` with gzip or brotli (the main chunk is ~4.9 MB raw / ~1.8 MB gzip, mostly the Rapier WASM and three.js).
- **Backend URL:** set `VITE_API_URL` at build time (default `http://localhost:3000/api`), e.g. `VITE_API_URL=https://api.example.com/api npm run build`.
- **Multiplayer test server URL:** `mp.html?server=wss://mp.example.com` (default `ws://<page host>:8090`).
- **Headers:** no cross-origin isolation is required. Use a CSP that allows `connect-src` to the API and netserver origins and `wasm-unsafe-eval` for Rapier.

## Backend (`backend/`)

```bash
cd backend
npm ci
cp .env.example .env        # DATABASE_URL, JWT_SECRET (long random), JWT_EXPIRES_IN, PORT, CORS_ORIGIN
npm run migrate             # idempotent; tracks applied files in schema_migrations
npm run build
npm test && npm run test:e2e
npm start                   # node dist/main.js
```

- **Deploy:** run `npm run migrate` and then `npm start` as a release step. Put it behind a TLS-terminating proxy. Set `CORS_ORIGIN` to the game's origin. Secrets come only from the environment (never commit `.env`).
- **Health:** `GET /api/health` returns `{ status, db, version }`. Use it for load-balancer checks.
- **Scaling note:** rate limiting is in memory per instance. Before running multiple instances, add Redis for the throttler and sessions (Milestone 10).

## Multiplayer test server (`game/netserver`)

```bash
cd game
PORT=8090 npm run netserver
```

- It's a single Node process with one room of 2 players. Put it behind a proxy that upgrades WebSocket connections and terminates TLS (`wss://`).
- It's for testing only: there's no auth binding, matchmaking or horizontal scaling (Milestone 10).

## Continuous integration (recommended pipeline)

1. `game`: `npm ci → npm run typecheck → npm test → npm run build`
2. `backend`: `npm ci → npm run build → npm test → npm run test:e2e` (with a Postgres service container and `DATABASE_URL`)
3. Optional browser stage: start `npm run preview`, run `BASE_URL=http://localhost:4173 npm run e2e`. A runner with a GPU gives real frame times; SwiftShader works for correctness.
4. Artifacts: `game/dist`, `backend/dist`, and e2e screenshots from `game/e2e/shots`.

Secrets in CI: `JWT_SECRET` and `DATABASE_URL` as masked variables. No secret is needed to build the client.
