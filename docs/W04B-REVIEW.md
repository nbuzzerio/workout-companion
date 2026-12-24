# W04B review

**Ready for external re-review. Physical MERACH qualification and hosted header changes remain open.** Work was done in the existing checkout. The baseline was a clean `main` at `ab349c6`, four commits ahead of `origin/main`. The correction pass continued from the reviewed, unstaged W04B implementation. All changes remain unstaged. No live server, account, sync data, machine, managed worktree or Git history was changed.

## External review corrections

Three new Chromium scenarios reproduced all three findings against the reviewed build. Each passed against the corrected build using synthetic Bluetooth notifications. Run them after `pnpm build` with `pnpm test:e2e tests/e2e/rowing.spec.ts --grep "session boundaries"`.

| Finding | Correction and regression evidence |
| --- | --- |
| Preview resumed a paused row | Preview only restarts a clock it paused itself. Suspension or link loss cancels that restart, including a reconnect during preview. Tests check user pause, prior link loss, active return, page hiding, elapsed time and exclusion of preview strokes. |
| Scenery replacement erased session state | File selection, drop and lake fallback now leave the session intact. Tests check ongoing strokes, frozen time and average while paused, completed summaries, rejected files, failed decoding, recovery and URL cleanup. A file that fails decoding can replace the old video. The existing error message offers recovery through another file or the lake. |
| Delayed counters crossed session boundaries | **Reset** and **New session** discard the previous counter baseline while keeping the subscription. The first valid count establishes a baseline. Tests include a delayed increase, fragments without a count, a truncated packet, duplicates, wraparound and batched increases. |

The [December 18, 2026 SIG GATT Specification Supplement](https://btprodspecificationrefs.blob.core.windows.net/gatt-specification-supplement/GATT_Specification_Supplement.pdf#page=168) places Rower Data in §3.213, tables 3.330–3.331. The raw resistance byte and physical qualification requirements are unchanged. This correction pass left deployment configuration, dependencies and PSS untouched.

## What changed

- Added a read-only Web Bluetooth source with explicit selection, an alternate picker for devices omitting FTMS advertising, reconnect to the selected device, notification cleanup, disconnect recovery and freshness checks. The existing W04 simulation remains the default.
- Added a strict FTMS 0x2AD1 decoder, optional 0x2ACC feature read, per-field diagnostics and a bounded opt-in JSON export. Exported samples can contain exercise and heart-rate data. Keep them private.
- Connected counter increases and reported rates to the W04 motion engine. Manual, touch, sample and machine input remain distinct. The lake, fullscreen hook and Workout entry guards were retained. Added a standalone session average and copyable summary, local video drop, optional loop, restart offset, rate rejection handling and a less obstructed viewing mode.
- Added a Workout-only Nginx map and tests for two simultaneous policies. The shared security snippet belongs to the deployment owner. The map needs a host include and a reference from the authoritative CSP. Studio preview settings and a static release cannot make this change.
- No dependency, lockfile, runtime server, schema, app shell, strength workflow, report, journal, Sheets or scheduling changes. No machine control, resistance adjustment, prompt audio or vendor-specific decoder.

## Verification on December 24, 2026

| Evidence | Result |
| --- | --- |
| `pnpm verify` on Windows with Node 24.18.0 and pnpm 11.9.0 | Typecheck, lint, tests, production build, artifact validation and Chromium passed. |
| Vitest | 212 tests passed across 25 files, including storage, workout history and journal isolation tests. The targeted `pnpm test src/rowing` run passed all 49 tests across 8 files. |
| Infrastructure | Windows passed 26 of 39 with 13 Linux-only skips. Ubuntu WSL passed 37 of 39 with two Windows-only skips. Together these runs covered all 39 cases. |
| Playwright | 42 Chromium scenarios passed including ten rowing scenarios, existing workout, planner, journal, reports, Sheets, offline, storage and update coverage. Isolated browser profiles and synthetic data only. |
| `pnpm test:nginx --nginx /path/to/nginx` in WSL | Real local Nginx syntax and routing checks passed with the built release. The two fixture policies gained the narrow media directive for Workout only. Host and sibling policies stayed unchanged. |

Vite reported a nonblocking warning for the main minified JavaScript chunk of approximately 524 kB. The release validated. No warning thresholds were changed. The development replay query and fixture implementation were absent from the production JavaScript.

## What the simulations establish

Synthetic tests cover all 8,191 nonempty layouts across the 13 defined flags, byte offsets, length boundaries, reserved bits, signed power, half-spm rates, unavailable energy, optional fragments and field aging. Fixtures exercise stationary input, 12/20/30 spm, rate changes, duplicate notifications, batches, rollover, restarts and gaps. Connection tests exercise denial, missing services and characteristics, optional feature failure, notification failure, late completion after teardown, interrupted links, reconnect and switching devices.

The browser fixture substitutes the Web Bluetooth boundary. It drives the normal parser, lake and local video, verifies capture download and preview isolation, then returns to simulation with workout data unchanged. A browser without the API retains touch simulation. Live OS selection, pairing, radio range, BLE transport and console behavior require the actual equipment.

## Browser and deployment evidence

Chromium ran desktop, phone-sized, mobile-emulated and short landscape cases. Screenshots were reviewed for the lake, synthetic telemetry and local video. Native and fallback fullscreen, keyboard repeats, touch, pause, coasting, resume, replacement, error recovery, restart and end of video were exercised. Unit tests cover listener disposal, pending playback races, object URL revocation and unsupported rates. Media was generated locally using a synthetic silent VP8 WebM. Other codecs, actual phones, other browser engines and perceived motion on the machine remain unqualified.

In an isolated document Chromium played a dropped blob under two corrected policies, blocked an external media URL before network dispatch and blocked blob playback when one restrictive fallback remained. Production headers and cached installations were not inspected. The real policy text, inheritance and any intermediary headers need separate owner review.

## Remaining decisions

1. Follow [Monday hardware QA](ROWING-HARDWARE-QA.md) using the local checkout. Verify service discovery, delivery interval, actual counter changes and optional fields against this console. A six-second gap rebases the counter. Slow or intermittent devices may need evidence-based tuning. The current SIG resistance byte is shown raw. A different layout or proprietary service needs a separate review.
2. Review [deployment instructions and rollback](ROWING-DEPLOYMENT.md) before any host change. Check each applicable policy and the service worker's cached document.
3. See [Rowing controls, source references and developer replay](ROWING.md) for usage and implementation decisions. No staging, commit, push, merge or deployment is included.
