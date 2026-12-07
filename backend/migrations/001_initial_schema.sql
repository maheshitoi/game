-- 001: core player, mission and leaderboard tables.
-- Table names are unqualified so the runner can apply them to any schema (search_path).

CREATE TABLE players (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username       text NOT NULL CHECK (username ~ '^[A-Za-z0-9_]{3,20}$'),
  password_hash  text NOT NULL,
  cash           bigint NOT NULL DEFAULT 0 CHECK (cash >= 0),
  reputation     integer NOT NULL DEFAULT 0 CHECK (reputation >= 0),
  xp             integer NOT NULL DEFAULT 0 CHECK (xp >= 0),
  created_at     timestamptz NOT NULL DEFAULT now()
);
-- Case-insensitive uniqueness without the citext extension.
CREATE UNIQUE INDEX players_username_lower_uq ON players (lower(username));

CREATE TABLE missions (
  id                 text PRIMARY KEY,
  name               text NOT NULL,
  reward_cash        integer NOT NULL CHECK (reward_cash >= 0),
  reward_reputation  integer NOT NULL CHECK (reward_reputation >= 0),
  reward_xp          integer NOT NULL CHECK (reward_xp >= 0),
  min_duration_ms    integer NOT NULL CHECK (min_duration_ms >= 0)
);

CREATE TABLE mission_completions (
  id                 bigserial PRIMARY KEY,
  player_id          uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  run_id             uuid NOT NULL,
  mission_id         text NOT NULL REFERENCES missions(id),
  duration_ms        integer NOT NULL CHECK (duration_ms >= 0),
  reward_cash        integer NOT NULL,
  reward_reputation  integer NOT NULL,
  reward_xp          integer NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mission_completions_player_run_uq UNIQUE (player_id, run_id)
);
CREATE INDEX mission_completions_mission_idx ON mission_completions (mission_id);

CREATE TABLE leaderboards (
  id           text PRIMARY KEY,
  name         text NOT NULL,
  min_time_ms  integer NOT NULL CHECK (min_time_ms >= 0)
);

CREATE TABLE leaderboard_entries (
  id          bigserial PRIMARY KEY,
  player_id   uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  board_id    text NOT NULL REFERENCES leaderboards(id),
  run_id      uuid NOT NULL,
  time_ms     integer NOT NULL CHECK (time_ms >= 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT leaderboard_entries_player_run_uq UNIQUE (player_id, run_id)
);
CREATE INDEX leaderboard_entries_board_time_idx ON leaderboard_entries (board_id, time_ms);
