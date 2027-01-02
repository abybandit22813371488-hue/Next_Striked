# NEXT STRIKE — Product and Technical Specification

Status: consolidated product specification. This document describes the intended product; it does not claim that every feature is already implemented.

## Product
NEXT STRIKE is an original competitive first-person shooter planned for Android, Windows, and iOS, with cross-platform play. The visual direction is purple esports. The game must use original maps, UI, branding, and assets.

## Core modes
- Competitive 5v5.
- Team Deathmatch 5v5, without MMR.
- Duels 2v2, without MMR.
- Private rooms.
- Competitive map veto and map pick.
- Match format and overtime rules are to be finalized during game design.

## Accounts and friends
- Every account receives a permanent unique numeric ID.
- ID allocation starts at 1000000: first account 1000000, second 1000001, then 1000002, etc.
- IDs are assigned atomically by the backend and cannot be selected, edited, reused, or duplicated by clients.
- Profiles support nickname, avatar, stats, and privacy controls.
- Friends can be searched and added by account ID; requests can be accepted or declined.
- Show online/offline status and support party/lobby invitations, direct messages, blocking, and removing friends.

## Two separate competitive progress systems
### Standard ranked (MMR)
- Uses ordinary visible rank names, not FACEIT levels.
- Proposed rank ladder: Bronze, Silver, Gold, Platinum, Diamond, Master, Grandmaster, Legend.
- MMR changes based on match outcome and a fair rating algorithm; matchmaking considers rating and party constraints.
- Rank thresholds and placement matches must be tuned with real match data.

### FACEIT-style platform
- Separate queue, rating (ELO), leaderboard, seasons, match history, and statistics.
- Uses levels 1–10.
- FACEIT rating and levels do not change or replace standard ranked MMR/ranks.
- Competitive integrity and server-side match results are mandatory.

## Anti-cheat and competitive integrity
- Server-authoritative movement limits, weapon fire, hit validation, damage, inventory, and match results.
- Detect suspicious patterns such as impossible movement, abnormal aim/hit patterns, and modified clients.
- Collect reports and match evidence for review.
- Do not issue permanent bans from one weak signal; use risk scoring, review, clear ban reasons, and an appeal process.
- Protect matchmaking and rating from abuse, boosting, collusion, and disconnect exploitation.
- Keep privacy-conscious telemetry and access controls.

## Player market and inventory
- Player-to-player listings for cosmetic items such as weapon skins, gloves, and other approved cosmetics.
- Players can list an owned item at a chosen price, buy another player's listing, and cancel their own listing.
- Search and filters by item name, price, and rarity; show item details and listing status.
- Player inventory, purchase/sale history, and transaction receipts.
- Market fee/commission is disclosed before confirmation.
- All ownership transfers, currency balances, listing locks, and transactions are server-authoritative and atomic.
- Prevent duplicated items, double spending, price tampering, replayed requests, and race-condition purchases.
- Add trade restrictions, fraud monitoring, moderation, and support for disputed transactions.
- The economy and any real-money purchases require legal, platform-policy, age, regional, and consumer-protection review before release.

## Social and player identity
- Friends, parties, lobby invitations, direct messages, player profiles, and voice chat.
- Report, mute, and block tools.
- Privacy and moderation controls.

## Main menu and settings
Planned sections: Play, Competitive, FACEIT, Friends, Inventory, Market, Shop, Tournaments, Profile, and Settings.
Settings include graphics, audio, controls, sensitivity, language, and accessibility.

## Development priorities
1. Establish a stable playable core: movement, camera, shooting, weapons, bots, and one original test map.
2. Build authoritative multiplayer and 5v5 match flow.
3. Add accounts, permanent IDs, profiles, and friends.
4. Add standard ranked MMR and ordinary ranks.
5. Add separate FACEIT-style ELO and levels 1–10.
6. Build inventory and cosmetic item ownership.
7. Add player market with secure transactions.
8. Add anti-cheat telemetry, review tools, reports, bans, and appeals.
9. Optimize Android, then validate Windows/iOS builds and cross-play.
10. Add seasons, tournaments, and production operations.

## Architecture and release requirements
- A real online release requires backend services, persistent database, authentication, matchmaking, game servers, moderation/admin tools, monitoring, backups, and secure deployment.
- Clients must never be trusted to award currency, create account IDs, set match results, validate hits, or transfer item ownership.
- Use staged releases: internal prototype, closed alpha, open beta, then production.
- Run automated build and test pipelines for each supported platform.
- Publish only builds that have passed installation, launch, gameplay, network, and security checks on representative devices.
- Clearly label prototypes and incomplete features; do not present a browser/WebView prototype as a finished cross-platform online shooter.

## Current prototype note
The repository previously contained a small browser-based FPS prototype and an Android WebView wrapper. These are prototype foundations only, not the complete online game described above. A successful APK workflow alone does not establish that the full game or backend is complete.
