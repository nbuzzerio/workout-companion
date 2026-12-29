import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { fixture, password, type Fixture } from '../support/local-service.mjs'
import { SessionStore, openDatabase } from '../../src/storage'
import { SyncStore } from '../../src/sync-store'
import { JournalStore } from '../../src/journal-store'
import { SyncEngine } from '../../src/sync-engine'
import { SyncApi } from '../../src/sync-api'
import { exchangeSchema, type Operation, type Space } from '../../src/sync'
import { createSession, demoPlan, type Plan } from '../../src/workouts'
import { recordSet, skipSets, startGuidedWorkout } from '../../src/guided-workout'
import { importedPlan, inspectSheetsOccurrence } from '../../src/sheets-week-import'
import { readTrainingReport } from '../../src/training-report-store'
import { localPersonId } from '../../src/journal'
let f: Fixture, space: Space
beforeEach(async () => { f = await fixture(); space = f.space() })
afterEach(async () => { await f.close() })
async function device() {
  const name = crypto.randomUUID(); const open = () => openDatabase(name); const store = new SyncStore(open); const local = new SessionStore(open)
  const api = new SyncApi(f.clientFetch()); await api.login(password)
  const engine = new SyncEngine(store, api, async work => work())
  return { store, local, api, engine, open }
}
async function connect(d: Awaited<ReturnType<typeof device>>) {
  await d.engine.run(true)
  expect(await d.store.settings()).toMatchObject({ phase: 'ready', spaceId: space.id, principalId: f.owner })
  expect((await d.store.settings()).error).toBeUndefined()
}
function put(value = demoPlan, baseServerVersion: string | null = null): Operation { return { operationId: crypto.randomUUID(), kind: 'plan', recordId: value.id, type: 'put', schemaVersion: 1, baseServerVersion, value, people: [], resurrect: false } }

test('real HTTP auth rejects invalid credentials, protects exchange, restores CSRF, expires and logs out', async () => {
  const api = new SyncApi(f.clientFetch())
  await expect(api.restore()).rejects.toThrow('Authentication expired')
  await expect(api.login('bad')).rejects.toThrow('Incorrect')
  await api.login(password); const csrf = api.session!.csrfToken; api.session = null
  await api.restore(); expect(api.session!.csrfToken).toBe(csrf)
  api.session!.csrfToken = 'wrong'; await expect(api.createPerson(crypto.randomUUID(), 'Test')).rejects.toThrow('CSRF_REQUIRED')
  await api.restore(); await api.logout(); await expect(api.restore()).rejects.toThrow('Authentication expired')
})

test('restoring the live cookie replaces a stale tab token before sending queued operations', async () => {
  const d = await device()
  await connect(d)
  await d.local.ensurePlan(demoPlan)
  const [op] = await d.store.batch()
  d.api.session!.csrfToken = 'stale-token'
  await d.engine.run()
  expect((await d.store.summary()).pending).toBe(0)
  expect((await d.store.settings()).error).toBeUndefined()
  expect(f.db.prepare('SELECT operation_id FROM sync_operations').all()).toEqual([{ operation_id: op.operationId }])
})

test('an imported week and 65,536-byte completion survive HTTP upload, independent restore and both exports', async () => {
  const a = await device(), b = await device()
  await connect(a)
  const date = '2031-04-08'
  const cue = '漢'.repeat(21_664) + 'ab'
  const target = { kind: 'weight', pounds: 20, reps: 8 } as const
  const workouts = ([{ date, weekday: 2 }, { date: '2031-04-13', weekday: 0 }] as const).map(slot => ({
    destination: inspectSheetsOccurrence(slot, [], []),
    plan: importedPlan(slot, [{ name: 'Goblet squat', instructions: slot.weekday ? cue : 'Pause.', targets: [target] }]),
  }))
  await a.local.saveImportedWeek(workouts)
  await a.engine.run(true)
  expect(await a.store.summary()).toMatchObject({ pending: 0, conflicts: 0 })
  const completed = await a.local.complete(recordSet(startGuidedWorkout(workouts[0].plan, date), target, true))
  expect(new TextEncoder().encode(JSON.stringify(completed)).length).toBe(65_536)
  await a.engine.run(true)
  expect(await a.store.summary()).toMatchObject({ pending: 0, conflicts: 0 })
  await connect(b)
  expect(await b.local.plans()).toEqual(expect.arrayContaining(workouts.map(row => row.plan)))
  expect(await b.local.list()).toEqual([completed])
  for (const period of ['day', 'week'] as const) {
    const report = await readTrainingReport(b.open, period, date, localPersonId)
    expect(report.sheets.rows[0]).toEqual(['CURRENT WEEK', date, 'Tue', 'Goblet squat', '20 lb×8', '20 lb×8', '', '', '', '', '', cue])
  }
})

test('two independent databases sync confirmed history, offline edits, People associations and conflicts', async () => {
  const a = await device(), b = await device()
  await a.local.ensurePlan(demoPlan); const saved = await a.local.save(createSession(demoPlan, '2026-11-09')); await connect(a); await connect(b)
  expect(await b.local.list()).toEqual([saved])
  const person1 = f.person('A'), person2 = f.person('B')
  await a.store.tag('session', saved.id, [{ personId: person1.id, role: 'subject' }, { personId: person2.id, role: 'participant' }]); await a.engine.run(true); await b.engine.run(true)
  expect((await b.store.view()).metadata.find(m => m.id === `session:${saved.id}`)?.people).toHaveLength(2)
  expect((await b.store.view()).people).toHaveLength(2)
  const sa = (await a.local.list())[0], sb = (await b.local.list())[0]
  await a.local.save({ ...sa, exercises: [{ ...sa.exercises[0], sets: [{ kind: 'weight', pounds: 101, reps: 5 }] }] })
  await b.local.save({ ...sb, exercises: [{ ...sb.exercises[0], sets: [{ kind: 'weight', pounds: 202, reps: 6 }] }] })
  await a.engine.run(true); await b.engine.run(true)
  const c = (await b.store.view()).conflicts[0]; expect(c.code).toBe('VERSION_CONFLICT'); expect((await b.store.view()).pending.length).toBeGreaterThan(0)
  await b.store.resolve(c.id, c.generation, 'local'); await b.engine.run(true); await a.engine.run(true)
  expect((await a.local.list())[0].exercises[0].sets[0]).toMatchObject({ pounds: 202 })
  expect((await b.store.view()).pending).toEqual([])
})

test('guided targets, richer actuals, and skips round-trip through the version 1 service', async () => {
  const a = await device(), b = await device()
  const plan = { ...demoPlan, id: 'synthetic-guided', exercises: [
    { id: 'band', name: 'Band row', sets: [], prescription: [{ kind: 'band' as const, resistance: 'medium', reps: 10, perSide: true }] },
    demoPlan.exercises[1],
  ] }
  await a.local.ensurePlan(plan)
  const draft = startGuidedWorkout(plan, '2026-11-09')
  const bandLogged = recordSet(draft, { kind: 'band', resistance: 'light', reps: 8, perSide: true }, true)
  const skipped = skipSets(bandLogged, 'set', 'Machine occupied')
  const saved = await a.local.complete(recordSet(skipped, { kind: 'machine', position: 'P12', reps: 10 }, true))
  await connect(a)
  await connect(b)
  expect(await b.local.plans()).toEqual([plan])
  expect(await b.local.list()).toEqual([saved])
  expect((await a.store.summary()).pending).toBe(0)
  expect(saved.exercises.map(exercise => exercise.sets)).toEqual([[], [{ kind: 'machine', position: 'P12', reps: 10 }]])
})

test('journal weeks stay with their device and person while the service exchanges saved workouts', async () => {
  const a = await device(), b = await device()
  const person = f.person('Journal fixture')
  const date = '2026-11-23'
  const journal = new JournalStore(a.open)
  await journal.save(person.id, date, { notes: 'Even pace.', energy: 4 })
  await a.local.ensurePlan(demoPlan)
  const saved = await a.local.complete(createSession(demoPlan, date))
  await connect(a)
  await connect(b)
  expect(await b.local.list()).toEqual([saved])
  expect((await journal.day(person.id, date)).people).toContainEqual(person)
  const week = await journal.week(person.id, date, '2026-11-29')
  const backup = await a.store.export()
  expect(week.entries).toHaveLength(1)
  expect(backup.journals).toEqual(week.entries)
  expect(backup.sessions).toEqual([saved])
  expect(await a.store.batch()).toEqual([])
  expect((await new JournalStore(b.open).week(person.id, date, '2026-11-29')).entries).toEqual([])
})

test('one-time plans and fresh guided sessions round-trip through the version 1 service', async () => {
  const a = await device(), b = await device()
  const date = '2026-11-26'
  const plan: Plan = {
    version: 1, id: `sheets-${date}-2`, workoutDate: date, weekday: 2, name: 'Imported workout', demo: false,
    exercises: [{ id: 'cooldown', name: 'Cooldown', sets: [], prescription: [{ kind: 'freeform', value: 'Two easy rounds' }], coachNotes: 'Keep an easy pace' }],
  }
  await a.local.ensurePlan(demoPlan)
  const imported = await a.local.saveImportedPlan(plan)
  const session = await a.local.save(startGuidedWorkout(imported, date))
  await connect(a)
  await connect(b)
  expect(await b.local.plans()).toEqual([demoPlan, plan])
  expect(await b.local.list()).toEqual([session])
    expect(session.exercises[0].feedback).toEqual({ coachNotes: 'Keep an easy pace' })
  expect(session.actualsStartEmpty).toBe(true)
  expect((await a.store.summary()).pending).toBe(0)
})

test('lost HTTP response replays identical immutable operation and server applies only once', async () => {
  const d = await device(); await connect(d); await d.local.ensurePlan(demoPlan)
  const original = f.clientFetch(); const api = new SyncApi(original); await api.login(password)
  let drop = true; const requests: string[] = []
  const flaky = new SyncApi(async (url, init) => { const r = await original(url, init); if (String(url).endsWith('/exchange') && JSON.parse(String(init?.body)).changes.length) { requests.push(String(init?.body)); if (drop) { drop = false; throw new Error('Lost response') } } return r }); flaky.session = api.session
  const engine = new SyncEngine(d.store, flaky, async work => work())
  const before = await d.store.batch(); await engine.run(true); expect(await d.store.batch()).toEqual(before)
  await engine.run(true); expect((await d.store.view()).pending).toEqual([])
  expect(JSON.parse(requests[0]).changes).toEqual(JSON.parse(requests[1]).changes)
  expect(f.db.prepare('SELECT * FROM records').all()).toHaveLength(1)
  expect(f.db.prepare('SELECT * FROM sync_operations').all()).toHaveLength(1)
})

test('actual fixed ceiling accepts a write outside its page and client never downgrades acknowledgement', async () => {
  const d = await device(); await connect(d)
  for (let i = 0; i < 4; i++) f.exchange(space.id, [put({ ...demoPlan, id: `remote-${i}` })])
  const settings = await d.store.settings()
  const request = { protocolVersion: 1 as const, appId: 'workout' as const, deviceId: settings.deviceId, spaceId: space.id, cursor: settings.cursor, limit: 1, changes: [] as Operation[] }
  const first = await d.api.exchange(request); expect(first.hasMore).toBe(true); await d.store.apply(first, [], space.id)
  await d.local.ensurePlan(demoPlan); const ops = await d.store.batch()
  const second = await d.api.exchange({ ...request, cursor: first.cursor, changes: ops }); expect(second.acceptedOperationIds).toContain(ops[0].operationId); expect(second.changes.some(c => c.recordId === demoPlan.id)).toBe(false)
  await d.store.apply(second, ops, space.id)
  const restarted = new SyncEngine(new SyncStore(d.open), d.api, async work => work()); await restarted.run(true)
  expect((await d.store.view()).plans).toHaveLength(5); expect((await d.store.view()).metadata.find(m => m.id === `plan:${demoPlan.id}`)?.version).toBe('1')
})

test('real SQLite restore preserves acknowledged missing records and pending edits for explicit recovery', async () => {
  const d = await device(); await connect(d); const backup = await f.backup()
  await d.local.ensurePlan(demoPlan); await d.engine.run(true)
  const s = await d.local.complete(createSession(demoPlan, '2026-11-09'))
  const pending = await d.store.batch(); await f.restore(backup)
  await d.engine.run(true); expect((await d.store.settings()).error).toContain('Authentication expired')
  await d.api.login(password); await d.engine.run(true)
  expect((await d.store.settings()).phase).toBe('recovery'); expect(await d.store.batch()).toEqual(pending); expect(await d.local.reopen(s.id)).toEqual(s)
  await d.store.reconcile(); const conflicts = (await d.store.view()).conflicts; expect(conflicts).toHaveLength(2)
  for (const c of conflicts) await d.store.resolve(c.id, c.generation, 'local')
  await d.engine.run(true); expect((await d.store.view()).pending).toEqual([]); expect(f.db.prepare('SELECT * FROM records').all()).toHaveLength(2)
})

test('real delete, explicit resurrection and rejection preserve data until resolution', async () => {
  const a = await device(), b = await device(); await a.local.ensurePlan(demoPlan); await connect(a); await connect(b)
  await a.store.delete('plan', demoPlan.id); await a.engine.run(true); await b.engine.run(true)
  const conflict = (await b.store.view()).conflicts[0]; expect(conflict.current?.deleted).toBe(true)
  expect((await b.store.view()).plans).toHaveLength(1)
  await b.store.resolve(conflict.id, conflict.generation, 'local'); expect((await b.store.batch())[0]).toMatchObject({ resurrect: true, baseServerVersion: '2' })
  await b.engine.run(true); await a.engine.run(true); expect((await a.store.view()).plans).toHaveLength(1)
  const result = exchangeSchema.parse(f.exchange(space.id, [put({ ...demoPlan, id: 'rejected', name: '' })])); expect(result.rejected).toHaveLength(1)
})

test('independent records from two devices survive downtime and authentication expiry', async () => {
  const a = await device(), b = await device(); await connect(a); await connect(b)
  const x = await a.local.complete(createSession(demoPlan, '2026-11-08')), y = await b.local.complete(createSession(demoPlan, '2026-11-09'))
  f.db.prepare('DELETE FROM sessions').run(); await a.engine.run(true); expect((await a.store.view()).pending).toHaveLength(1)
  const down = new SyncEngine(b.store, new SyncApi(async () => { throw Error('Backend unavailable') }), async work => work()); await down.run(true)
  expect((await b.store.view()).pending).toHaveLength(1); expect((await b.store.settings()).nextRetry).toBeGreaterThan(Date.now())
  await a.api.login(password); await b.api.login(password)
  await a.engine.run(true); await b.engine.run(true); await a.engine.run(true)
  expect((await a.local.list()).map(s => s.id).sort()).toEqual([x.id, y.id].sort()); expect((await b.local.list()).map(s => s.id).sort()).toEqual([x.id, y.id].sort())
})

test('real migration fixture uploads existing completed history without rewriting IDs or metadata', async () => {
  const d = await device(); const value = { ...createSession(demoPlan, '2020-03-12'), status: 'completed' as const, revision: 73, futureMetadata: { preserved: true } }
  // Insert a legacy confirmed record without an outbox, as the additive migration does.
  const db = await d.open(); await new Promise<void>((resolve, reject) => { const tx = db.transaction(['plans', 'sessions'], 'readwrite'); tx.objectStore('plans').put(demoPlan); tx.objectStore('sessions').put(value); tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error) }); db.close()
  await connect(d)
  const fresh = await device(); await connect(fresh)
  expect(await fresh.local.reopen(value.id)).toEqual(value)
  expect((await d.store.view()).pending).toEqual([])
})

test('replayed directory create UUIDs recover lost responses without creating duplicates', async () => {
  const d = await device(); const intent = await d.store.creation('spaceCreation', 'Retry-safe')
  const first = await d.api.createSpace(intent.id, intent.name); const retry = await d.api.createSpace(intent.id, intent.name)
  expect(retry).toEqual(first); expect((await d.api.directory('spaces')).filter(x => x.id === intent.id)).toHaveLength(1)
  const person = await d.store.creation('personCreation', 'Retry-safe Person')
  await d.api.createPerson(person.id, person.name); await d.api.createPerson(person.id, person.name)
  expect(await d.api.directory('people')).toHaveLength(1)
})

test('initial staging and common-directory pagination resume across restart before installing server-only records', async () => {
  const d = await device()
  for (let i = 0; i < 30; i++) f.exchange(space.id, [put({ ...demoPlan, id: `paged-${i}` })])
  for (let i = 0; i < 55; i++) f.person(`Person ${i}`)
  await d.store.begin(space, f.owner, 0)
  const s = await d.store.settings()
  await d.store.prepareV2Stage(s.controlVersion!)
  const first = await d.api.exchangeV2({ protocolVersion: 2, reader: 2, writer: 2, appId: 'workout', deviceId: s.deviceId, spaceId: space.id, cursor: null, limit: 1, changes: [] })
  expect(first.hasMore).toBe(true); await d.store.stage(first)
  expect((await d.store.view()).plans).toEqual([]); expect((await d.store.settings()).stageCursor).toBe(first.cursor)
  const restarted = new SyncEngine(new SyncStore(d.open), d.api, async work => work()); await restarted.run(true)
  expect((await d.store.settings()).phase).toBe('ready')
  expect((await d.store.view()).people).toHaveLength(55)
  expect((await d.store.view()).plans).toHaveLength(30)
})

test('pause retains a server-accepted delayed response even if the other tab misses the abort notification', async () => {
  const d = await device(); await connect(d); await d.local.ensurePlan(demoPlan)
  const original = await d.store.batch(); const transport = f.clientFetch()
  let release!: () => void, notifyAccepted!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const accepted = new Promise<void>(resolve => { notifyAccepted = resolve })
  let delay = true
  const api = new SyncApi(async (url, init) => {
    const response = await transport(url, init)
    if (String(url).endsWith('/exchange') && delay && JSON.parse(String(init?.body)).changes.length) { delay = false; expect(response.ok).toBe(true); notifyAccepted(); await held }
    return response
  })
  await api.login(password)
  const engine = new SyncEngine(d.store, api, async work => work()); const running = engine.run(true)
  try {
    await accepted
    // Separate tab, deliberately without a BroadcastChannel listener in this
    // Node test. The transactional generation check must be sufficient alone.
    await new SyncEngine(new SyncStore(d.open)).pause()
    const paused = await d.store.view(); release(); await running
    expect(await d.store.view()).toEqual(paused); expect(await d.store.batch()).toEqual(original)
    await engine.run(true, false, space.id)
    expect((await d.store.view()).pending).toEqual([])
    expect((await d.store.view()).metadata[0].version).toBe('1')
    expect(f.db.prepare('SELECT * FROM sync_operations').all()).toHaveLength(1)
  } finally { release(); await running }
})

test('multiple personal spaces use the only established Workout stream and never redirect an existing binding', async () => {
  const other = f.space('Other app')
  const a = await device()
  await a.local.ensurePlan(demoPlan)
  await expect(a.engine.run(true)).rejects.toThrow('Choose which personal space')
  expect(await a.store.batch()).toHaveLength(1)
  f.exchange(space.id, [put({ ...demoPlan, id: 'existing-workout' })])
  await connect(a)
  expect((await a.local.plans()).map(plan => plan.id)).toEqual(expect.arrayContaining(['existing-workout', demoPlan.id]))
  f.exchange(other.id, [put({ ...demoPlan, id: 'other-workout' })])
  await a.local.complete(createSession(demoPlan, '2026-12-02'))
  const pending = await a.store.batch()
  f.db.prepare('UPDATE spaces SET archived = 1 WHERE id = ?').run(space.id)
  await a.engine.run(true)
  expect(await a.store.settings()).toMatchObject({ spaceId: space.id, error: expect.stringContaining('inactive') })
  expect(await a.store.batch()).toEqual(pending)
  expect(f.db.prepare('SELECT id FROM records WHERE space_id = ?').all(other.id)).toEqual([{ id: 'other-workout' }])
})

test('concurrent first devices converge on the same personal space in an empty directory', async () => {
  // The fixture creates an empty personal space for the other tests.
  f.db.prepare('DELETE FROM spaces WHERE id = ?').run(space.id)
  const a = await device(), b = await device()
  await Promise.all([a.local.ensurePlan(demoPlan), b.local.ensurePlan(demoPlan)])
  await Promise.all([a.engine.run(true), b.engine.run(true)])
  const directory = await a.api.directory('spaces')
  expect(directory).toHaveLength(1)
  for (const d of [a, b]) {
    expect(await d.store.settings()).toMatchObject({ spaceId: directory[0].id, phase: 'ready' })
    expect(await d.store.summary()).toMatchObject({ pending: 0, conflicts: 0 })
  }
})

test('a legacy disabled binding resumes only for its original household and space', async () => {
  const d = await device()
  await connect(d)
  await d.store.patch({ enabled: false })
  await d.local.ensurePlan(demoPlan)
  const ops = await d.store.batch()
  const other = await fixture()
  try {
    const api = new SyncApi(other.clientFetch())
    await api.login(password)
    await expect(new SyncEngine(d.store, api, async work => work()).run(true)).rejects.toThrow('household')
    expect(await d.store.batch()).toEqual(ops)
    expect(other.db.prepare('SELECT * FROM records').all()).toEqual([])
    f.space('Newer personal space')
    await d.engine.run(true)
    expect(await d.store.settings()).toMatchObject({ spaceId: space.id, enabled: true, phase: 'ready' })
    expect(await d.store.batch()).toEqual([])
  } finally { await other.close() }
})
