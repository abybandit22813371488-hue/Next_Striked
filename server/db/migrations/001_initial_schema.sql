-- NEXT STRIKE PostgreSQL foundation schema
-- Apply with a migration runner to a PostgreSQL 15+ database.
-- The game server/API must enforce authorization and execute market transfers in transactions.

BEGIN;

CREATE SEQUENCE IF NOT EXISTS account_public_id_seq START WITH 1000000 INCREMENT BY 1 NO CYCLE;

CREATE TABLE IF NOT EXISTS accounts (
    account_id BIGINT PRIMARY KEY DEFAULT nextval('account_public_id_seq'),
    nickname VARCHAR(24) NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ,
    is_banned BOOLEAN NOT NULL DEFAULT FALSE,
    CONSTRAINT account_id_range CHECK (account_id >= 1000000)
);

ALTER SEQUENCE account_public_id_seq OWNED BY accounts.account_id;

CREATE TABLE IF NOT EXISTS friend_requests (
    request_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sender_id BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
    receiver_id BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
    status VARCHAR(12) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT no_self_friend_request CHECK (sender_id <> receiver_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_friend_request_direction
    ON friend_requests (LEAST(sender_id, receiver_id), GREATEST(sender_id, receiver_id))
    WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS friendships (
    account_low BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
    account_high BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (account_low, account_high),
    CHECK (account_low < account_high)
);

CREATE TABLE IF NOT EXISTS player_ratings (
    account_id BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
    rating_mode VARCHAR(12) NOT NULL CHECK (rating_mode IN ('standard', 'faceit')),
    rating_value INTEGER NOT NULL,
    rank_key VARCHAR(24),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, rating_mode),
    CHECK (rating_value >= 0)
);

CREATE TABLE IF NOT EXISTS matches (
    match_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    queue_type VARCHAR(20) NOT NULL CHECK (queue_type IN ('ranked_5v5', 'faceit_5v5', 'team_deathmatch', 'duel_2v2', 'private')),
    status VARCHAR(16) NOT NULL DEFAULT 'created'
        CHECK (status IN ('created', 'live', 'completed', 'cancelled')),
    winning_team SMALLINT CHECK (winning_team IN (1, 2)),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS match_players (
    match_id UUID NOT NULL REFERENCES matches(match_id) ON DELETE CASCADE,
    account_id BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
    team SMALLINT NOT NULL CHECK (team IN (1, 2)),
    kills INTEGER NOT NULL DEFAULT 0 CHECK (kills >= 0),
    deaths INTEGER NOT NULL DEFAULT 0 CHECK (deaths >= 0),
    assists INTEGER NOT NULL DEFAULT 0 CHECK (assists >= 0),
    PRIMARY KEY (match_id, account_id)
);

CREATE TABLE IF NOT EXISTS item_definitions (
    item_key VARCHAR(64) PRIMARY KEY,
    display_name VARCHAR(80) NOT NULL,
    rarity VARCHAR(16) NOT NULL,
    is_tradable BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS wallets (
    account_id BIGINT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
    balance BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0)
);

CREATE TABLE IF NOT EXISTS inventory_items (
    item_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE RESTRICT,
    item_key VARCHAR(64) NOT NULL REFERENCES item_definitions(item_key),
    acquired_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS market_listings (
    listing_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    item_id UUID NOT NULL REFERENCES inventory_items(item_id) ON DELETE RESTRICT,
    seller_id BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE RESTRICT,
    price BIGINT NOT NULL CHECK (price > 0),
    status VARCHAR(12) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'sold', 'cancelled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_listing_per_item
    ON market_listings(item_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS active_market_price_idx
    ON market_listings(price) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS market_transactions (
    transaction_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    listing_id UUID NOT NULL UNIQUE REFERENCES market_listings(listing_id) ON DELETE RESTRICT,
    item_id UUID NOT NULL REFERENCES inventory_items(item_id) ON DELETE RESTRICT,
    seller_id BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE RESTRICT,
    buyer_id BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE RESTRICT,
    gross_price BIGINT NOT NULL CHECK (gross_price > 0),
    fee_amount BIGINT NOT NULL CHECK (fee_amount >= 0 AND fee_amount <= gross_price),
    seller_payout BIGINT GENERATED ALWAYS AS (gross_price - fee_amount) STORED,
    completed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (seller_id <> buyer_id)
);

CREATE TABLE IF NOT EXISTS wallet_ledger (
    ledger_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE RESTRICT,
    amount BIGINT NOT NULL CHECK (amount <> 0),
    reason VARCHAR(24) NOT NULL CHECK (reason IN ('purchase', 'sale', 'market_fee', 'admin_adjustment', 'grant')),
    transaction_id UUID REFERENCES market_transactions(transaction_id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Presence/online state should be ephemeral (Redis or websocket gateway), not trusted from the client.
-- Never let clients write wallets, item ownership, match outcomes, ratings, or ledger rows directly.
-- Market purchase flow must lock listing + item + wallets, verify ownership/balance, transfer item,
-- debit buyer, credit seller net of fee, append ledger rows, and mark listing sold in one DB transaction.

COMMIT;
