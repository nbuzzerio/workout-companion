# Workout synchronization contract (implemented V1)

The authoritative transport is the sibling Personal Sync Service's `docs/SYNC_PROTOCOL.md`, `docs/API.md`, `src/contracts.ts`, and `src/sync/exchange.ts`. Workout remains a static React/TypeScript/Vite application. Production uses credentialed, same-origin `/api/v1/...` requests. No backend or secrets ship in `dist/`.

## Compatibility changes from the former interface

The former `SyncAdapter` was a declaration only and was not wire-compatible. It nested `record: {kind,value}` and lacked protocol version, Space, operation type, schema version, associations, resurrection, per-operation results, and pagination. `src/sync.ts` now defines and validates the actual V1 envelopes. Session expiry is a numeric epoch timestamp, not an ISO string. Server revisions are positive decimal strings, never `Session.revision`.

Requests contain `protocolVersion:1`, `appId:"workout"`, persistent device UUID, selected personal Space UUID, opaque cursor, limit 25, and at most 16 operations/750 KB. Puts include `operationId`, `type`, `kind`, `recordId`, `schemaVersion:1`, `baseServerVersion`, full value, People associations, and explicit `resurrect`. Deletes contain only the five required operation fields. Unknown compatible payload metadata stays intact.

## Local database and outbox

IndexedDB `workout-companion` upgrades additively from version 1 to 2. Original `plans` and `sessions` stores and IDs are unchanged. New stores hold settings/device identity, per-record server metadata, outbox, conflicts, staged remote records, preserved backups, People, and Spaces. All writes request strict transaction durability. Version-change handlers close old connections; blocked upgrades fail with a retry instruction, never a reset.

Version 3 adds a daily journal store keyed by Person ID and calendar date. The local profile has a reserved ID for use before connecting a People directory. Journal entries use local backups, supervised recovery and cross-tab refresh. They stay on the device because the Workout V1 exchange accepts only plans and sessions.

Confirmed local saves and outbox insertions share one transaction. Every queued intent receives an immutable UUID and a full saved snapshot. A record's first operation is materialized immediately; subsequent intents wait for their predecessor's accepted result to establish its exact base version. Once materialized, every retry uses the same structure, UUID, device and Space. No existing operation's base or payload is rewritten. Resolutions archive the superseded queue and create a new UUID.

`Session.revision` remains local optimistic concurrency. When downloaded state replaces an existing session, its local revision advances to invalidate stale open editors; the exact wire snapshot is retained separately. Migration and fresh downloads do not rewrite historic revisions. Completed payload changes and remote deletions of local records require review.

The existing localStorage recovery draft is never queued. Only an explicit workout save/complete confirms a draft. Export may include the raw draft for independent recovery.

## Space binding and reconciliation

A signed-in device checks the release served at the configured app base path. A different release pauses exchange until the user applies the update. An unavailable manifest leaves the outbox queued for retry. Release checks use the deployed artifact and bypass caches. Failed CI runs and branch heads play no role.

The database binds to one principal and personal space. A new device selects the only active personal space or the only one containing a Workout stream. With several plausible spaces the user chooses once. When the directory has no personal spaces, simultaneous devices create the same owner-specific default UUID. A missing, archived or reclassified bound space requires repair. Reauthentication and resuming a pause reuse the original binding.

The first download stages a full snapshot. In one durable transaction, the client backs up its current local history, pending operations, metadata, journal, draft and staged server records before reconciling. Separate records merge, exact duplicate creates converge, and divergent records require a decision. The preserved copy is downloadable in advanced settings. A failed backup aborts reconciliation.

## Exchange, conflict and restore rules

Acknowledgements, outbox updates, metadata, downloaded snapshots and cursor commit atomically. Acknowledgements advance server versions independently from downloaded progress. Older snapshots cannot downgrade acknowledged versions. Pending local edits prevent remote payload replacement. A full page ceiling is followed by a catch-up exchange; interrupted pagination resumes from the committed cursor.

Conflicts retain the entire queue and show the latest available server snapshot and local record, People, changed top-level fields and server device. Keep-server and keep-local require confirmation and preserve a downloadable copy first. Local choice uses a fresh UUID and the displayed server base; a new intervening change causes another conflict. Server-deleted records require explicit resurrection. Closing settings leaves conflicts unresolved. Invalid/oversized records remain local and blocked without blocking independent uploads.

`CURSOR_RESET_REQUIRED` starts recovery, retaining records, operations and acknowledged information. Fresh server pages go into `syncRemote`. The user explicitly reconciles the complete snapshot; missing or differing previously known records become review items, including writes acknowledged after a restored backup. No old queue is replayed against the new baseline before review. Each resolution archives the old queue and metadata. Common-directory cursors reset independently; cached labels absent from an older restore remain available for inspection, not silently erased.

## Scheduling and authentication

Web Locks serialize whole sync passes across tabs. IndexedDB transactions serialize local saves; BroadcastChannel refreshes other tabs and triggers catch-up. Browsers without Web Locks fail closed for sync while local storage remains available.

On opening Workout, returning to the foreground or reconnecting, check `GET /api/v1/auth/session` with the browser's same-origin HttpOnly cookie. A 401 enables the password form in the header. Submit `POST /api/v1/auth/household-login` with only `{password}`. A 200 from either endpoint supplies `{principalId, csrfToken, expiresAt}`. A network failure leaves workouts usable and offers a retry. Workout's supervised offline recovery preview skips session checks.

Logout sends `POST /api/v1/auth/logout` with JSON `{}` and the in-memory CSRF header. Participating tabs broadcast a change notification on `household-session` and verify the cookie with their own session GET. Only the server determines the result. Each other app owns its record database, Space binding and consent. Passwords are cleared from the form immediately and never stored. CSRF exists only in the API client's memory and is reacquired from `/auth/session` after reload. Requests reject redirects and use `cache:'no-store'`. No mutable API/auth response is service-worker cached.

Each pass bounds common pages to 8 and workout pages to 12, uses 20-second request timeouts, and resumes via app opening, foreground, connectivity, local saves or a roughly 60-second foreground timer. Exponential retry delay grows from 4 seconds to 5 minutes, honoring longer Retry-After. Hidden tabs do not poll automatically. Authentication failure, logout, offline state and HTTP failure retain pending data. A closed app synchronizes when reopened; Background Sync is not required.

See [local setup](SYNC_DEVELOPMENT.md) and [implementation report](SYNC_IMPLEMENTATION_REPORT.md).

## Targeted hardening: notifications, pause and recovery exports

Storage notices distinguish committed local upload work (`local`), explicit enable/pause controls (`control`) and view refresh (`refresh`). Sync metadata/ACK/cursor/common-directory/export writes never schedule another tab's sync. A local mutation during an active pass retains a follow-up wake. UI subscribers continue receiving cross-tab refreshes.

`controlVersion` is an additive optional settings field, initialized on first enable/pause without a database-version upgrade. Every pass captures it; pre-dispatch checks and transactional response application reject a paused or obsolete generation. Pause notifications abort data requests across tabs, but cannot recall a request already accepted by the backend. Its immutable pending operation remains available for idempotent replay on explicit resume. A durable generation guard also works when a tab misses a notification.

Export format 2 adds cached People/Spaces and staged snapshots to the existing record/outbox/conflict/draft evidence. The local `scripts/recover-workout.mjs` helper validates an export and recovers confirmed records into a newly created, local-only database. It refuses all existing databases and preserves old sync evidence without reactivating it. See the tested procedure in `SYNC_DEVELOPMENT.md`; this helper is not included in the production static artifact.
