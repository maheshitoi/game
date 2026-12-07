-- 003: bind leaderboards to a mission so entries must come from a recorded, server-credited run.
-- When mission_id is set, the entry time is taken from mission_completions.duration_ms, not the client.

ALTER TABLE leaderboards ADD COLUMN mission_id text NULL REFERENCES missions(id);

UPDATE leaderboards SET mission_id = 'midnight_escape' WHERE id = 'midnight_escape_time';
