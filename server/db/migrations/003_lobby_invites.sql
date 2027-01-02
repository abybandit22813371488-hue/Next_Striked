-- NEXT STRIKE lobby invitations
BEGIN;
CREATE TABLE IF NOT EXISTS lobby_invites (
    invite_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    lobby_id UUID NOT NULL REFERENCES lobbies(lobby_id) ON DELETE CASCADE,
    inviter_id BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
    invitee_id BIGINT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
    status VARCHAR(12) NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending','accepted','declined','expired')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (inviter_id <> invitee_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_lobby_invite
  ON lobby_invites(lobby_id,invitee_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS lobby_invites_inbox_idx
  ON lobby_invites(invitee_id,created_at DESC) WHERE status='pending';
COMMIT;
