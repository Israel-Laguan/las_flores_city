-- #165 World Tick: the game clock and the idempotency marker for neglect decay.
ALTER TABLE runtime.games ADD COLUMN IF NOT EXISTS current_day INT NOT NULL DEFAULT 1 CHECK (current_day >= 1);
ALTER TABLE runtime.games ADD COLUMN IF NOT EXISTS time_blocks INT NOT NULL DEFAULT 0 CHECK (time_blocks BETWEEN 0 AND 47);
ALTER TABLE runtime.relationships ADD COLUMN IF NOT EXISTS last_decay_day INT;
-- The tick moves the clock; runtime previously had SELECT, INSERT only on games.
GRANT UPDATE (current_day, time_blocks) ON runtime.games TO runtime;
