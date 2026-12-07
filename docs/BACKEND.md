# PROJECT OVERDRIVE – Backend

The NestJS service behind online play: accounts, player profiles, server-authoritative mission rewards and leaderboards.
The HTTP contract is in [API.md](API.md). This document covers setup, internals and what is deferred.

The game stays fully playable without this service. Offline progress lives in the client (`localStorage`). The backend only owns the *online* profile.

## Requirements

- Node.js 20+ (developed on 22.15)
- PostgreSQL 13+ (`gen_random_uuid()` is built in from 13; developed on 17.5). No extensions are required.
- Redis is **not** used yet (see "Deferred").

## Setup

```powershell
cd backend
npm install
copy .env.example .env      # then edit DATABASE_URL and JWT_SECRET
npm run migrate             # creates tables + seed data
npm run build
npm start                   # http://localhost:3000/api
```

### Environment (`backend/.env`)

| Variable | Required | Default | Notes |
|---|---|---|---|
| `DATABASE_URL` | ✓ | – | `postgresql://user:pass@host:port/db?sslmode=disable` |
| `DB_SCHEMA` | | `public` | Postgres schema for all tables (the e2e tests use a throwaway one) |
| `DB_POOL_MAX` | | `10` | pg pool size |
| `JWT_SECRET` | ✓ | – | At least 32 characters; startup fails otherwise |
| `JWT_EXPIRES_IN` | | `24h` | Access-token lifetime |
| `PORT` | | `3000` | |
| `CORS_ORIGIN` | | `http://localhost:5173` | Comma-separated allowed origins (the Vite dev server) |

`.env` is git-ignored. The local one was generated with a random 64-character `JWT_SECRET`.

## Migrations

Forward-only plain SQL lives in `backend/migrations/NNN_description.sql`. `npm run migrate` (`scripts/migrate.js`):

- creates the target schema if it is missing, and a `schema_migrations` table inside it,
- applies each file not yet recorded, in filename order, **each in its own transaction**,
- is safe to re-run ("schema is up to date").

To change the schema, add a new numbered file. Never edit an applied one. Table names in migrations stay unqualified so the runner can target any schema.

| File | Contents |
|---|---|
| `001_initial_schema.sql` | `players`, `missions`, `mission_completions`, `leaderboards`, `leaderboard_entries` |
| `002_seed_midnight_escape.sql` | Mission `midnight_escape` (2500 cash / 150 rep / 400 XP, min 60 s) and board `midnight_escape_time` (min 60 s) |
| `003_leaderboard_mission_binding.sql` | Nullable `leaderboards.mission_id` (FK to `missions`). Sets `midnight_escape_time` → `midnight_escape` |

### Schema summary

- `players`: uuid id, username (unique on `lower(username)`, format-checked), scrypt `password_hash`, `cash bigint`, `reputation`, `xp` (all `CHECK >= 0`), `created_at`.
- `missions`: the **source of truth for rewards**, plus `min_duration_ms`.
- `mission_completions`: one row per `(player_id, run_id)` (unique). It stores a copy of the reward actually granted.
- `leaderboards`: board id, name, `min_time_ms`, optional `mission_id`. When set, entries must come from a recorded run of that mission.
- `leaderboard_entries`: one row per `(player_id, run_id)` (unique), indexed on `(board_id, time_ms)`.

## Module layout

```
backend/
  migrations/                 SQL migrations
  scripts/migrate.js          migration runner (CLI + library, used by e2e)
  src/
    main.ts                   bootstrap
    app.setup.ts              /api prefix, CORS, global ValidationPipe (shared with e2e)
    app.module.ts             wiring + ThrottlerModule
    database/                 DatabaseService: pg Pool, query(), transaction(), isHealthy()
    players/                  PlayersRepository, PlayerRow -> PlayerDto, level formula
    auth/                     register/login, scrypt PasswordService, JwtAuthGuard, @CurrentPlayer
    profile/                  GET /profile/me
    missions/                 GET /missions, MissionsRepository
    progress/                 POST /progress/missions/complete (reward crediting)
    leaderboards/             GET /leaderboards/:id, POST /leaderboards/:id/entries
    health/                   GET /health
    common/                   PlayerThrottlerGuard, limits
  test/app.e2e-spec.ts        e2e against real Postgres in a throwaway schema
```

Data access is raw parameterised SQL through `pg`, with no ORM. Every query uses `$n` placeholders. No string-built SQL takes user input; the only interpolated identifier is the schema name, which is regex-validated.

## Testing

```powershell
npm test            # unit tests (jest + ts-jest), no database needed
npm run test:e2e    # e2e (supertest) against DATABASE_URL in schema test_<random>
```

- **Unit tests (32)** cover password hashing and verification, salting and malformed hashes; register/login, duplicate usernames → 409, identical 401 for an unknown user and a wrong password; rewards read from the mission table, idempotency per runId, runId reuse across missions → 409, duration bounds → 422, unknown mission → 404; leaderboard min/max time → 422, best-time ranking, idempotent resubmission vs conflicting resubmission, mission-bound boards (missing or foreign run → 422, time mismatch → 422, recorded duration stored); the level formula and DTO mapping.
- **E2E tests (17)** cover the full HTTP stack against real Postgres. They include rejecting client-sent `cash` fields, reward credited exactly once when **5 identical requests race concurrently**, leaderboard entries accepted only for the player's own recorded runs, real SQL ranking, query validation, and the 10/min auth rate limit (→ 429).
- The e2e suite migrates `test_<random>`, sets `DB_SCHEMA` to it, and drops it with `CASCADE` in `afterAll`. The `public` schema is never touched. If the database is unreachable, each test logs `[e2e] SKIPPED ...` and passes.

## Security notes

- **The server is authoritative.** Request DTOs have no amount fields. `ValidationPipe({ whitelist, forbidNonWhitelisted })` rejects any extra property (for example `cash`) with 400. Rewards come only from the `missions` table.
- **Idempotent, atomic crediting.** The completion insert (`ON CONFLICT (player_id, run_id) DO NOTHING`) and the balance update run in one transaction, under `SELECT ... FOR UPDATE` on the player row. The e2e race test checks this.
- **Plausibility checks.** `durationMs`/`timeMs` must fall between the mission or board minimum and 2 hours (otherwise 422).
- **Leaderboards don't trust client times.** For a mission-bound board, the `runId` must match a `mission_completions` row for the same player and mission (otherwise 422). The stored time is that row's `duration_ms`. The client's `timeMs` is only cross-checked and must be within 1 ms.
- **Passwords.** Node's built-in `crypto.scrypt` (N=2¹⁵, r=8, p=1, 16-byte salt, 64-byte key) is compared with `timingSafeEqual`. Parameters are stored in the hash so they can be raised later. Logins for unknown users still run a hash, so response timing doesn't reveal which usernames exist.
- **Tokens.** HS256 JWT, `sub` = player id, 24h expiry, secret of 32+ characters enforced at startup.
- **Rate limiting** (`@nestjs/throttler`, in-memory). Auth routes allow 10/min per IP. Mission-completion and leaderboard writes allow 30/min per player. Reads are not limited.
- **CORS** is an explicit origin allow-list, limited to GET/POST with `Content-Type` and `Authorization` headers.

### Known gaps / recommended hardening

- Mission durations are still self-reported, and leaderboard times inherit them. Real anti-cheat needs server-observed sessions (Milestone 10: dedicated servers report results directly).
- There are no refresh tokens or token revocation. Logout is client-side only.
- The throttler store is in-memory. With more than one instance, limits apply per instance (use Redis storage).

## Deferred (Milestone 10 and later)

- **Redis.** It wasn't available (Docker daemon not running). It will hold the shared throttler store, refresh-token/session state, transient matchmaking queues, party invites and lobby/session presence, plus a cache for leaderboard top-N.
- Friends, parties, matchmaking, sessions, inventory, vehicle ownership, achievements, analytics/telemetry endpoints.
- Offline→online progress sync. The client replays offline mission runs through `/progress/missions/complete`, and server plausibility rules decide what is credited.
- Structured JSON logging, metrics (Prometheus) and crash or error reporting.
- Secret management beyond `.env` (a vault or the platform secret store) and TLS termination.
