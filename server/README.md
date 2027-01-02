# NEXT STRIKE backend foundation

This folder begins the server-side data layer. It is not yet a running public backend.

## Database
Apply migrations in order to PostgreSQL 15 or newer. The first migration is:

- `db/migrations/001_initial_schema.sql`
- `db/migrations/002_lobbies.sql`
- `db/migrations/003_lobby_invites.sql`
- `db/migrations/004_matchmaking.sql`

It defines:
- Permanent account IDs generated from 1000000 upward.
- Friend requests and canonical friendship pairs.
- Separate standard MMR and FACEIT rating rows.
- Match and player-stat records.
- Cosmetic item definitions and inventory ownership.
- Wallets, market listings, immutable transaction records, and ledger entries.

## Required API behavior
The client must call authenticated API endpoints. It must never connect to PostgreSQL directly.

- Registration: create account in a transaction; let the database allocate account_id.
- Friends: validate caller identity, prevent self-add, enforce request state transitions.
- Presence: maintain online status through authenticated WebSocket sessions or an ephemeral presence service.
- Match results: accept only from trusted match servers after server-side validation.
- Ratings: calculate and write on the backend, separately for standard and FACEIT queues.
- Market listing: lock the inventory item, verify current ownership and tradability, then create the listing atomically.
- Market purchase: lock listing, item, and both wallets; verify active listing, buyer balance, and seller ownership; debit buyer, credit seller net of disclosed fee, transfer item ownership, append ledger records, and mark listing sold in one database transaction.
- Cancellation: only the seller may cancel an active listing; unlock the item atomically.

## Security checklist before public launch
- Passwords must be stored as Argon2id hashes (never plaintext).
- Use short-lived access tokens and rotating refresh tokens.
- Rate-limit login, registration, friend requests, and market endpoints.
- Use parameterized SQL and strict server-side input validation.
- Add audit logs, backups, monitoring, moderation tools, and account recovery.
- Do not trust client-supplied prices, balances, item ownership, kills, hits, or match outcomes.
- Add integration tests for concurrent purchases, double-spend attempts, duplicate friend requests, and account-ID uniqueness.

## Current limitation
The schema is a foundation only. A deployable API, live presence service, authoritative multiplayer servers, authentication, and integration tests still need implementation and hosting. No online feature should be advertised as working until those services are deployed and tested.

## Lobby API (implemented foundation)

All endpoints below require `Authorization: Bearer <token>`.

- `POST /v1/lobbies` — JSON `{"queueType":"ranked_5v5"}`; supported types: `ranked_5v5`, `faceit_5v5`, `team_deathmatch`, `private`. Creates a lobby and places its host on team 1.
- `GET /v1/lobbies/:lobbyId` — lobby details and active members.
- `POST /v1/lobbies/:lobbyId/join` — joins the smaller team, up to five players per team.
- `POST /v1/lobbies/:lobbyId/leave` — leaves an open lobby; host is transferred to the oldest remaining member.
- `PATCH /v1/lobbies/:lobbyId/ready` — JSON `{"ready":true}` or `false`.
- `POST /v1/lobbies/:lobbyId/start` — host-only; creates a match record only when exactly ten players are present, five per team, and all are ready.

These endpoints create lobby and match records; they do not start a live game server or provide real-time updates. Apply migrations 001–003 before using the full lobby API.

- `POST /v1/lobbies/:lobbyId/invites` — JSON `{"accountId":"1000001"}`; lobby members can invite friends only.
- `GET /v1/lobby-invites` — list pending invitations received by the current account.
- `POST /v1/lobby-invites/:inviteId/accept` — accept and join the invited lobby.
- `POST /v1/lobby-invites/:inviteId/decline` — decline an invitation.
- `PATCH /v1/lobbies/:lobbyId/team` — JSON `{"team":2}`; switch to team 1 or 2 if it has a free slot. Changing team clears ready status.

Lobby invitations are stored server-side. Only existing friends can be invited; only the invited account can accept or decline. Apply migration 003 after migrations 001 and 002.

## Ranked matchmaking API (foundation)

All routes require a bearer access token.

- `POST /v1/matchmaking/queue` — JSON `{"mode":"standard"}` or `{"mode":"faceit"}`. Enters the separate standard MMR or FACEIT Elo queue.
- `GET /v1/matchmaking/status` — returns the current waiting entry or the latest matched entry.
- `DELETE /v1/matchmaking/queue` — cancels the caller's waiting entry.

The current prototype searches for ten waiting players in the same rating mode within 250 rating points of the joining player's rating snapshot. When ten are found, it creates a match record and balances teams by alternating players in rating order. Standard and FACEIT queues never mix. A player must leave their lobby before queueing.

This is matchmaking record creation only. It does not launch a live dedicated server, reserve a server, or update ratings after a match. Match results and rating changes must later be accepted only from a trusted authoritative game server, never from a game client.
