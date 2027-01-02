# NEXT STRIKE backend foundation

This folder begins the server-side data layer. It is not yet a running public backend.

## Database
Apply migrations in order to PostgreSQL 15 or newer. The first migration is:

- `db/migrations/001_initial_schema.sql`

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
