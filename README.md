# Workout Companion

A local-first React + TypeScript workout runner, deployed as static files at
**https://www.nickbuzzerio.com/apps/workout/**. No runtime Node server or paid API
is required. W-01 and W01-02 are already integrated on `main`.

The existing Monday DEMO plan, typed weight/reps, machine positions, timed sets,
date-based sessions, previous completed performance, draft recovery, explicit
save/completion confirmation, saved history and responsive styling are retained.

## Google Sheets workouts

Copy one workout's rows from Sheets and paste them into **Import from Google
Sheets**. Include the `CURRENT WEEK` marker, `Day` and the columns through
`Coach Notes`. Keep empty cells in the copied range. The first ten export
columns retain their original order.

- **Date** is optional. Leave its cells blank or remove the column, keeping
  the remaining headers when copying. Any supplied dates must match each other
  and use `YYYY-MM-DD`. The app schedules the import for the selected workout
  date and weekday and flags any difference in the preview.
- **Muscle Targets** is the optional last column. Enter comma-separated
  `muscle:intensity` pairs, with one value per muscle. The heatmap uses `none`,
  `low`, `medium` and `high`. Its IDs are `chest`, `shoulders`, `arms`,
  `abdominals`, `upper-back`, `lower-back`, `glutes`, `quadriceps`, `hamstrings`
  and `calves`. A filled cell sets the exercise’s targets. A blank or omitted
  cell keeps assignments for matching exercise names in the selected plan.
- Open **Muscle targets for [exercise]** while reviewing or editing a plan to
  change its assignments. The plan screen’s **Muscle Heatmap** shows the saved
  targets by exercise. It also lets you try intensity changes temporarily.
- On a completed workout, **Export to Google Sheets** includes the session’s
  muscle assignments. Add `Muscle Targets` after `Coach Notes` in existing sheets
  before using **Copy Rows**, or use **Copy With Headers** for a new sheet.

Paste this tab-separated example into Sheets or directly into the app. Both
Date cells are blank. The example is also available as a [TSV fixture](tests/fixtures/sheets-muscle-targets.tsv).

```tsv
.	Date	Day	Exercise	Target	Actual	RIR	Mobility	Pain/Notes	Coach Notes	Muscle Targets
CURRENT WEEK		Mon	Floor press	40 lb×8					Keep wrists straight	chest:high, arms:low
CURRENT WEEK		Mon	Hip bridge	30 sec					Pause at the top	glutes:medium, hamstrings:low
```

## Local development

Use Node **24.18.0** and pnpm **11.9.0**. Only pnpm is used for dependencies
and scripts; no Python installation is required.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open `http://127.0.0.1:5173/apps/workout/`. The development server does not enable
service workers. `config/app.ts` validates the app ID, production base path,
existing database identity and local-first defaults.

```sh
pnpm exec playwright install chromium
pnpm verify
pnpm preview --host 127.0.0.1
```

Open `http://127.0.0.1:4173/apps/workout/` to test the built PWA. `pnpm verify`
runs typechecking, lint, unit/component/storage tests, infrastructure tests,
production build, SHA-256 artifact validation and Chromium workflows. Linux
release-operation tests skip on Windows; run `pnpm test:infra` under Linux with
rsync and util-linux `flock` to cover them. These are deployment tools, not app servers.
`pnpm test:nginx` additionally needs Linux and Docker, or use
`pnpm test:nginx --nginx /path/to/nginx` with an isolated local Nginx binary.
It exercises the actual Nginx include with the built artifact. CI runs both
on GitHub-hosted Ubuntu. Optional GitHub onboarding uses Windows PowerShell;
its offline suite runs inside `test:infra` on Windows.

Other commands: `pnpm app:config`, `pnpm test`, `pnpm test:e2e`, `pnpm build`.
Build first when running `test:e2e` separately. `pnpm validate:artifact` rechecks
an existing build. The output is exclusively `dist/`.
See [Node-only migration and verification](docs/NODE_ONLY_MIGRATION.md) for the
coverage comparison, environment proof and Studio follow-up.

## Human QA demo · Question 2

Use the local preview in a private browser window and select **DEMO Monday**.

1. Open **Edit Day's Workout**. Try renaming or reordering an exercise and
   changing a set target. Select **Save workout plan** to carry those targets into
   the next workout, or **Cancel** to return to the day with the existing plan.
2. Select **Start Workout**, then expand **Exercise feedback** below the set
   controls. Pick an RIR and mobility rating and enter different text in
   **Pain/Notes** and **Coach Notes**. Reload and expand **Exercise feedback**
   again to check that all four entries were kept for that exercise.

For both screens with sample values, run `pnpm build` and
`pnpm test:e2e --grep "Question 2"`. The test opens both views at phone width
in an isolated browser context and writes `01-day-plan-editor.png` and
`02-guided-exercise-feedback.png` under `test-results/`. Both images are also
attached to Question 2 in the Playwright HTML report.

## Offline and local data

IndexedDB **workout-companion**, version **2**, holds confirmed plans, sessions
and the durable sync outbox. Draft recovery uses `workout-companion-draft-v1`.
Only confirmed saves enter synchronization.

Storage belongs to the browser profile and origin, so localhost, another browser,
and the production HTTPS origin do not share records. Moving to the production
URL cannot automatically transfer data from another origin. Clearing browser
storage, private browsing, eviction or device loss can remove local data. Download
a local backup from **Advanced sync settings** to keep a copy outside the browser.

After one successful online installation the service worker caches the app shell
under `/apps/workout/`. Offline deep links load the same existing runner; this
integration does not add route-specific screens. Workouts can be edited and saved
offline. Updates wait for an explicit reload; save or discard edits first.

## Deployment

The GitHub workflow defaults to **CI only**. Deployment requires the repository
variable `ENABLE_DEPLOYMENT` to be exactly the case-sensitive text `true`, the
production branch, a supported event, successful checks and the production
environment. This task does not set that variable or enable deployment.

See [deployment setup and release protocol](docs/deployment.md),
[status and rollback](docs/troubleshooting.md), and
[integration decisions and verification](docs/deployment-integration.md).
The server infrastructure is already provisioned; do not rerun bootstrap.

## Synchronization

Open Workout at **https://www.nickbuzzerio.com/apps/workout/** on both devices. Sign in when prompted. A current build restores the household session, finds the personal workout space and saves a recoverable local copy before the first reconciliation. If several spaces could be the right one, the header asks once. The device keeps its binding through updates, restarts and sign-in.

Confirmed saves, opening the app, returning to it and reconnecting trigger two-way sync. **Sync** starts an immediate pass. **Review conflicts** opens both versions for a decision. Advanced settings contain preserved copies, People, pause and diagnostics.

The app displays its running release and Git commit. It checks the active site's `release.json` before syncing. **Reload to update** applies the deployed build after unsaved edits are saved. Offline saves and their operation IDs stay in IndexedDB.

See the [interaction pattern for personal apps](docs/SYNC_DEVELOPMENT.md#shared-interaction-pattern)
and the [implemented exchange contract](docs/sync-contract.md).

The owner controls Git staging, commits, merges and pushes. Future ideas in
[the product brief](docs/PRODUCT_BRIEF.md) are outside this integration's scope.

[Windows GitHub deployment onboarding](docs/github-onboarding.md) configures
repository variables and an exact production-branch environment with deployment
disabled. Add only `DEPLOY_SSH_KEY` manually, then separately opt in after review.
