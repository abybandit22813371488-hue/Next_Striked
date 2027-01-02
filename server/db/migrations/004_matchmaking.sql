-- NEXT STRIKE separate ranked matchmaking queues
BEGIN;
CREATE TABLE IF NOT EXISTS matchmaking_queue (
    queue_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
    rating_mode VARCHAR(12) NOT NULL CHECK (rating_mode IN ('standard','faceit')),
    rating_snapshot INTEGER NOT NULL CHECK (rating_snapshot >= 0),
    status VARCHAR(12) NOT NULL DEFAULT 'waiting'
      CHECK (status IN ('waiting','matched','cancelled')),
    match_id UUID REFERENCES matches(match_id) ON DELETE SET NULL,
    queued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    matched_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_matchmaking_entry_per_account
  ON matchmaking_queue(account_id) WHERE status IN ('waiting','matched');
CREATE INDEX IF NOT EXISTS matchmaking_waiting_pool_idx
  ON matchmaking_queue(rating_mode,queued_at) WHERE status='waiting';
CREATE INDEX IF NOT EXISTS matchmaking_rating_pool_idx
  ON matchmaking_queue(rating_mode,rating_snapshot) WHERE status='waiting';
COMMIT;
