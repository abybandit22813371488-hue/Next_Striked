-- NEXT STRIKE lobby and team readiness
BEGIN;
CREATE TABLE IF NOT EXISTS lobbies (
    lobby_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    host_id BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE RESTRICT,
    queue_type VARCHAR(20) NOT NULL CHECK (queue_type IN ('ranked_5v5','faceit_5v5','team_deathmatch','private')),
    status VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_match','closed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS lobby_members (
    lobby_id UUID NOT NULL REFERENCES lobbies(lobby_id) ON DELETE CASCADE,
    account_id BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
    team SMALLINT NOT NULL CHECK (team IN (1,2)),
    ready BOOLEAN NOT NULL DEFAULT FALSE,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    left_at TIMESTAMPTZ,
    PRIMARY KEY (lobby_id,account_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_lobby_per_account
    ON lobby_members(account_id) WHERE left_at IS NULL;
CREATE INDEX IF NOT EXISTS lobby_members_active_idx
    ON lobby_members(lobby_id,team) WHERE left_at IS NULL;
COMMIT;
