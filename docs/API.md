# PROJECT OVERDRIVE – Backend API (v1)

Base URL: `http://localhost:3000/api` (configurable via `VITE_API_URL` in the game client).
All bodies are JSON. Authenticated routes need `Authorization: Bearer <accessToken>`.
Errors use Nest's standard shape: `{ "statusCode": 400, "message": "...", "error": "Bad Request" }`.

## Trust model

The server is the authority for online currency, reputation, XP, rewards and leaderboard entries.
The client never sends amounts. It reports *what happened* (mission id, run id, duration), and the
server decides the reward from its own `missions` table, after plausibility checks.
Offline single-player progress lives in the client (`localStorage`) and works with no server at all.

## Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | – | `{ status: "ok", db: "up" \| "down", version }` |
| POST | `/auth/register` | – | `{ username, password }` → `201 { accessToken, player }` |
| POST | `/auth/login` | – | `{ username, password }` → `200 { accessToken, player }` |
| GET | `/profile/me` | ✓ | → `player` |
| GET | `/missions` | – | → `[{ id, name, rewardCash, rewardReputation, rewardXp, minDurationMs }]` |
| POST | `/progress/missions/complete` | ✓ | `{ missionId, runId, durationMs }` → `{ player, reward, alreadyRecorded }` |
| GET | `/leaderboards/:boardId?limit=10` | – | → `[{ rank, username, timeMs, createdAt }]` |
| POST | `/leaderboards/:boardId/entries` | ✓ | `{ runId, timeMs }` → `{ rank, personalBest }` |

### Shapes

```ts
player = { id: string; username: string; cash: number; reputation: number; xp: number; level: number; createdAt: string }
reward = { cash: number; reputation: number; xp: number }
```

### Validation rules

- `username`: 3–20 chars, `[A-Za-z0-9_]`, case-insensitive unique. `password`: 8–72 chars.
- `runId`: UUID v4. Completing the same `(player, runId)` twice returns `alreadyRecorded: true` and no second reward.
- `durationMs` must be ≥ the mission's `minDurationMs` and ≤ 2 hours, otherwise `422`.
- Leaderboard `timeMs` must be ≥ the board's `minTimeMs` and ≤ 2 hours; one entry per `(player, runId)`.
- Boards bound to a mission (`midnight_escape_time` → `midnight_escape`) never trust the client's time:
  the `runId` must already be recorded via `POST /progress/missions/complete` by the same player for that
  mission, otherwise `422 "No completed run for this runId"`. The stored entry time is that run's recorded
  `durationMs`; `timeMs` is still required and must be within 1 ms of it, otherwise
  `422 "timeMs does not match the recorded run"`. Clients should submit the leaderboard entry *after* the
  mission completion call succeeds, using the same `runId` and `durationMs`.
- Status codes: `POST /auth/register` and `POST /leaderboards/:boardId/entries` return **201**;
  `POST /auth/login` and `POST /progress/missions/complete` return **200**.
- Rate limits: auth routes 10/min per IP; other writes 30/min per player.

### Seed data

- Mission `midnight_escape`: 2500 cash, 150 reputation, 400 XP, `minDurationMs` 60000.
- Leaderboard `midnight_escape_time`: `minTimeMs` 60000, bound to mission `midnight_escape`.

Level is derived from XP: `level = floor(sqrt(xp / 100)) + 1`.
