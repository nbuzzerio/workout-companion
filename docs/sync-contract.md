# Workout synchronization contract

Workout targets Personal Sync Service G1 for app ID `workout`. Its V2 envelopes follow the supplied G1 client contract and the Backlog implementation at `1209939`. The deployed frontend uses credentialed, same-origin `/api/v1/...` requests. The existing origin, `/apps/workout/` PWA scope, and `workout-companion` IndexedDB database are retained.

## Protocol and policy

Workout calls authenticated `GET /api/v1/apps/workout/sync-capabilities` on startup, sign-in changes, reconnect, and compatibility errors, and before each network pass. `protocols`, `genericWrites`, and both policy floors determine what can run. The client remembers the highest observed floors for the existing owner and Space, and keeps the last observed policy revision when supplied. Missing, stale, or contradictory discovery blocks exchange. A V1 rejection with `READER_UPDATE_REQUIRED` or `WRITER_UPDATE_REQUIRED` also raises the remembered minimum. G1 rechecks eligibility on each exchange.

G1 can advertise fallback revision `0` at reader/writer `1/1`. The legacy Workout policy has the immutable scope `space: "either"`. This is an app policy field. Workout selects and validates an active personal Space for every exchange, including under a policy with scope `either`.

| Advertised policy | Workout behavior |
| --- | --- |
| Reader 1 / writer 1, V1 and V2 available | V2 downloads and V1 plan and session writes. |
| Reader 1 / writer 2, V2 available | V2 downloads with an empty change list. Queued edits remain durable. |
| Reader 2 / writer 2, V2 and `genericWrites` available | V2 downloads and mutations. Journal mutations require the exact collection descriptor below. |
| A readable policy with a higher writer floor or without write support | Empty V2 change lists, with an upload status in the header. |
| Unknown or unsupported reader policy, or V2 unavailable | Exchange is blocked. Saved workouts and journal entries remain usable locally. |

Both streams use `POST /api/v1/apps/workout/exchange` with app ID, the existing device and personal Space UUIDs, an opaque cursor, and a bounded page size. V2 adds `reader:2` and `writer:2`. Protected plans and sessions retain payload schema version `1` and their established validators. V2 deletes carry `schemaVersion:1` and a confirmed base version. V2 puts include the current full payload, original identity and People associations. Only an explicit restoration adds `resurrect:true`. The client validates the ordered operation results and checks any summary lists against those results. A full replacement against a specific server revision expresses field removals. Server versions are positive decimal strings, independent of the app's payload schema and `Session.revision`.

## Journal policy and activation

Copy this exact collection declaration into the proposed new Workout policy.

```json
{"kind":"journal","identity":"id","maxBytes":65536,"resurrection":false}
```

The payload uses schema version `1` and `id` equal to `<person UUID>:<YYYY-MM-DD>`. It carries `personId`, the same date, `version:1`, a journal revision UUID, and any supplied notes and ratings. The selected active Person is the `subject` association. Until the declaration is advertised by authenticated discovery, Workout sends no journal mutations. A floors-only response supports protected workout sync and supplies no evidence of journal enrollment. A linked edit waits in the outbox during a freeze or while its declaration is unavailable. Unsupported payloads and unknown records remain in preserved sync metadata. Workout blocks edits from replacing unsupported server records.

Activation is per app and belongs to the service owner. Obtain the current policy for `workout` through the approved service workflow. Retain its exact app ID, name, immutable `space: "either"` scope and existing collection declarations. Set each new policy revision to the current revision plus one. Add only the `journal` declaration. Confirm dual capabilities at 1/1, advance to 1/2 for the write freeze, and advance to 2/2 after the candidate is ready and G1 advertises `genericWrites`. Verify a signed-in app mutation, independent paginated download and reload in the isolated environment. Confirm journal enrollment separately if discovery omits the declaration.

## Local database and outbox

IndexedDB `workout-companion` upgrades additively from version 1 to 2. Original `plans` and `sessions` stores and IDs are unchanged. New stores hold settings/device identity, per-record server metadata, outbox, conflicts, staged remote records, preserved backups, People, and Spaces. All writes request strict transaction durability. Version-change handlers close old connections; blocked upgrades fail with a retry instruction, never a reset.

Version 3's journal store keeps its compound Person/date key. Anonymous and unlinked journals stay private through upgrades and edits. Once the journal collection is advertised, new entries for an active selected Person can use their connected personal Space. Saves verify the Person and Space captured by the editor or quick-note draft. A draft started privately remains private if enrollment arrives before Save. **Adopt local entry** confirms the exact Person and Space before queuing a private entry. Adopting from **Local profile** copies the entry and retains the private original. Incoming shared entries with the same key as a private local entry require review before replacement. A backup preserves both versions.

Confirmed local saves and outbox insertions share one transaction. Each queued intent has an immutable UUID and complete saved value. Subsequent intents wait for the accepted predecessor to establish their exact base version. Before dispatch, the client records the protocol durably. Replays within that protocol use the same UUID, value, base, device and Space. Receipts commit with cursor and outbox changes. An activated client catches up on V2 before recovering an interrupted V1 attempt. It recognizes an exact next revision from the original device as accepted. If the V2 stream confirms the base is unchanged, it retains that evidence and queues the intent under a new operation ID. An ambiguous earlier outcome goes to conflict review.

Journal adoption, saves, deletions, receipt application and recovery use atomic IndexedDB transactions. Each journal action publishes one record. Saved sessions include their own exercise and set snapshots, so individual plan and session operations can be exchanged independently. Independent same-day fields and appended notes merge after an optimistic version conflict. Competing edits to the same rating or a replacement note require a choice. Synced journal tombstones remain deleted on retry. A deleted date can still have a private entry under **Local profile**.

`Session.revision` remains local optimistic concurrency. When downloaded state replaces an existing session, its local revision advances to invalidate stale open editors; the exact wire snapshot is retained separately. Migration and fresh downloads do not rewrite historic revisions. Completed payload changes and remote deletions of local records require review.

The existing localStorage recovery draft is never queued. Only an explicit workout save/complete confirms a draft. Export may include the raw draft for independent recovery.

## Space binding and reconciliation

A signed-in device checks the release served at the configured app base path. A different release pauses exchange until the user applies the update. An unavailable manifest leaves the outbox queued for retry. Release checks use the deployed artifact and bypass caches. Failed CI runs and branch heads play no role.

The database binds to one principal and personal space. A new device selects the only active personal space or the only one containing a Workout stream. With several plausible spaces the user chooses once. When the directory has no personal spaces, simultaneous devices create the same owner-specific default UUID. A missing, archived or reclassified bound space requires repair. Reauthentication and resuming a pause reuse the original binding.

The first download stages a full snapshot. In one durable transaction, the client backs up its current local history, pending operations, metadata, journal, draft and staged server records before reconciling. Separate records merge, exact duplicate creates converge, and divergent records require a decision. The preserved copy is downloadable in advanced settings. A failed backup aborts reconciliation.

## Exchange, conflict and restore rules

Acknowledgements, outbox updates, metadata, downloaded snapshots and cursor commit atomically. Acknowledgements advance server versions independently from downloaded progress. Older snapshots cannot downgrade acknowledged versions. Pending local edits prevent remote payload replacement. If a replayed acknowledgement clears the last edit, the same transaction applies any newer downloaded snapshot or opens it for conflict review. A queued successor keeps its predecessor's acknowledged version as its base. A full page ceiling is followed by a catch-up exchange; interrupted pagination resumes from the committed cursor.

Conflicts retain the entire queue and show the latest available server snapshot and local record, People, changed top-level fields and server device. Keep-server and keep-local require confirmation and preserve a downloadable copy first. Local choice uses a fresh UUID and the displayed server base. A new intervening change causes another conflict. Restoring a deleted plan or session requires explicit confirmation. Closing settings leaves conflicts unresolved. Invalid or oversized records stay local while independent uploads continue.

`CURSOR_RESET_REQUIRED` starts recovery, retaining records, operations and acknowledged information. Fresh server pages go into `syncRemote`. The user explicitly reconciles the complete snapshot; missing or differing previously known records become review items, including writes acknowledged after a restored backup. No old queue is replayed against the new baseline before review. Each resolution archives the old queue and metadata. Common-directory cursors reset independently; cached labels absent from an older restore remain available for inspection, not silently erased.

## Scheduling and authentication

Web Locks serialize whole sync passes across tabs. IndexedDB transactions serialize local saves; BroadcastChannel refreshes other tabs and triggers catch-up. Browsers without Web Locks fail closed for sync while local storage remains available.

On opening Workout, returning to the foreground or reconnecting, check `GET /api/v1/auth/session` with the browser's same-origin HttpOnly cookie. A 401 enables the password form in the header. Submit `POST /api/v1/auth/household-login` with only `{password}`. A 200 from either endpoint supplies `{principalId, csrfToken, expiresAt}`. A network failure leaves workouts usable and offers a retry. Workout's supervised offline recovery preview skips session checks.

Explicit sign-out records that choice for the Workout database and its tabs before sending `POST /api/v1/auth/logout` with JSON `{}` and the in-memory CSRF header. Sync records a sign-in requirement when authentication expires or the restored session belongs to another principal. This requirement survives service and network errors and clears only after authenticating the bound owner. During this period, pending changes are preserved, linked journal entries are read-only and new entries stay private until adoption. A connectivity interruption alone still allows linked journal saves to queue for replay. Successful login and logout still notify participating tabs on `household-session`. Each other app owns its record database, Space binding and consent. Passwords are cleared from the form immediately and never stored. CSRF exists only in the API client's memory and is reacquired from `/auth/session` after reload. Requests reject redirects and use `cache:'no-store'`. No mutable API/auth response is service-worker cached.

**Refresh People and Spaces** and **Create Person (online)** also persist a sign-in requirement when the active session receives HTTP 401. The action checks the connected owner and uses the session control version so a late 401 cannot replace a newer sign-in. The journal uses the persisted requirement even if a directory action discovers the expiration before the next sync pass.

Each pass bounds common pages to 8 and workout pages to 12, uses 20-second request timeouts, and resumes via app opening, foreground, connectivity, local saves or a roughly 60-second foreground timer. After a failed pass, an open foreground app schedules a retry at the stored deadline. Exponential retry delay grows from 4 seconds to 5 minutes, honoring longer Retry-After. Hidden tabs do not poll automatically. Authentication failure, logout, offline state and HTTP failure retain pending data. A closed app synchronizes when reopened; Background Sync is not required.

See [local setup](SYNC_DEVELOPMENT.md) and [implementation report](SYNC_IMPLEMENTATION_REPORT.md).

## Targeted hardening: notifications, pause and recovery exports

Storage notices distinguish committed local upload work (`local`), explicit enable/pause controls (`control`) and view refresh (`refresh`). Sync metadata/ACK/cursor/common-directory/export writes never schedule another tab's sync. A local mutation during an active pass retains a follow-up wake. UI subscribers continue receiving cross-tab refreshes.

`controlVersion` is an additive optional settings field, initialized on first enable/pause without a database-version upgrade. Every pass captures it; pre-dispatch checks and transactional response application reject a paused or obsolete generation. Pause notifications abort data requests across tabs, but cannot recall a request already accepted by the backend. Its immutable pending operation remains available for idempotent replay on explicit resume. A durable generation guard also works when a tab misses a notification.

Export format 2 adds cached People/Spaces and staged snapshots to the existing record/outbox/conflict/draft evidence. The local `scripts/recover-workout.mjs` helper validates an export and recovers confirmed records into a newly created, local-only database. It refuses all existing databases and preserves old sync evidence without reactivating it. See the tested procedure in `SYNC_DEVELOPMENT.md`; this helper is not included in the production static artifact.
