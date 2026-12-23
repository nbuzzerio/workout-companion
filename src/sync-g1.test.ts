import 'fake-indexeddb/auto'
import { expect, test, vi } from 'vitest'
import { openDatabase, request } from './database'
import { journalCollection, journalRecordId, localPersonId } from './journal'
import { JournalStore } from './journal-store'
import { SessionStore } from './storage'
import { same, type ExchangeRequest, type Operation, type Person, type Space } from './sync'
import { SyncApi } from './sync-api'
import { SyncEngine } from './sync-engine'
import { v2Mutation, type Outcome, type RemoteSnapshot, type V2Request } from './sync-g1'
import { SyncStore } from './sync-store'
import { readTrainingReport } from './training-report-store'
import { createSession, demoPlan } from './workouts'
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
