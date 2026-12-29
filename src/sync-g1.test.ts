import 'fake-indexeddb/auto'
import { expect, test, vi } from 'vitest'
import { allStores, openDatabase, request, transaction } from './database'
import { journalCollection, journalRecordId, localPersonId } from './journal'
import { JournalStore } from './journal-store'
import { SessionStore } from './storage'
import { same, type ExchangeRequest, type Operation, type Person, type Space } from './sync'
import { SyncApi } from './sync-api'
import { SyncEngine } from './sync-engine'
import { v2Mutation, type Outcome, type RemoteSnapshot, type V2Request } from './sync-g1'
import { enqueue, SyncStore, syncRecordByteLimit } from './sync-store'
import { readTrainingReport } from './training-report-store'
import { reviewPlanMove } from './plan-move'
import { importedPlan, inspectSheetsOccurrence, reviewSheetsWeek } from './sheets-week-import'
import { parseSheetsSelection } from './sheets-import'
import { buildWeek } from './weekly-planning'
import { createPlan, createSession, demoPlan, type Plan } from './workouts'
import { getGuide, recordSet, startGuidedWorkout } from './guided-workout'

const principalId = '12345678-1234-4123-8123-123456789000'
const space: Space = { id: '12345678-1234-4123-8123-123456789001', name: 'Synthetic workouts', kind: 'personal', archived: false, serverVersion: '1' }
const person: Person = { id: '12345678-1234-4123-8123-123456789003', displayName: 'Synthetic journal person', archived: false, serverVersion: '1' }
const monday = '2026-11-23'
const sunday = '2026-11-29'
const syntheticPassword = 'synthetic-workout-unit-password'

type Exchange = ExchangeRequest | V2Request
type WireOperation = Exchange['changes'][number]

// In-memory HTTP model of the client-facing G1 contract. Real service evidence
// comes from the separately provisioned Studio qualification browser test.
class Model {
  policy: { revision: number; minReader: number; minWriter: number; space?: 'either' | 'personal'; collections?: (typeof journalCollection)[] } = { revision: 1, minReader: 1, minWriter: 1 }
  spaces: Space[] = [space]
  genericWrites = false
  discovery = true
  flatPolicy = false
  dropWrite?: 1 | 2
  beforeExchange?: (exchange: Exchange) => void
  resetCursor = false
  requests: Exchange[] = []
  snapshots: RemoteSnapshot[] = []
  outcomes = new Map<string, { op: WireOperation; result: Outcome }>()

  client(): typeof fetch {
    let signedIn = false
    const session = { principalId, csrfToken: 'synthetic-csrf', expiresAt: Date.now() + 360000 }
    const error = (code: string, status: number) => Response.json({ error: { code } }, { status })
    return async (input, init) => {
      expect(init?.credentials).toBe('same-origin')
      const path = String(input)
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      if (path === '/api/v1/auth/household-login') {
        expect(body.password).toBe(syntheticPassword)
        signedIn = true
        return Response.json(session)
      }
      if (!signedIn) return error('UNAUTHENTICATED', 401)
      if (path === '/api/v1/auth/session') return Response.json(session)
      expect(new Headers(init?.headers).get('X-CSRF-Token')).toBe(session.csrfToken)
      if (path === '/api/v1/auth/logout') {
        signedIn = false
        return new Response(null, { status: 204 })
      }
      if (path === '/api/v1/apps/workout/sync-capabilities') {
        if (!this.discovery) return error('NOT_FOUND', 404)
        const policy = { name: 'Workout', space: 'personal', ...this.policy }
        return Response.json({ appId: 'workout', protocols: [1, 2], genericWrites: this.genericWrites, ...(this.flatPolicy ? policy : { policy }) })
      }
      if (path === '/api/v1/spaces?limit=100') return Response.json({ items: this.spaces, after: null, hasMore: false })
      if (path === '/api/v1/people?limit=100') return Response.json({ items: [person], after: null, hasMore: false })
      if (path === `/api/v1/spaces/${space.id}`) {
        const found = this.spaces.find(item => item.id === space.id)
        return found ? Response.json(found) : error('NOT_FOUND', 404)
      }
      if (path === '/api/v1/common/changes') return Response.json({ protocolVersion: 1, cursor: 'common', hasMore: false, changes: [{ entityType: 'person', value: person }, { entityType: 'space', value: space }] })
      expect(path).toBe('/api/v1/apps/workout/exchange')
      const exchange: Exchange = body
      this.requests.push(exchange)
      this.beforeExchange?.(exchange)
      expect(exchange.spaceId).toBe(space.id)
      if (exchange.protocolVersion === 2) expect(exchange).toMatchObject({ reader: 2, writer: 2 })
      if (exchange.protocolVersion < this.policy.minReader) return error('READER_UPDATE_REQUIRED', 409)
      if (exchange.changes.length && exchange.protocolVersion < this.policy.minWriter) return error('WRITER_UPDATE_REQUIRED', 409)
      if (exchange.protocolVersion === 2 && exchange.changes.length && !this.genericWrites) return error('GENERIC_NOT_ACTIVATED', 409)
      if (exchange.cursor && this.resetCursor) { this.resetCursor = false; return error('CURSOR_RESET_REQUIRED', 409) }
      const results = exchange.changes.map(op => this.apply(op, exchange.deviceId, exchange.protocolVersion))
      if (results.some(r => r.status === 'accepted') && this.dropWrite === exchange.protocolVersion) { this.dropWrite = undefined; throw new TypeError('Synthetic connection interruption after commit') }
      const start = Number(exchange.cursor?.split(':')[1] ?? 0)
      const changes = this.snapshots.slice(start, start + exchange.limit)
      const summaries = exchange.protocolVersion === 1 ? {
        acceptedOperationIds: results.flatMap(r => r.status === 'accepted' ? [r.operationId] : []),
        rejected: results.filter(r => r.status === 'rejected'), conflicts: results.filter(r => r.status === 'conflict'),
      } : {}
      return Response.json({ protocolVersion: exchange.protocolVersion, results, changes, cursor: `seq:${start + changes.length}`, hasMore: start + changes.length < this.snapshots.length, ...summaries })
    }
  }

  apply(op: WireOperation, deviceId: string, protocol: 1 | 2): Outcome {
    const existing = this.outcomes.get(op.operationId)
    if (existing) {
      expect(op).toEqual(existing.op)
      return existing.result
    }
    const current = this.snapshots.findLast(snapshot => snapshot.kind === op.kind && snapshot.recordId === op.recordId) ?? null
    const head = current?.serverVersion ?? null
    let result: Outcome
    if (op.baseServerVersion !== head) result = { operationId: op.operationId, status: 'conflict', code: 'VERSION_CONFLICT', current, serverVersion: head }
    else {
      if (op.kind === 'journal') expect(protocol === 2 && this.policy.collections?.some(item => same(item, journalCollection))).toBe(true)
      if (protocol === 2 && op.type === 'delete') expect(op).toHaveProperty('schemaVersion', 1)
      const serverVersion = String(Number(head) + 1)
      this.snapshots.push({ kind: op.kind, recordId: op.recordId, schemaVersion: 1, serverVersion,
        deleted: op.type === 'delete', value: op.type === 'put' ? op.value : null, people: op.type === 'put' ? op.people : current?.people ?? [],
        deviceId, updatedBy: principalId, createdAt: '2026-11-23T11:00:00Z', updatedAt: '2026-11-23T11:00:00Z' })
      result = { operationId: op.operationId, status: 'accepted', serverVersion }
    }
    this.outcomes.set(op.operationId, { op, result })
    return result
  }
}

test('V2 emits the supplied G1 put shape and keeps resurrection explicit', () => {
  const recordId = '12345678-1234-4123-8123-123456789003'
  const put = {
    operationId: '12345678-1234-4123-8123-123456789000', recordId, kind: 'plan', type: 'put',
    schemaVersion: 1, baseServerVersion: null, value: { id: recordId, version: 1, name: 'Baseline', weekday: 1, demo: false, exercises: [] }, people: [],
  } as const
  const operation: Operation = { ...put, value: { ...put.value, exercises: [] }, people: [], resurrect: false }
  expect(v2Mutation(operation)).toEqual(put)
  expect(operation.resurrect).toBe(false)
  expect(v2Mutation({ ...operation, baseServerVersion: '2', resurrect: true })).toEqual({ ...put, baseServerVersion: '2', resurrect: true })
})

test('V2 rejects an inconsistent summary and an acknowledgement for a different operation', async () => {
  const deviceId = crypto.randomUUID()
  const put = v2Mutation({ operationId: crypto.randomUUID(), recordId: demoPlan.id, kind: 'plan', type: 'put',
    schemaVersion: 1, baseServerVersion: null, value: demoPlan, people: [], resurrect: false })
  const exchange: V2Request = { protocolVersion: 2, reader: 2, writer: 2, appId: 'workout', deviceId, spaceId: space.id, cursor: null, limit: 25, changes: [put] }
  const accepted = { operationId: put.operationId, status: 'accepted', serverVersion: '1' }
  const page = { protocolVersion: 2, cursor: 'seq:1', hasMore: false, changes: [], results: [accepted] }
  const api = (body: unknown) => new SyncApi(async () => Response.json(body))
  await expect(api(page).exchangeV2(exchange)).resolves.toMatchObject({ results: [accepted] })
  await expect(api({ ...page, acceptedOperationIds: [] }).exchangeV2(exchange)).rejects.toThrow('Invalid operation outcomes')
  await expect(api({ ...page, results: [{ ...accepted, operationId: crypto.randomUUID() }] }).exchangeV2(exchange)).rejects.toThrow('Invalid operation outcomes')
})

async function device(model: Model, transport = model.client()) {
  const name = crypto.randomUUID(), open = () => openDatabase(name)
  const api = new SyncApi(transport)
  const sync = new SyncStore(open)
  const local = new SessionStore(open)
  const journal = new JournalStore(open)
  const engine = () => new SyncEngine(new SyncStore(open), api, async work => work())
  await api.login(syntheticPassword)
  return { open, sync, local, journal, engine, api, run: () => engine().run(true) }
}

test.each([
  { mode: 'fallback 1/1', revision: 0, floor: 1, genericWrites: false, flatPolicy: true },
  { mode: 'activated 2/2', revision: 2, floor: 2, genericWrites: true, flatPolicy: false },
] as const)('$mode discovery with either policy binds only a personal Space and sends the protected write', async ({ revision, floor, genericWrites, flatPolicy }) => {
  const model = new Model(), a = await device(model)
  model.policy = { revision, minReader: floor, minWriter: floor, space: 'either' }
  model.genericWrites = genericWrites
  model.flatPolicy = flatPolicy
  model.spaces = [{ ...space, id: crypto.randomUUID(), kind: 'shared' }, space]
  const saved = await a.local.save(startGuidedWorkout(demoPlan, monday))

  await a.run()

  expect(await a.sync.settings()).toMatchObject({ spaceId: space.id, observedPolicy: model.policy })
  expect(model.requests).toContainEqual(expect.objectContaining({ protocolVersion: 2, changes: [] }))
  const writes = model.requests.filter(exchange => exchange.changes.length)
  expect(writes).toEqual([expect.objectContaining({ protocolVersion: floor, changes: [expect.objectContaining({ kind: 'session', recordId: saved.id })] })])
  expect(model.snapshots).toContainEqual(expect.objectContaining({ kind: 'session', recordId: saved.id }))
  expect(await a.sync.summary()).toMatchObject({ pending: 0, conflicts: 0 })

  await a.journal.save(person.id, monday, { notes: 'Local without journal enrollment', energy: 4 })
  await a.run()
  expect(await a.journal.day(person.id, monday)).toMatchObject({ linked: false, entry: { energy: 4 } })
  expect(model.requests.flatMap<WireOperation>(exchange => exchange.changes).some(operation => operation.kind === 'journal')).toBe(false)

  model.spaces = [{ ...space, kind: 'shared' }]
  const traffic = model.requests.length
  await a.run()
  expect(model.requests).toHaveLength(traffic)
  expect(await a.sync.settings()).toMatchObject({ spaceId: space.id, error: expect.stringContaining('personal space') })
})

test('an automatic V2 upload resumes at the stored retry deadline after the preflight download fails', async () => {
  const model = new Model(), a = await device(model)
  model.policy = { revision: 2, minReader: 2, minWriter: 2 }
  model.genericWrites = true
  await a.run()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.stubGlobal('BroadcastChannel', undefined)
  const engine = a.engine()
  const activity = vi.fn()
  const stop = engine.start(activity)
  try {
    await vi.waitFor(() => expect(activity).toHaveBeenLastCalledWith(false))
    const startupCalls = activity.mock.calls.length
    await vi.advanceTimersByTimeAsync(2500)
    await vi.waitFor(() => {
      expect(activity.mock.calls.length).toBeGreaterThan(startupCalls)
      expect(activity).toHaveBeenLastCalledWith(false)
    })
    model.beforeExchange = exchange => {
      expect(exchange.changes).toEqual([])
      model.beforeExchange = undefined
      throw new TypeError('Synthetic interruption before dispatch')
    }
    const saved = await a.local.save(startGuidedWorkout(demoPlan, monday))
    await vi.waitFor(async () => expect((await a.sync.settings()).error).toMatch(/Could not reach/))
    const retryAt = (await a.sync.settings()).nextRetry
    const [pending] = (await a.sync.view()).pending
    expect(pending).toMatchObject({ recordId: saved.id, dispatched: null })
    const traffic = model.requests.length
    await vi.advanceTimersByTimeAsync(retryAt - Date.now() - 1)
    expect(model.requests).toHaveLength(traffic)
    await vi.advanceTimersByTimeAsync(251)
    await vi.waitFor(async () => expect(await a.sync.summary()).toMatchObject({ pending: 0, conflicts: 0 }))
    expect(model.outcomes.get(pending.id)?.result).toMatchObject({ status: 'accepted', serverVersion: '1' })
  } finally {
    stop()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

test('an interrupted V1 attempt survives freeze and activation without duplicate delivery; independent weekly reports agree', async () => {
  const model = new Model(), a = await device(model)
  const plan = { ...demoPlan, id: 'qualify-monday', name: 'Synthetic Monday', demo: false, workoutDate: monday, extensions: { future: ['retained'] } }
  await a.local.saveImportedPlan(plan)
  await a.sync.tag('plan', plan.id, [{ personId: person.id, role: 'subject' }])
  const legacy = await a.local.save({ ...createSession(plan, sunday), planWeekday: 0, exercises: [{ ...plan.exercises[0], sets: plan.exercises[0].sets.slice(0, 1) }] })
  await a.sync.tag('session', legacy.id, [{ personId: person.id, role: 'subject' }])
  // A V3 database opened by the old bundle did not record the send protocol.
  await a.sync.write(async tx => {
    for (const row of (await request(tx.objectStore('syncOutbox').getAll()))) {
      delete row.dispatched
      await request(tx.objectStore('syncOutbox').put(row))
    }
  })
  model.dropWrite = 1
  await a.run()
  const before = await a.sync.view()
  expect(before.pending.length).toBeGreaterThan(0)
  expect(before.settings.error).toMatch(/Could not reach/)
  const committed = [...model.outcomes.keys()]
  expect(committed.length).toBeGreaterThan(0)
  expect(model.requests.filter(r => r.changes.length).every(r => r.protocolVersion === 1)).toBe(true)

  model.policy = { revision: 2, minReader: 1, minWriter: 2, collections: [journalCollection] }
  const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const guided = await a.local.save(recordSet(startGuidedWorkout(plan, monday), { kind: 'weight', pounds: 77, reps: 6 }, true))
  await a.sync.tag('session', guided.id, [{ personId: person.id, role: 'subject' }])
  const traffic = model.requests.length
  await a.run()
  expect(model.requests).toHaveLength(traffic)
  offline.mockRestore()
  await a.run()
  expect(model.requests.slice(traffic).every(r => r.protocolVersion === 2 && r.changes.length === 0)).toBe(true)
  expect((await a.sync.settings()).compatibilityNotice).toMatch(/downloads only/)
  expect((await new SessionStore(a.open).reopen(guided.id))?.guidance?.cursor).toBe(1)
  const settings = await a.sync.settings()
  model.policy = { ...model.policy, revision: 3, minReader: 2 }
  model.genericWrites = true
  const activation = model.requests.length
  await a.run()
  expect(await a.sync.summary()).toMatchObject({ pending: 0, conflicts: 0 })
  expect(await a.sync.settings()).toMatchObject({ deviceId: settings.deviceId, spaceId: settings.spaceId, principalId, observedPolicy: { revision: 3, minReader: 2, minWriter: 2 } })
  expect(model.requests.slice(activation).every(r => r.protocolVersion === 2)).toBe(true)
  expect(model.requests.slice(activation).flatMap<WireOperation>(r => r.changes).some(op => committed.includes(op.operationId))).toBe(false)
  expect((await a.sync.view()).metadata.flatMap(row => row.receipts ?? []).some(receipt => receipt.result.status === 'observed')).toBe(true)

  const b = await device(model)
  await b.run()
  expect((await b.sync.settings()).deviceId).not.toBe(settings.deviceId)
  expect(await b.local.plans()).toEqual([plan])
  expect(await new SessionStore(b.open).reopen(guided.id)).toEqual(guided)
  expect(getGuide((await b.local.reopen(legacy.id))!).sets[0][0]).toMatchObject({ prefillSource: 'saved-set' })
  const author = await readTrainingReport(a.open, 'week', sunday, person.id)
  const replica = await readTrainingReport(b.open, 'week', sunday, person.id)
  expect(replica).toEqual(author)
  expect(author.markdown).toContain('Synthetic Monday')
  expect(author.markdown).toContain('Actual 77 lb')
  expect(author.markdown).toContain('completion unverified')

  await expect(a.api.exchange({ protocolVersion: 1, appId: 'workout', deviceId: settings.deviceId, spaceId: space.id, cursor: null, limit: 1, changes: [] })).rejects.toMatchObject({ code: 'READER_UPDATE_REQUIRED' })
})

test('W03 Tuesday import rejects 65,536 → 65,718 bytes, then delivers an exact-limit completion to both reports', async () => {
  const model = new Model(), writer = await device(model)
  model.policy = { revision: 3, minReader: 2, minWriter: 2 }
  model.genericWrites = true
  await writer.run()
  const date = '2031-04-08'
  const rows = parseSheetsSelection([
    ['CURRENT WEEK', '', 'Mon', 'Row', 'P9×12', '', '', '', '', '', '', ''],
    ['CURRENT WEEK', '', 'Tue', 'Goblet squat', '20 lb×8', '', '', '', '', '', '', 'a'.repeat(65_176)],
  ].map(row => row.join('\t')).join('\n')).week!
  const workouts = reviewSheetsWeek(rows, date, [], [])!.workouts.map(({ destination, exercises }) => ({
    destination, plan: importedPlan(destination, exercises.map(({ name, targets, instructions }) => ({ name, targets, instructions }))),
  }))
  const plan = workouts[1].plan
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
  expect(bytes(plan)).toBe(65_536)
  const perform = (plan: Plan) => recordSet(startGuidedWorkout(plan, date), plan.exercises[0].sets[0], true)
  expect(bytes({ ...perform(plan), revision: 1, status: 'completed' })).toBe(65_718)
  const before = await writer.sync.view()
  await expect(writer.local.saveImportedWeek(workouts)).rejects.toThrow(/2031-04-08.*completed.*65,718/)
  expect(await writer.sync.view()).toEqual(before)
  await expect(writer.local.saveImportedPlan(plan)).rejects.toThrow(/completed.*65,718/)
  const cue = '漢'.repeat(21_664) + 'ab'
  plan.exercises[0].instructions = cue
  await writer.local.saveImportedWeek(workouts)
  await writer.run()
  expect(await writer.sync.summary()).toMatchObject({ pending: 0, conflicts: 0 })
  const persisted = (await new SessionStore(writer.open).plans()).find(p => p.id === plan.id)!
  expect(persisted).toEqual(plan)
  await expect(writer.local.savePlan(persisted, [{ ...plan.exercises[0], instructions: cue + 'a' }])).rejects.toThrow(/completed.*65,537/)
  const completed = await writer.local.complete(perform(persisted))
  expect(bytes(completed)).toBe(65_536)
  await writer.run()
  expect(await writer.sync.summary()).toMatchObject({ pending: 0, conflicts: 0 })
  const reader = await device(model)
  await reader.run()
  expect(await reader.local.plans()).toContainEqual(plan)
  expect(await reader.local.list()).toEqual([completed])
  for (const period of ['day', 'week'] as const) {
    const report = await readTrainingReport(reader.open, period, date, localPersonId)
    expect(report.sheets.rows).toEqual([['CURRENT WEEK', date, 'Tue', 'Goblet squat', '20 lb×8', '20 lb×8', '', '', '', '', '', cue]])
  }
})

test('preserves oversized local history and its actuals through explicit correction, conflict recovery and sync', async () => {
  const model = new Model(), writer = await device(model)
  await writer.run()
  const plan = importedPlan({ date: monday, weekday: 1 }, [{
    name: 'Press', instructions: '漢'.repeat(22_000), targets: [{ kind: 'weight', pounds: 20, reps: 8 }],
  }])
  const actual = { kind: 'weight', pounds: 22.5, reps: 10 } as const
  const logged = recordSet(startGuidedWorkout(plan, monday), actual, true)
  await expect(writer.local.complete(logged)).rejects.toThrow(/confirm a local-only save/)
  expect(await writer.local.list()).toEqual([])
  const original = await writer.local.complete(logged, true)
  await writer.run()
  const [blocked] = (await writer.sync.view()).conflicts
  expect(blocked.code).toBe('PAYLOAD_EXCEEDS_SERVER_LIMIT')
  await expect(writer.sync.resolve(blocked.id, blocked.generation, 'local')).rejects.toThrow(/still over/)
  expect(await writer.local.list()).toEqual([original])
  const corrected = await writer.local.correctResults(original, [{ exerciseIndex: 0, instructions: 'Pause.' }])
  expect((await writer.sync.backups()).some(copy => same(copy.sessions, [original]))).toBe(true)
  await expect(writer.local.correctResults(corrected, [{ exerciseIndex: 0, feedback: { painNotes: '漢'.repeat(22_000) } }])).rejects.toThrow(/corrections exceed/)
  const [current] = (await writer.sync.view()).conflicts
  await writer.sync.resolve(current.id, current.generation, 'local')
  await writer.run()
  const reader = await device(model)
  await reader.run()
  expect(await reader.local.list()).toEqual([corrected])
  expect(corrected.exercises[0].sets).toEqual([actual])
  expect((await readTrainingReport(reader.open, 'week', monday, localPersonId)).sheets.rows[0][5]).toBe('22.5 lb×10')
})

test('week imports keep exercise instructions in the offline outbox through V2 recovery and independent readback', async () => {
  const model = new Model(), writer = await device(model)
  await writer.run()
  const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const traffic = model.requests.length
  const workouts = [monday, sunday].map((date, index) => {
    const plan = createPlan({ ...demoPlan, name: `Imported plan ${index + 1}`, demo: false, weekday: index ? 0 : 1, workoutDate: date,
      exercises: [{ ...demoPlan.exercises[0], instructions: `Brace before set ${index + 1}.\nPause at the bottom.` }] })
    return { plan, destination: inspectSheetsOccurrence({ date, weekday: plan.weekday }, [], []) }
  })
  try {
    await writer.local.saveImportedWeek(workouts)
    await writer.run()
    expect(model.requests).toHaveLength(traffic)
  } finally { offline.mockRestore() }
  const local = await new SessionStore(writer.open).plans()
  expect(local).toEqual(expect.arrayContaining(workouts.map(({ plan }) => plan)))
  const queued = (await writer.sync.view()).pending
  expect(queued).toHaveLength(2)

  model.policy = { revision: 2, minReader: 1, minWriter: 2 }
  await writer.run()
  expect(model.requests.slice(traffic).length).toBeGreaterThan(0)
  expect(model.requests.slice(traffic).every(exchange => exchange.protocolVersion === 2 && !exchange.changes.length)).toBe(true)
  expect((await writer.sync.view()).pending).toEqual(queued)

  model.policy = { revision: 3, minReader: 2, minWriter: 2 }
  model.genericWrites = true
  model.dropWrite = 2
  await writer.run()
  expect((await writer.sync.settings()).error).toMatch(/Could not reach/)
  await writer.run()
  expect(await writer.sync.summary()).toMatchObject({ pending: 0, conflicts: 0 })
  const reader = await device(model)
  await reader.run()
  expect(await reader.local.plans()).toEqual(local)
  expect(model.snapshots.filter(snapshot => workouts.some(({ plan }) => plan.id === snapshot.recordId))).toHaveLength(2)
})

test('an offline recurring swap survives a writer freeze and an interrupted V2 upload and appears on an independent device', async () => {
  const model = new Model(), writer = await device(model)
  const tuesday = '2026-11-24'
  const series = { ...demoPlan, exercises: demoPlan.exercises.map(exercise => ({ ...exercise, coachNotes: 'Control the lowering' })),
    extensions: { future: { opaque: 1 } } }
  const dated = { ...demoPlan, id: 'sync-swap-tuesday', name: 'Tuesday technique', weekday: 2, demo: false, workoutDate: tuesday } as const
  await writer.local.ensurePlan(series)
  await writer.local.schedulePlan(dated)
  await writer.sync.tag('plan', series.id, [{ personId: person.id, role: 'subject' }])
  await writer.run()
  expect(model.requests.some(exchange => exchange.protocolVersion === 1 && exchange.changes.length > 0)).toBe(true)
  expect(await writer.sync.summary()).toMatchObject({ pending: 0, conflicts: 0 })

  const preview = reviewPlanMove(series.id, monday, tuesday, await writer.local.plans(), [])
  if (!('review' in preview)) throw new Error('Expected an available swap.')
  const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const offlineTraffic = model.requests.length
  try {
    await writer.local.movePlan(preview.review)
    await writer.run()
    expect(model.requests).toHaveLength(offlineTraffic)
  } finally { offline.mockRestore() }
  const local = await new SessionStore(writer.open).plans()
  const queued = (await writer.sync.view()).pending
  const moved = local.find(plan => plan.workoutDate === tuesday)!
  expect(moved).toEqual({ ...series, id: expect.any(String), workoutDate: tuesday })
  expect(queued).toHaveLength(3)
  expect(queued.find(row => row.recordId === moved.id)?.people).toEqual([{ personId: person.id, role: 'subject' }])
  expect(local).toContainEqual({ ...series, excludedDates: [monday] })
  expect(local).toContainEqual({ ...dated, workoutDate: monday })

  model.policy = { revision: 2, minReader: 1, minWriter: 2 }
  await writer.run()
  expect(model.requests.slice(offlineTraffic).length).toBeGreaterThan(0)
  expect(model.requests.slice(offlineTraffic).every(exchange => exchange.protocolVersion === 2 && exchange.changes.length === 0)).toBe(true)
  expect((await writer.sync.view()).pending).toEqual(queued)

  model.policy = { revision: 3, minReader: 2, minWriter: 2 }
  model.genericWrites = true
  model.dropWrite = 2
  await writer.run()
  expect((await writer.sync.view()).pending.every(row => row.dispatched === 2)).toBe(true)
  expect((await writer.sync.settings()).error).toMatch(/Could not reach/)
  await writer.run()
  expect(await writer.sync.summary()).toMatchObject({ pending: 0, conflicts: 0 })
  for (const row of queued) {
    expect(model.outcomes.get(row.id)?.result.status).toBe('accepted')
    expect(model.snapshots.filter(snapshot => snapshot.recordId === row.recordId && same(snapshot.value, row.value))).toHaveLength(1)
  }

  const reader = await device(model)
  await reader.run()
  expect((await reader.sync.settings()).deviceId).not.toBe((await writer.sync.settings()).deviceId)
  expect(await reader.local.plans()).toEqual(local)
  expect(await reader.local.list()).toEqual([])
  const week = buildWeek(monday, await reader.local.plans(), [])
  expect(week[0].workouts.map(({ plan }) => plan)).toEqual([{ ...dated, workoutDate: monday }])
  expect(week[1].workouts.map(({ plan }) => plan)).toEqual([moved])
  expect(buildWeek('2026-11-30', local, [])[0].workouts.map(({ plan }) => plan.id)).toEqual([series.id])
})

test.each([{ action: 'move', swap: false }, { action: 'swap', swap: true }])(
  'a $action rejects an oversized recurring exclusion even when the dated copy fits', async ({ swap }) => {
    const model = new Model(), writer = await device(model)
    const tuesday = '2026-11-24'
    const earlierExclusions = ['2026-11-09', '2026-11-16']
    const exercise = { ...demoPlan.exercises[0], instructions: 'Lower slowly. '.repeat(2_000) }
    const series: Plan = { ...demoPlan, id: crypto.randomUUID(), name: 'Monday strength', demo: false,
      excludedDates: earlierExclusions, exercises: [exercise],
    }
    const bytes = (plan: Plan) => new TextEncoder().encode(JSON.stringify(plan)).length
    exercise.instructions += 'a'.repeat(syncRecordByteLimit - bytes(series))
    const excludedDates = [...earlierExclusions, monday]
    const occurrence = { ...series, workoutDate: tuesday }
    delete occurrence.excludedDates
    expect(bytes(series)).toBe(syncRecordByteLimit)
    const overflow = bytes({ ...series, excludedDates }) - syncRecordByteLimit
    expect(overflow).toBe(13)
    expect(bytes(occurrence)).toBeLessThanOrEqual(syncRecordByteLimit)

    await writer.local.ensurePlan(series)
    const dated = createPlan({ ...demoPlan, name: 'Tuesday technique', weekday: 2, demo: false, workoutDate: tuesday })
    if (swap) await writer.local.schedulePlan(dated)
    await writer.run()
    expect(model.snapshots).toContainEqual(expect.objectContaining({ recordId: series.id, value: series }))
    const before = await writer.sync.view()
    expect(before).toMatchObject({ pending: [], conflicts: [] })
    async function review() {
      const preview = reviewPlanMove(swap ? dated.id : series.id, swap ? tuesday : monday, swap ? monday : tuesday,
        await writer.local.plans(), [])
      if (!('review' in preview)) throw new Error('Expected an available move or swap.')
      return preview.review
    }

    await expect(writer.local.movePlan(await review())).rejects.toThrow(/Monday strength.*65,536-byte sync limit/u)
    expect(await writer.sync.view()).toEqual(before)
    const traffic = model.requests.length
    await writer.run()
    expect(model.requests.slice(traffic).filter(exchange => exchange.changes.length)).toEqual([])
    const reader = await device(model)
    await reader.run()
    expect(await reader.local.plans()).toEqual(before.plans)

    const shortened = await writer.local.savePlan(series, [{ ...exercise, instructions: 'Pause.' }])
    const result = await writer.local.movePlan(await review())
    const updatedSeries = { ...shortened, excludedDates }
    expect(bytes(updatedSeries)).toBeLessThan(syncRecordByteLimit)
    expect(result.plans).toContainEqual(updatedSeries)
    await writer.run()
    await reader.run()
    expect(await writer.sync.summary()).toMatchObject({ pending: 0, conflicts: 0 })
    expect(await reader.local.plans()).toEqual(await writer.local.plans())
    expect(await reader.local.plans()).toContainEqual(updatedSeries)
  },
)

function oversizedInstructions(plan: Plan): Plan {
  const exercise = { ...plan.exercises[0], instructions: '\u6f22'.repeat(22_000) }
  return { ...plan, exercises: [exercise, ...plan.exercises.slice(1)] }
}

async function saveLegacyPlanEdit(open: () => Promise<IDBDatabase>, plan: Plan) {
  // Model a save from the version that accepted oversized edits into the outbox.
  await transaction(open, allStores, 'readwrite', async tx => {
    await request(tx.objectStore('plans').put(plan))
    await enqueue(tx, 'plan', plan)
  })
}

test.each([{ legacy: false, scenario: 'a newly rejected' }, { legacy: true, scenario: 'a legacy queued' }])(
  'an offline move after $scenario oversized recurring edit keeps both dates consistent on an independent device', async ({ legacy }) => {
    const model = new Model(), writer = await device(model), reader = await device(model)
    const tuesday = '2026-11-24'
    const series: Plan = { ...demoPlan, id: crypto.randomUUID(), name: 'Monday technique', demo: false }
    await writer.local.ensurePlan(series)
    await writer.run()
    await reader.run()
    expect(await reader.local.plans()).toEqual([series])
    const oversized = oversizedInstructions(series)
    const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const traffic = model.requests.length
    const restarted = new SessionStore(writer.open)
    const review = async () => {
      const preview = reviewPlanMove(series.id, monday, tuesday, await restarted.plans(), [])
      if (!('review' in preview)) throw new Error('Expected an available move.')
      return preview.review
    }
    let shortened!: Plan
    try {
      if (legacy) await saveLegacyPlanEdit(writer.open, oversized)
      else {
        const before = await writer.sync.view()
        await expect(writer.local.savePlan(series, oversized.exercises)).rejects.toThrow(/65,536-byte sync limit.*Shorten/u)
        expect(await writer.sync.view()).toEqual(before)
      }
      shortened = await restarted.savePlan(legacy ? oversized : series, [
        { ...series.exercises[0], instructions: 'Brace before each rep.' }, ...series.exercises.slice(1),
      ])
      expect(await restarted.plans()).toEqual([shortened])
      if (legacy) {
        const before = await writer.sync.view()
        expect(before.conflicts).toEqual([])
        expect(before.pending).toHaveLength(2)
        await expect(restarted.movePlan(await review())).rejects.toThrow(/pending edit.*Monday technique.*Keep local version/u)
        expect(await writer.sync.view()).toEqual(before)
        const week = buildWeek(monday, await restarted.plans(), [])
        expect(week[0].workouts.map(({ plan }) => plan)).toEqual([shortened])
        expect(week[1].workouts).toEqual([])
      } else await restarted.movePlan(await review())
      await writer.run()
      expect(model.requests).toHaveLength(traffic)
    } finally { offline.mockRestore() }

    if (legacy) {
      await writer.run()
      await reader.run()
      const week = buildWeek(monday, await reader.local.plans(), [])
      expect(week[0].workouts.map(({ plan }) => plan)).toEqual([series])
      expect(week[1].workouts).toEqual([])
      const [conflict] = (await writer.sync.view()).conflicts
      expect(conflict).toMatchObject({ code: 'PAYLOAD_EXCEEDS_SERVER_LIMIT', local: shortened })
      await writer.sync.resolve(conflict.id, conflict.generation, 'local')
      await writer.run()
      const preserved = (await writer.sync.backups()).find(backup => backup.reason === `Conflict resolution: keep local for ${conflict.id}`)
      expect(preserved?.outbox.map(row => row.value)).toEqual(expect.arrayContaining([oversized, shortened]))
      await restarted.movePlan(await review())
    }
    await writer.run()
    await reader.run()
    expect(await writer.sync.summary()).toMatchObject({ pending: 0, conflicts: 0 })
    const remote = await reader.local.plans()
    expect(remote).toEqual(await restarted.plans())
    const week = buildWeek(monday, remote, [])
    expect(week[0].workouts).toEqual([])
    expect(week[1].workouts.map(({ plan }) => plan)).toEqual([{ ...shortened, id: expect.any(String), workoutDate: tuesday }])
    expect(buildWeek('2026-11-30', remote, [])[0].workouts.map(({ plan }) => plan.id)).toEqual([series.id])
  },
)

test('a week replacement stops before saving any day when a dated plan has an oversized queued successor', async () => {
  const model = new Model(), writer = await device(model), reader = await device(model)
  const dated = createPlan({ ...demoPlan, name: 'Sunday technique', weekday: 0, demo: false, workoutDate: sunday })
  await writer.local.schedulePlan(dated)
  await writer.run()
  const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const newMonday = createPlan({ ...demoPlan, name: 'Monday technique', workoutDate: monday, demo: false })
  let workouts!: Parameters<SessionStore['saveImportedWeek']>[0]
  try {
    const valid = await writer.local.savePlan(dated, dated.exercises.slice(0, 1))
    const oversized = oversizedInstructions(valid)
    await saveLegacyPlanEdit(writer.open, oversized)
    const shortened = await writer.local.savePlan(oversized, [{ ...valid.exercises[0], instructions: 'Pause each rep.' }])
    const replacement = { ...shortened, exercises: [{ ...shortened.exercises[0], instructions: 'Use a smooth tempo.' }] }
    workouts = [newMonday, replacement].map(plan => ({
      plan, destination: inspectSheetsOccurrence({ date: plan.workoutDate!, weekday: plan.weekday }, [shortened], []),
    }))
    const before = await writer.sync.view()
    expect(before.conflicts).toEqual([])
    expect(before.pending.find(row => same(row.value, oversized))).toMatchObject({ after: expect.any(String) })
    await expect(writer.local.saveImportedWeek(workouts)).rejects.toThrow(/pending edit.*2026-11-29.*Keep local version/u)
    expect(await writer.sync.view()).toEqual(before)
  } finally { offline.mockRestore() }

  await writer.run()
  await reader.run()
  const [conflict] = (await writer.sync.view()).conflicts
  expect(conflict?.code).toBe('PAYLOAD_EXCEEDS_SERVER_LIMIT')
  expect(await reader.local.plans()).toEqual([{ ...dated, exercises: dated.exercises.slice(0, 1) }])
  await writer.sync.resolve(conflict.id, conflict.generation, 'local')
  await writer.local.saveImportedWeek(workouts)
  await writer.run()
  await reader.run()
  expect(await writer.sync.summary()).toMatchObject({ pending: 0, conflicts: 0 })
  expect(await reader.local.plans()).toEqual(expect.arrayContaining(workouts.map(({ plan }) => plan)))
  expect(await reader.local.plans()).toHaveLength(2)
})

test('journal consent is scoped, V2 replays the identical write, concurrent edits merge and tombstones stay deleted', async () => {
  const model = new Model(), a = await device(model), b = await device(model)
  await a.run()
  await a.journal.save(localPersonId, monday, { notes: 'Private note' })
  await a.journal.save(person.id, monday, { notes: 'Prior entry', energy: 3 })
  model.policy = { revision: 2, minReader: 2, minWriter: 2, collections: [journalCollection] }
  model.genericWrites = true
  await a.run()
  await a.journal.addNote(person.id, monday, 'Still local')
  await a.run()
  expect(model.snapshots).toHaveLength(0)
  const prior = (await a.journal.day(person.id, monday)).entry!
  await expect(a.journal.adopt(prior, { ...person, displayName: 'Different identity' }, space.id)).rejects.toThrow('selected Person')
  await a.journal.adopt(prior, person, space.id)
  model.dropWrite = 2
  await a.run()
  const interrupted = (await a.sync.view()).pending[0]
  expect(interrupted.dispatched).toBe(2)
  await a.run()
  const retransmissions = model.requests.flatMap<WireOperation>(r => r.changes).filter(op => op.operationId === interrupted.id)
  expect(retransmissions).toHaveLength(2)
  expect(retransmissions[0]).toEqual(retransmissions[1])
  expect(model.snapshots).toHaveLength(1)
  await b.run()
  expect((await b.journal.day(localPersonId, monday)).entry).toBeUndefined()
  expect((await b.journal.day(person.id, monday)).entry?.notes).toBe('Prior entry\nStill local')

  const aScope = (await a.journal.day(person.id, monday)).scope
  const { entry: baseline, scope: bScope } = await b.journal.day(person.id, monday)
  await a.journal.addNote(person.id, monday, 'From first device', aScope)
  await b.journal.save(person.id, monday, { notes: `${baseline!.notes}\nFrom second device`, mobility: 4 }, baseline, bScope)
  await a.run(); await b.run(); await a.run()
  const merged = (await new JournalStore(a.open).day(person.id, monday)).entry!
  expect(merged).toMatchObject({ notes: 'Prior entry\nStill local\nFrom first device\nFrom second device', mobility: 4 })
  expect(merged).not.toHaveProperty('energy')
  expect(await readTrainingReport(a.open, 'week', monday, person.id)).toEqual(await readTrainingReport(b.open, 'week', monday, person.id))

  await a.journal.save(person.id, monday, { notes: merged.notes, energy: 1 }, merged, aScope)
  await b.journal.save(person.id, monday, { notes: merged.notes, energy: 5 }, merged, bScope)
  await a.run(); await b.run()
  const conflict = (await b.sync.view()).conflicts[0]
  expect(conflict).toMatchObject({ local: { energy: 5 }, current: { value: { energy: 1 } } })
  await b.sync.resolve(conflict.id, conflict.generation, 'server')
  expect((await b.sync.backups()).some(backup => backup.journals?.some(entry => entry.energy === 5))).toBe(true)

  const fromA = (await a.journal.day(person.id, monday)).entry!
  await a.journal.remove(fromA, aScope)
  await b.journal.addNote(person.id, monday, 'Offline edit before deletion', bScope)
  await a.run(); await b.run()
  const deletion = (await b.sync.view()).conflicts[0]
  expect(deletion.current).toMatchObject({ deleted: true })
  await expect(b.sync.resolve(deletion.id, deletion.generation, 'local')).rejects.toThrow('server deletion')
  await b.sync.resolve(deletion.id, deletion.generation, 'server')
  expect(await new JournalStore(b.open).day(person.id, monday)).toMatchObject({ entry: undefined, deleted: true })
  await expect(b.journal.save(person.id, monday, { notes: 'Prevent resurrection' })).rejects.toThrow('was deleted')
  expect(model.snapshots.findLast(row => row.recordId === journalRecordId(person.id, monday))?.deleted).toBe(true)
})

test.each(['later edit', 'queued successor', 'remote deletion'] as const)('a replayed V2 receipt reconciles the newer snapshot with a %s', async scenario => {
  const model = new Model(), a = await device(model), b = await device(model)
  model.policy = { revision: 2, minReader: 2, minWriter: 2, collections: [journalCollection] }
  model.genericWrites = true
  await a.run()
  const aScope = (await a.journal.day(person.id, monday)).scope
  await a.journal.save(person.id, monday, { notes: 'Baseline', energy: 3 }, undefined, aScope)
  await a.run(); await b.run()

  await a.journal.addNote(person.id, monday, 'A committed', aScope)
  model.dropWrite = 2
  await a.run()
  const [interrupted] = (await a.sync.view()).pending
  expect(interrupted).toMatchObject({ dispatched: 2, operation: { baseServerVersion: '1' } })
  const originalReceipt = model.outcomes.get(interrupted.id)?.result
  expect(originalReceipt).toMatchObject({ status: 'accepted', serverVersion: '2' })

  await b.run()
  const { entry: onB, scope: bScope } = await b.journal.day(person.id, monday)
  expect(onB?.notes).toBe('Baseline\nA committed')
  if (scenario === 'remote deletion') await b.journal.remove(onB!, bScope)
  else await b.journal.save(person.id, monday, { notes: `${onB!.notes}\nB followed`, energy: 5 }, onB, bScope)
  await b.run()
  expect(model.snapshots.at(-1)?.serverVersion).toBe('3')

  if (scenario === 'queued successor') await a.journal.addNote(person.id, monday, 'A follow-up', aScope)
  const replayAt = model.requests.length
  await a.run(); await b.run()
  const view = await a.sync.view()
  expect(view).toMatchObject({ pending: [], conflicts: [], settings: { catchUpPending: false } })
  expect(view.metadata[0].receipts).toContainEqual({ operation: interrupted.operation, result: originalReceipt })
  const replay = model.requests.slice(replayAt).flatMap<WireOperation>(exchange => exchange.changes)
  expect(replay[0]).toEqual(model.outcomes.get(interrupted.id)?.op)
  const reloaded = new JournalStore(a.open)
  const onA = await reloaded.day(person.id, monday)
  const reportA = await readTrainingReport(a.open, 'week', monday, person.id)
  expect(reportA).toEqual(await readTrainingReport(b.open, 'week', monday, person.id))
  if (scenario === 'remote deletion') {
    expect(onA).toMatchObject({ entry: undefined, deleted: true })
    expect(reportA.markdown).not.toContain('A committed')
    return
  }
  expect(onA.entry).toMatchObject({
    notes: scenario === 'queued successor' ? 'Baseline\nA committed\nB followed\nA follow-up' : 'Baseline\nA committed\nB followed',
    energy: 5,
  })
  expect(reportA.markdown).toContain('B followed')
  if (scenario === 'queued successor') {
    expect(replay.slice(1)).toEqual([
      expect.objectContaining({ baseServerVersion: '2', value: expect.objectContaining({ notes: 'Baseline\nA committed\nA follow-up' }) }),
      expect.objectContaining({ baseServerVersion: '3', value: expect.objectContaining({ energy: 5 }) }),
    ])
  } else {
    const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    a.api.cancel()
    try {
      const offlineDay = await reloaded.day(person.id, monday)
      expect(offlineDay.scope).toEqual(aScope)
      await reloaded.addNote(person.id, monday, 'A next edit', offlineDay.scope)
      const traffic = model.requests.length
      await a.run()
      expect(model.requests).toHaveLength(traffic)
    } finally { offline.mockRestore() }
    expect((await a.sync.view()).pending[0].operation).toMatchObject({ baseServerVersion: '3', value: { notes: 'Baseline\nA committed\nB followed\nA next edit', energy: 5 } })
    await a.run(); await b.run()
    expect((await b.journal.day(person.id, monday)).entry).toMatchObject({ notes: 'Baseline\nA committed\nB followed\nA next edit', energy: 5 })
    expect(await readTrainingReport(a.open, 'week', monday, person.id)).toEqual(await readTrainingReport(b.open, 'week', monday, person.id))
  }
})

test('explicit sign-out survives reopening and keeps a new named journal entry private until adoption', async () => {
  const model = new Model(), a = await device(model), b = await device(model)
  model.policy = { revision: 2, minReader: 2, minWriter: 2, collections: [journalCollection] }
  model.genericWrites = true
  await a.run()
  const formerlyLinked = (await a.journal.day(person.id, monday)).scope
  expect(formerlyLinked).toMatchObject({ personId: person.id, spaceId: space.id })
  await a.journal.save(person.id, sunday, { notes: 'Linked before sign-out', energy: 4 }, undefined, formerlyLinked)
  await a.run()
  await a.journal.addNote(person.id, sunday, 'Queued before sign-out', formerlyLinked)
  await a.engine().signOut()

  const restarted = new JournalStore(a.open)
  expect(await a.sync.settings()).toMatchObject({ signedOut: true, spaceId: space.id, principalId })
  expect(await restarted.day(person.id, monday)).toMatchObject({ linked: false, scope: undefined, targets: [] })
  expect(await restarted.day(person.id, sunday)).toMatchObject({ linked: true, scope: undefined })
  await expect(restarted.save(person.id, monday, { notes: 'Opened before sign-out' }, undefined, formerlyLinked)).rejects.toThrow('sharing changed')
  await restarted.save(person.id, monday, { notes: 'Private while signed out', energy: 2 })
  const privateEntry = (await restarted.day(person.id, monday)).entry!
  await expect(restarted.adopt(privateEntry, person, space.id)).rejects.toThrow('selected Person')
  const traffic = model.requests.length
  await a.run()
  expect(model.requests).toHaveLength(traffic)
  expect(await a.sync.summary()).toMatchObject({ pending: 1 })

  await a.engine().signIn(syntheticPassword)
  await a.run(); await b.run()
  expect(await restarted.day(person.id, monday)).toMatchObject({ entry: privateEntry, linked: false, targets: [person] })
  expect((await b.journal.day(person.id, monday)).entry).toBeUndefined()
  expect((await b.journal.day(person.id, sunday)).entry).toMatchObject({ notes: 'Linked before sign-out\nQueued before sign-out' })
  expect(model.snapshots.some(snapshot => snapshot.recordId === journalRecordId(person.id, monday))).toBe(false)
  await restarted.adopt(privateEntry, person, space.id)
  await a.run(); await b.run()
  expect((await b.journal.day(person.id, monday)).entry).toMatchObject({ notes: 'Private while signed out', energy: 2 })
})

test('expired authentication survives restore failures and a named journal entry stays private until adoption', async () => {
  const model = new Model()
  model.policy = { revision: 2, minReader: 2, minWriter: 2, collections: [journalCollection] }
  model.genericWrites = true
  const transport = model.client()
  let restoreFault: 401 | 503 | 'offline' | 'wrong owner' | undefined
  const a = await device(model, async (input, init) => {
    if (input === '/api/v1/auth/session') {
      if (restoreFault === 'offline') throw new TypeError('Synthetic network interruption')
      if (restoreFault === 'wrong owner') return Response.json({
        principalId: '12345678-1234-4123-8123-123456789009', csrfToken: 'other-owner', expiresAt: Date.now() + 360000,
      })
      if (restoreFault) return Response.json({ error: { code: restoreFault === 401 ? 'UNAUTHENTICATED' : 'HTTP_503' } }, { status: restoreFault })
    }
    return transport(input, init)
  })
  const b = await device(model)
  await a.run()
  const formerlyLinked = (await a.journal.day(person.id, monday)).scope
  expect(formerlyLinked).toMatchObject({ principalId, spaceId: space.id, personId: person.id })

  restoreFault = 503
  await a.run()
  expect((await a.journal.day(person.id, monday)).scope).toEqual(formerlyLinked)
  restoreFault = 401
  await a.run()
  expect(await a.sync.settings()).toMatchObject({ signInRequired: true, error: expect.stringContaining('Authentication expired') })
  restoreFault = 503
  await a.run()
  expect(await a.sync.settings()).toMatchObject({ signInRequired: true, error: expect.stringContaining('HTTP_503') })

  const restarted = new JournalStore(a.open)
  const day = await restarted.day(person.id, monday)
  expect(day).toMatchObject({ linked: false, scope: undefined, targets: [] })
  await expect(restarted.save(person.id, monday, { notes: 'Opened before expiration' }, undefined, formerlyLinked)).rejects.toThrow('sharing changed')
  await restarted.save(person.id, monday, { notes: 'Private after session expiration', energy: 2 }, day.entry, day.scope)
  const privateEntry = (await restarted.day(person.id, monday)).entry!
  expect((await a.sync.summary()).pending).toBe(0)

  restoreFault = 'offline'
  await a.run()
  expect(await a.sync.settings()).toMatchObject({ signInRequired: true, error: expect.stringContaining('Could not reach') })
  restoreFault = 'wrong owner'
  await a.run()
  expect(await a.sync.settings()).toMatchObject({ signInRequired: true, principalId, error: expect.stringContaining('owns this device') })
  expect((await restarted.day(person.id, monday)).targets).toEqual([])

  restoreFault = undefined
  await a.engine().signIn(syntheticPassword)
  await a.run(); await b.run()
  expect(await restarted.day(person.id, monday)).toMatchObject({ entry: privateEntry, linked: false, targets: [person] })
  expect((await b.journal.day(person.id, monday)).entry).toBeUndefined()
  expect(model.snapshots).toHaveLength(0)

  await restarted.adopt(privateEntry, person, space.id)
  await a.run(); await b.run()
  expect(await new JournalStore(b.open).day(person.id, monday)).toMatchObject({
    linked: true, entry: { notes: privateEntry.notes, energy: privateEntry.energy },
  })
  expect(model.snapshots).toHaveLength(1)
})

test.each([
  { action: 'refreshDirectory', endpoint: '/api/v1/people?limit=100' },
  { action: 'refreshDirectory', endpoint: '/api/v1/spaces?limit=100' },
  { action: 'createPerson', endpoint: '/api/v1/people' },
] as const)('$action persists a first 401 from $endpoint and keeps a new entry private until adoption', async ({ action, endpoint }) => {
  const model = new Model()
  model.policy = { revision: 2, minReader: 2, minWriter: 2, collections: [journalCollection] }
  model.genericWrites = true
  const transport = model.client()
  const requests: string[] = []
  let fault: 'offline' | 'expired' | undefined
  const a = await device(model, async (input, init) => {
    const path = String(input)
    requests.push(path)
    if (path === '/api/v1/people?limit=100' && fault === 'offline') throw new TypeError('Synthetic network interruption')
    if (path === endpoint && fault === 'expired') return Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 })
    return transport(input, init)
  })
  const b = await device(model)
  await a.run(); await b.run()
  const engine = a.engine()
  const scope = (await a.journal.day(person.id, sunday)).scope
  expect(scope).toMatchObject({ principalId, spaceId: space.id, personId: person.id })
  await a.journal.save(person.id, sunday, { notes: 'Shared before losing connectivity' }, undefined, scope)
  await a.run()

  fault = 'offline'
  await expect(engine.refreshDirectory()).rejects.toThrow('Synthetic network interruption')
  expect(a.api.authState).toBe('signed-in')
  const linked = await a.journal.day(person.id, sunday)
  expect(linked.scope).toEqual(scope)
  await a.journal.addNote(person.id, sunday, 'Queued offline', linked.scope)
  expect((await a.sync.summary()).pending).toBe(1)

  fault = 'expired'
  requests.length = 0
  await expect(engine[action]('Synthetic pending Person')).rejects.toMatchObject({ status: 401 })
  expect(requests.at(-1)).toBe(endpoint)
  expect(requests).not.toContain('/api/v1/auth/session')
  expect(await a.sync.settings()).toMatchObject({ principalId, signInRequired: true })
  if (action === 'createPerson') expect((await a.sync.settings()).personCreation).toMatchObject({ name: 'Synthetic pending Person' })
  const restarted = new JournalStore(a.open)
  const empty = await restarted.day(person.id, monday)
  expect(empty).toMatchObject({ entry: undefined, linked: false, scope: undefined })
  await restarted.save(person.id, monday, { notes: 'Private after directory expiry', energy: 2 }, empty.entry, empty.scope)
  const entry = (await restarted.day(person.id, monday)).entry!
  expect((await a.sync.view()).pending).toEqual([expect.objectContaining({ recordId: journalRecordId(person.id, sunday) })])

  fault = undefined
  await engine.signIn(syntheticPassword)
  await a.run(); await b.run()
  expect((await b.journal.day(person.id, sunday)).entry?.notes).toBe('Shared before losing connectivity\nQueued offline')
  expect((await b.journal.day(person.id, monday)).entry).toBeUndefined()
  expect(model.snapshots.some(snapshot => snapshot.recordId === journalRecordId(person.id, monday))).toBe(false)
  expect(await restarted.day(person.id, monday)).toMatchObject({ entry, linked: false, targets: [person] })

  await restarted.adopt(entry, person, space.id)
  await a.run(); await b.run()
  expect(await new JournalStore(b.open).day(person.id, monday)).toMatchObject({
    linked: true, entry: { notes: entry.notes, energy: 2 },
  })
  expect(model.snapshots.filter(snapshot => snapshot.recordId === journalRecordId(person.id, monday))).toHaveLength(1)
})

test('a late directory 401 cannot replace a newer bound-owner sign-in', async () => {
  const model = new Model()
  const transport = model.client()
  let notifySent!: () => void
  let reply!: (value: Response) => void
  const sent = new Promise<void>(resolve => { notifySent = resolve })
  const response = new Promise<Response>(resolve => { reply = resolve })
  const a = await device(model, (input, init) => {
    if (input !== '/api/v1/people?limit=100') return transport(input, init)
    notifySent()
    return response
  })
  await a.run()
  const refresh = a.engine().refreshDirectory()
  await sent
  const version = (await a.sync.settings()).controlVersion!
  const otherTab = new SyncEngine(new SyncStore(a.open), new SyncApi(model.client()))
  try {
    await otherTab.signIn(syntheticPassword)
  } finally {
    reply(Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 }))
    await expect(refresh).rejects.toMatchObject({ status: 401 })
  }
  expect(a.api.authState).toBe('signed-out')
  expect(await a.sync.settings()).toMatchObject({ principalId, controlVersion: version + 1, signInRequired: false })
})

test('a paused binding requires its owner after an expired session and recovers on a valid restore', async () => {
  const model = new Model()
  const transport = model.client()
  let expired = false
  const a = await device(model, (input, init) => expired && input === '/api/v1/auth/session'
    ? Promise.resolve(Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 }))
    : transport(input, init))
  await a.run()
  await a.engine().pause()
  const traffic = model.requests.length
  expired = true
  await a.run()
  expect(await a.sync.settings()).toMatchObject({ paused: true, signInRequired: true })
  expired = false
  await a.run()
  expect(await a.sync.settings()).toMatchObject({ paused: true, signInRequired: false })
  expect(model.requests).toHaveLength(traffic)
})

test('an authoritative compatibility error, stale discovery and missing capabilities retain the queue', async () => {
  const model = new Model(), a = await device(model)
  await a.run()
  await a.local.ensurePlan(demoPlan)
  const pending = (await a.sync.view()).pending[0]
  model.beforeExchange = exchange => {
    if (exchange.protocolVersion === 1 && exchange.changes.length) {
      // A simulated gateway serves stale discovery after the server tightens policy.
      model.beforeExchange = undefined
      model.policy.minWriter = 2
      queueMicrotask(() => { model.policy.minWriter = 1 })
    }
  }
  await a.run()
  expect(await a.sync.settings()).toMatchObject({ requiredWriter: 2, error: expect.stringContaining('stale') })
  const count = model.requests.length
  await a.run()
  expect(model.requests).toHaveLength(count)
  model.discovery = false
  await a.run()
  expect(model.requests).toHaveLength(count)
  expect((await a.sync.view()).pending[0].id).toBe(pending.id)
  model.discovery = true
  model.policy = { revision: 2, minReader: 3, minWriter: 3 }
  await a.run()
  expect(await a.sync.settings()).toMatchObject({ error: expect.stringContaining('cannot read'), observedPolicy: { minReader: 3, minWriter: 3 } })
  expect(model.requests).toHaveLength(count)
})

test('V2 retains future records and a staged cursor reset leaves prior data available for review', async () => {
  const model = new Model(), a = await device(model)
  model.policy = { revision: 2, minReader: 2, minWriter: 2 }
  model.flatPolicy = true
  model.genericWrites = true
  const foreign = { recordId: 'future-1', kind: 'future', value: { opaque: { next: [null] } }, deleted: false, schemaVersion: 5, serverVersion: '1', updatedBy: principalId, deviceId: crypto.randomUUID(), people: [], createdAt: '', updatedAt: '' }
  model.snapshots.push(foreign)
  await a.local.ensurePlan(demoPlan)
  await a.run()
  expect((await a.sync.view()).metadata).toContainEqual(expect.objectContaining({ opaque: foreign }))
  expect(await a.sync.summary()).toMatchObject({ pending: 0, conflicts: 0 })
  expect((await a.journal.day(person.id, monday)).linked).toBe(false)
  await a.journal.save(person.id, monday, { energy: 4 })
  expect(await a.sync.summary()).toMatchObject({ pending: 0 })
  model.resetCursor = true
  await a.run()
  expect(await a.sync.settings()).toMatchObject({ phase: 'recovery', stageComplete: true })
  expect(await a.local.plans()).toEqual([demoPlan])
  expect((await a.sync.backups()).some(copy => copy.metadata.some(row => same(row.opaque, foreign)))).toBe(true)
  await a.sync.reconcile()
  await a.run()
  expect(await a.local.plans()).toEqual([demoPlan])
  expect((await a.sync.view()).metadata).toContainEqual(expect.objectContaining({ opaque: foreign }))
})

test('a pre-enrollment private entry survives a same-day remote entry until the person confirms adoption', async () => {
  const model = new Model(), a = await device(model), b = await device(model)
  await a.run()
  await a.journal.save(person.id, monday, { notes: 'Keep my prior local entry' })
  await a.journal.save(localPersonId, sunday, { notes: 'Copy only after confirmation' })
  model.policy = { revision: 2, minReader: 2, minWriter: 2, collections: [journalCollection] }
  model.genericWrites = true
  await b.run()
  const { scope } = await b.journal.day(person.id, monday)
  await b.journal.save(person.id, monday, { notes: 'Already shared' }, undefined, scope)
  await b.run(); await a.run()
  const initial = (await a.sync.view()).conflicts[0]
  expect(initial).toMatchObject({ code: 'JOURNAL_PRIVATE_COLLISION', local: { notes: 'Keep my prior local entry' }, current: { value: { notes: 'Already shared' } } })
  await expect(a.sync.resolve(initial.id, initial.generation, 'local')).rejects.toThrow('stays private')
  expect((await a.sync.view()).pending).toHaveLength(0)
  await a.journal.adopt((await a.journal.day(person.id, monday)).entry!, person, space.id)
  await expect(a.sync.resolve(initial.id, initial.generation, 'local')).rejects.toThrow('comparison changed')
  const adopted = (await a.sync.view()).conflicts[0]
  await a.sync.resolve(adopted.id, adopted.generation, 'local')
  await a.journal.adopt((await a.journal.day(localPersonId, sunday)).entry!, person, space.id)
  await a.run(); await b.run()
  expect((await b.journal.day(person.id, monday)).entry?.notes).toBe('Keep my prior local entry')
  expect((await b.journal.day(person.id, sunday)).entry?.notes).toBe('Copy only after confirmation')
  expect((await b.journal.day(localPersonId, sunday)).entry).toBeUndefined()
  expect((await a.journal.day(localPersonId, sunday)).entry?.notes).toBe('Copy only after confirmation')
  expect((await a.sync.backups()).some(copy => copy.conflicts.some(row => row.current?.value && 'notes' in row.current.value && row.current.value.notes === 'Already shared'))).toBe(true)
})
