-- 004: story missions after MIDNIGHT ESCAPE (game/src/mission/missions/chapterTwo.ts).
-- Rewards must match game/shared/economy.ts MISSION_REWARDS; the server stays authoritative.
-- min_duration_ms is the fastest physically plausible completion (route length at top speed).

INSERT INTO missions (id, name, reward_cash, reward_reputation, reward_xp, min_duration_ms) VALUES
  ('heat_signature', 'Heat Signature', 3500, 200, 550, 60000),
  ('saints_toll', 'Saints'' Toll', 4000, 250, 650, 45000),
  ('static_line', 'Static on the Line', 5000, 300, 800, 50000)
ON CONFLICT (id) DO NOTHING;

INSERT INTO leaderboards (id, name, min_time_ms, mission_id) VALUES
  ('heat_signature_time', 'Heat Signature – Fastest Run', 60000, 'heat_signature'),
  ('saints_toll_time', 'Saints'' Toll – Fastest Run', 45000, 'saints_toll'),
  ('static_line_time', 'Static on the Line – Fastest Run', 50000, 'static_line')
ON CONFLICT (id) DO NOTHING;
