-- 002: seed data for the MIDNIGHT ESCAPE vertical slice (see docs/API.md).

INSERT INTO missions (id, name, reward_cash, reward_reputation, reward_xp, min_duration_ms)
VALUES ('midnight_escape', 'Midnight Escape', 2500, 150, 400, 60000)
ON CONFLICT (id) DO NOTHING;

INSERT INTO leaderboards (id, name, min_time_ms)
VALUES ('midnight_escape_time', 'Midnight Escape – Fastest Run', 60000)
ON CONFLICT (id) DO NOTHING;
