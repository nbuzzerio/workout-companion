import { allStores, markLocalChange, markSyncControl, openDatabase, request, transaction } from './database'
import { associationsSchema, keyOf, same, type Association, type Kind, type Mutation, type Operation, type Person, type Snapshot, type Space, type Value, type WorkoutKind, type WorkoutValue } from './sync'
import type { Session } from './workouts'
import { journalRecordKey, journalValueSchema, type JournalEntry, type JournalValue } from './journal'
import { compatibilityError, journalEnrolled, supportedSnapshot, type DownloadPage, type ObservedPolicy, type Outcome, type RemoteSnapshot } from './sync-g1'

export interface Settings {
  id: 'settings'; deviceId: string; enabled: boolean; phase: 'local' | 'initial' | 'recovery' | 'ready'
  spaceId?: string; principalId?: string; cursor: string | null; commonCursor: string | null
  stageCursor?: string | null; stageComplete?: boolean; failures: number; nextRetry: number
  lastSuccess?: string; lastConfirmed?: string; catchUpPending?: boolean; signInRequired?: boolean
  signedOut?: boolean
  error?: string; exportId?: string; consentAt?: string
  controlVersion?: number; paused?: boolean
  spaceCreation?: { id: string; name: string }; personCreation?: { id: string; name: string }
  observedPolicy?: ObservedPolicy; v2Cursor?: string | null; stageProtocol?: 2; compatibilityNotice?: string
  requiredReader?: number; requiredWriter?: number
}
type Receipt = { operation: Mutation; result: Outcome | { status: 'observed'; snapshot: Snapshot } | { status: 'unchanged-base'; serverVersion: string | null } }
export interface Meta { id: string; version: string | null; people: Association[]; deleted?: boolean; server?: Snapshot; opaque?: RemoteSnapshot; journalLinked?: boolean; receipts?: Receipt[] }
export interface Pending { id: string; key: string; kind: Kind; recordId: string; value: Value | null; people: Association[]; after?: string; operation?: Mutation; journalBase?: JournalValue; dispatched?: 1 | 2 | null; observedLegacy?: Snapshot }
export interface Conflict { id: string; kind: Kind; recordId: string; code: string; current: Snapshot | null; local: Value | null; people: Association[]; generation: string }
export interface Backup { id: string; createdAt: string; reason: string; plans: WorkoutValue[]; sessions: WorkoutValue[]; journals?: JournalEntry[]; outbox: Pending[]; metadata: Meta[]; conflicts: Conflict[]; settings: Settings; draft?: string | null; formatVersion?: 2; people?: Person[]; spaces?: Space[]; staged?: RemoteSnapshot[] }
const storeFor = (kind: Kind) => ({ plan: 'plans', session: 'sessions', journal: 'journals' })[kind]
const localKey = (kind: Kind, id: string) => kind === 'journal' ? journalRecordKey(id) : id
export const getSettings = (tx: IDBTransaction) => request(tx.objectStore('syncSettings').get('settings')) as Promise<Settings>
const all = <T>(tx: IDBTransaction, store: string) => request(tx.objectStore(store).getAll()) as Promise<T[]>
async function localValue(tx: IDBTransaction, kind: Kind, id: string): Promise<Value | undefined> {
  const value = await request(tx.objectStore(storeFor(kind)).get(localKey(kind, id)))
  return value && kind === 'journal' ? { ...value, id } : value
}
async function putLocal(tx: IDBTransaction, kind: Kind, value: Value) {
  const row = { ...value }
  if (kind === 'journal') Reflect.deleteProperty(row, 'id')
  return request(tx.objectStore(storeFor(kind)).put(row))
}
function operation(p: Pending, base: string | null, resurrect = false): Mutation {
  const common = { operationId: p.id, kind: p.kind, recordId: p.recordId, baseServerVersion: base }
  if (p.value === null) return { ...common, type: 'delete' }
  const put = { ...common, type: 'put' as const, schemaVersion: 1 as const, people: p.people, resurrect }
  return p.kind === 'journal' ? { ...put, kind: p.kind, value: journalValueSchema.parse(p.value) } : { ...put, kind: p.kind, value: p.value as WorkoutValue }
}
export const syncRecordByteLimit = 65_536
export function syncRecordBytes(value: Value) {
  return new TextEncoder().encode(JSON.stringify(value)).length
}
export function exceedsSyncRecordByteLimit(value: Value) {
  return syncRecordBytes(value) > syncRecordByteLimit
}
export async function enqueue(tx: IDBTransaction, kind: Kind, value: Value | null, recordId = value!.id, people?: Association[], resurrect = false) {
  const key = keyOf(kind, recordId)
  const meta = await request(tx.objectStore('syncMeta').get(key)) as Meta | undefined
  const rows = (await all<Pending>(tx, 'syncOutbox')).filter(p => p.key === key)
  const tail = rows.find(p => !rows.some(next => next.after === p.id))
  const p: Pending = { id: crypto.randomUUID(), key, kind, recordId, value: structuredClone(value), people: structuredClone(people ?? meta?.people ?? []), dispatched: null }
  if (tail) p.after = tail.id
  else {
    p.operation = operation(p, meta?.version ?? null, resurrect)
    if (kind === 'journal' && meta?.server?.serverVersion === meta?.version && meta?.server?.value) p.journalBase = meta.server.value as JournalValue
  }
  await request(tx.objectStore('syncOutbox').add(p))
  markLocalChange(tx)
  if (people || !meta) await request(tx.objectStore('syncMeta').put({ ...meta, id: key, version: meta?.version ?? null, people: p.people }))
  // Keep the comparison current when a user saves while a conflict is open.
  const conflict = await request(tx.objectStore('syncConflicts').get(key)) as Conflict | undefined
  if (conflict) await request(tx.objectStore('syncConflicts').put({ ...conflict, local: value, people: p.people, generation: crypto.randomUUID() }))
}
export async function backup(tx: IDBTransaction, reason: string, draft?: string | null): Promise<Backup> {
  const b: Backup = { formatVersion: 2, id: crypto.randomUUID(), createdAt: new Date().toISOString(), reason, plans: await all(tx, 'plans'), sessions: await all(tx, 'sessions'), journals: await all(tx, 'journals'), outbox: await all(tx, 'syncOutbox'), metadata: await all(tx, 'syncMeta'), conflicts: await all(tx, 'syncConflicts'), settings: await getSettings(tx), people: await all(tx, 'syncPeople'), spaces: await all(tx, 'syncSpaces'), staged: (await all<{ snapshot: RemoteSnapshot }>(tx, 'syncRemote')).map(x => x.snapshot), ...(draft === undefined ? {} : { draft }) }
  await request(tx.objectStore('syncBackups').add(b)); return b
}
async function install(tx: IDBTransaction, s: Snapshot) {
  const prior = await localValue(tx, s.kind, s.recordId)
  if (s.deleted) {
    if (prior) { await backup(tx, `Before accepting server deletion of ${s.recordId}`); await request(tx.objectStore(storeFor(s.kind)).delete(localKey(s.kind, s.recordId))) }
  } else {
    let value = s.value!
    // Advance only the device-local concurrency counter when replacing an existing
    // payload. The exact server snapshot stays in metadata; it is never a base version.
    if (s.kind === 'session' && prior && !same(prior, value)) value = { ...value, revision: Math.max((prior as Session).revision + 1, (value as Session).revision) } as Session
    await putLocal(tx, s.kind, value)
  }
}
async function conflict(tx: IDBTransaction, kind: Kind, recordId: string, code: string, current: Snapshot | null) {
  const id = keyOf(kind, recordId); const meta = await request(tx.objectStore('syncMeta').get(id)) as Meta | undefined
  const local = await localValue(tx, kind, recordId)
  await request(tx.objectStore('syncConflicts').put({ id, kind, recordId, code, current, local: local ?? null, people: meta?.people ?? [], generation: crypto.randomUUID() } satisfies Conflict))
}
async function acceptDownloaded(tx: IDBTransaction, change: Snapshot, local: Value | undefined, privateJournal: boolean, alreadySeen = false) {
  const { kind, recordId } = change
  if (privateJournal) await conflict(tx, kind, recordId, 'JOURNAL_PRIVATE_COLLISION', change)
  else if (change.deleted && local && kind !== 'journal') await conflict(tx, kind, recordId, 'SERVER_DELETED', change)
  else if (local && kind === 'session' && (local as Session).status === 'completed' && !same({ ...local, revision: 0 }, { ...change.value, revision: 0 })) await conflict(tx, kind, recordId, 'COMPLETED_HISTORY_CHANGED', change)
  else if (!alreadySeen) await install(tx, change)
}
function mergeJournal(base: JournalValue | undefined, local: JournalValue, remote: JournalValue) {
  const before = base ?? {} as Record<string, unknown>
  const merged: Record<string, unknown> = { ...remote }
  const fields = new Set([...Object.keys(before), ...Object.keys(local), ...Object.keys(remote)])
  fields.delete('revision')
  const equal = (left: unknown, right: unknown) => left === undefined || right === undefined ? left === right : same(left, right)
  for (const field of fields) {
    const old = before[field], ours = local[field], theirs = remote[field]
    if (equal(ours, old) || equal(ours, theirs)) continue
    if (equal(theirs, old)) {
      if (ours === undefined) delete merged[field]
      else merged[field] = ours
      continue
    }
    if (field !== 'notes' || typeof ours !== 'string' || typeof theirs !== 'string') return
    const prefix = typeof old === 'string' && old ? `${old}\n` : ''
    if (!ours.startsWith(prefix) || !theirs.startsWith(prefix)) return
    merged.notes = `${theirs}\n${ours.slice(prefix.length)}`
  }
  const parsed = journalValueSchema.safeParse({ ...merged, revision: crypto.randomUUID() })
  if (parsed.success) return parsed.data
}
async function rememberOpaque(tx: IDBTransaction, raw: RemoteSnapshot, meta?: Meta) {
  await request(tx.objectStore('syncMeta').put({ ...meta, id: keyOf(raw.kind, raw.recordId), version: raw.serverVersion, people: meta?.people ?? [], deleted: raw.deleted, opaque: raw } satisfies Meta))
  if (['plan', 'session', 'journal'].includes(raw.kind)) {
    const kind = raw.kind as Kind
    const present = await localValue(tx, kind, raw.recordId)
    const pending = (await all<Pending>(tx, 'syncOutbox')).some(p => p.key === keyOf(kind, raw.recordId))
    if (present || pending) await conflict(tx, kind, raw.recordId, 'UNSUPPORTED_SERVER_RECORD', meta?.server ?? null)
  }
}
function withReceipt(meta: Meta | undefined, pending: Pending, result: Receipt['result']): Meta {
  const current = meta ?? { id: pending.key, version: null, people: pending.people }
  return { ...current, receipts: [...(current.receipts ?? []), { operation: pending.operation!, result }] }
}
const dispatchProtocol = (p: Pending) => p.dispatched === undefined && p.operation ? 1 : p.dispatched

async function promote(tx: IDBTransaction, p: Pending, version: string) {
  await request(tx.objectStore('syncOutbox').delete(p.id))
  const next = (await all<Pending>(tx, 'syncOutbox')).find(x => x.after === p.id)
  if (next) {
    delete next.after
    next.operation = operation(next, version)
    next.dispatched = null
    if (p.kind === 'journal' && p.value) next.journalBase = p.value as JournalValue
    await request(tx.objectStore('syncOutbox').put(next))
  }
}
export class SyncStore {
  readonly open: () => Promise<IDBDatabase>
  constructor(open: () => Promise<IDBDatabase> = openDatabase) { this.open = open }
  read<T>(run: (tx: IDBTransaction) => Promise<T>) { return transaction(this.open, allStores, 'readonly', run) }
  write<T>(run: (tx: IDBTransaction) => Promise<T>) { return transaction(this.open, allStores, 'readwrite', run) }
  settings() { return this.read(getSettings) }
  async setSessionState(session?: { principalId: string; controlVersion: number }) {
    await this.write(async tx => {
      const s = await getSettings(tx)
      if (session && s.principalId && s.principalId !== session.principalId) throw new Error('Sign in as the owner already connected to this browser. Local records and pending edits are retained.')
      if (session && (s.controlVersion ?? 0) !== session.controlVersion) throw new Error('The connection changed. Sign in again to continue.')
      markSyncControl(tx, Boolean(session) && s.enabled)
      await request(tx.objectStore('syncSettings').put({
        ...s, signedOut: !session, signInRequired: !session, controlVersion: (s.controlVersion ?? 0) + 1,
      } satisfies Settings))
    })
  }
  async observeSession(principalId: string | null, expectedControlVersion: number) {
    return this.write(async tx => {
      const s = await getSettings(tx)
      if (s.signedOut || !s.principalId || (s.controlVersion ?? 0) !== expectedControlVersion) return
      const signInRequired = principalId !== s.principalId
      if (Boolean(s.signInRequired) !== signInRequired) {
        if (!signInRequired) delete s.error
        s.signInRequired = signInRequired
        await request(tx.objectStore('syncSettings').put(s))
      }
      return !signInRequired
    })
  }
  async patch(patch: Partial<Settings>, expectedControlVersion?: number) { return this.write(async tx => {
    const s = await getSettings(tx)
    if (expectedControlVersion !== undefined && (!s.enabled || (s.controlVersion ?? 0) !== expectedControlVersion)) return
    const control = patch.enabled === undefined ? {} : { controlVersion: (s.controlVersion ?? 0) + 1 }
    if (patch.enabled !== undefined) markSyncControl(tx, patch.enabled)
    await request(tx.objectStore('syncSettings').put({ ...s, ...patch, ...control, id: 'settings', deviceId: s.deviceId }))
  }) }
  async creation(type: 'spaceCreation' | 'personCreation', name: string) {
    return this.write(async tx => { const s = await getSettings(tx); const intent = s[type] ?? { id: crypto.randomUUID(), name }; s[type] = intent; await request(tx.objectStore('syncSettings').put(s)); return intent })
  }
  async finishPersonCreation(id: string) {
    return this.write(async tx => { const s = await getSettings(tx); if (s.personCreation?.id === id) { delete s.personCreation; await request(tx.objectStore('syncSettings').put(s)) } })
  }
  summary() {
    return transaction(this.open, ['syncSettings', 'syncOutbox', 'syncConflicts'], 'readonly', async tx => ({
      settings: await getSettings(tx),
      pending: await request(tx.objectStore('syncOutbox').count()),
      conflicts: await request(tx.objectStore('syncConflicts').count()),
    }))
  }
  async view() { return this.read(async tx => ({ settings: await getSettings(tx), pending: await all<Pending>(tx, 'syncOutbox'), conflicts: await all<Conflict>(tx, 'syncConflicts'), people: await all<Person>(tx, 'syncPeople'), spaces: await all<Space>(tx, 'syncSpaces'), plans: await all<WorkoutValue>(tx, 'plans'), sessions: await all<WorkoutValue>(tx, 'sessions'), metadata: await all<Meta>(tx, 'syncMeta'), staged: (await all<{ snapshot: RemoteSnapshot }>(tx, 'syncRemote')).map(x => x.snapshot) })) }
  async export(draft?: string | null) { return this.write(async tx => { const b = await backup(tx, 'User export', draft); const s = await getSettings(tx); s.exportId = b.id; await request(tx.objectStore('syncSettings').put(s)); return b }) }
  async backups() { return this.read(tx => all<Backup>(tx, 'syncBackups')) }
  async begin(space: Space, principalId: string, expectedControlVersion: number) {
    return this.write(async tx => {
      const s = await getSettings(tx)
      if ((s.spaceId && s.spaceId !== space.id) || (s.principalId && s.principalId !== principalId)) throw new Error('This browser is bound to another Space or owner. Sign in with the original household.')
      if ((s.controlVersion ?? 0) !== expectedControlVersion || s.enabled) return
      if (space.kind !== 'personal' || space.archived) throw new Error('Choose an active personal Space.')
      Object.assign(s, { enabled: true, paused: false, spaceId: space.id, principalId, error: undefined, nextRetry: 0 })
      s.controlVersion = (s.controlVersion ?? 0) + 1; markSyncControl(tx, true)
      if (s.phase === 'local') Object.assign(s, { phase: 'initial', stageCursor: null, stageComplete: false })
      await request(tx.objectStore('syncSettings').put(s))
    })
  }
  async observePolicy(policy: ObservedPolicy, expectedControlVersion: number) {
    await this.write(async tx => {
      const s = await getSettings(tx)
      if (!s.enabled || (s.controlVersion ?? 0) !== expectedControlVersion) return
      if (s.principalId !== policy.principalId || s.spaceId !== policy.spaceId) throw new Error('Sync scope changed. Saved changes stay on this device.')
      const prior = s.observedPolicy
      if (policy.minReader < (s.requiredReader ?? 1) || policy.minWriter < (s.requiredWriter ?? 1) ||
        (prior && ((prior.revision !== undefined && (policy.revision ?? 0) < prior.revision) || policy.minReader < prior.minReader || policy.minWriter < prior.minWriter ||
        (policy.revision !== undefined && policy.revision === prior.revision && !same(prior, policy))))) throw new Error('Sync policy discovery is stale or inconsistent. Saved changes stay on this device.')
      if (!same(prior, policy)) await request(tx.objectStore('syncSettings').put({ ...s, observedPolicy: policy }))
    })
  }
  async observeLegacyRejection(code: string, controlVersion: number) {
    return this.write(async tx => {
      const s = await getSettings(tx)
      if (!s.enabled || (s.controlVersion ?? 0) !== controlVersion) return
      if (code === 'READER_UPDATE_REQUIRED') s.requiredReader = 2
      else if (code === 'WRITER_UPDATE_REQUIRED') s.requiredWriter = 2
      else return
      await request(tx.objectStore('syncSettings').put(s))
    })
  }
  batch(): Promise<Operation[]>
  batch(protocol: 1): Promise<Operation[]>
  batch(protocol: 2): Promise<Mutation[]>
  async batch(protocol: 1 | 2 = 1): Promise<Mutation[]> {
    return this.write(async tx => {
      const s = await getSettings(tx)
      const blocked = new Set((await all<Conflict>(tx, 'syncConflicts')).map(c => c.id))
      const heads = (await all<Pending>(tx, 'syncOutbox')).filter(p => p.operation && !blocked.has(p.key))
      const ops: Mutation[] = []; let bytes = 0
      for (const p of heads) {
        if (dispatchProtocol(p) && dispatchProtocol(p) !== protocol) continue
        if (p.kind === 'journal' && (protocol !== 2 || !journalEnrolled(s.observedPolicy))) continue
        const meta = await request(tx.objectStore('syncMeta').get(p.key)) as Meta | undefined
        if (meta?.opaque) {
          await conflict(tx, p.kind, p.recordId, 'UNSUPPORTED_SERVER_RECORD', meta.server ?? null); continue
        }
        if (protocol === 2 && p.operation?.type === 'delete' && p.operation.baseServerVersion === null) {
          await conflict(tx, p.kind, p.recordId, 'MISSING_DELETE_BASE', meta?.server ?? null); continue
        }
        if (p.operation?.kind === 'journal' && p.operation.type === 'put') {
          const person = await request(tx.objectStore('syncPeople').get(p.operation.value.personId)) as Person | undefined
          if (!meta?.journalLinked || !person || person.archived) {
            await conflict(tx, p.kind, p.recordId, 'JOURNAL_PERSON_UNAVAILABLE', meta?.server ?? null); continue
          }
        }
        const size = new TextEncoder().encode(JSON.stringify(p.operation)).length
        if (size > 750_000 || (p.value && exceedsSyncRecordByteLimit(p.value))) {
          await conflict(tx, p.kind, p.recordId, 'PAYLOAD_EXCEEDS_SERVER_LIMIT', meta?.server ?? null); continue
        }
        if (ops.length === 16 || bytes + size > 750_000) break; ops.push(p.operation!); bytes += size
      }
      return ops
    })
  }
  async markDispatched(operations: Mutation[], protocol: 1 | 2, controlVersion: number) {
    return this.write(async tx => {
      const s = await getSettings(tx)
      if (!s.enabled || (s.controlVersion ?? 0) !== controlVersion || s.phase !== 'ready') return false
      const rows: Pending[] = []
      for (const op of operations) {
        const p = await request(tx.objectStore('syncOutbox').get(op.operationId)) as Pending | undefined
        const conflict = p && await request(tx.objectStore('syncConflicts').get(p.key))
        if (!p || conflict || !same(p.operation, op) || (dispatchProtocol(p) && dispatchProtocol(p) !== protocol)) return false
        if (p.dispatched !== protocol) rows.push(p)
      }
      for (const row of rows) await request(tx.objectStore('syncOutbox').put({ ...row, dispatched: protocol }))
      return true
    })
  }
  async recoverLegacyAttempts(controlVersion: number) {
    return this.write(async tx => {
      const s = await getSettings(tx)
      if (!s.enabled || (s.controlVersion ?? 0) !== controlVersion || s.phase !== 'ready') return
      const pending = await all<Pending>(tx, 'syncOutbox')
      for (const p of pending) {
        const op = p.operation
        if (!op || dispatchProtocol(p) !== 1 || await request(tx.objectStore('syncConflicts').get(p.key))) continue
        const meta = await request(tx.objectStore('syncMeta').get(p.key)) as Meta | undefined
        const observed = p.observedLegacy
        if (observed && observed.deviceId === s.deviceId && (op.type === 'delete' ? observed.deleted : !observed.deleted && same(op.value, observed.value) && same(op.people, observed.people))) {
          await request(tx.objectStore('syncMeta').put(withReceipt(meta, p, { status: 'observed', snapshot: observed })))
          await promote(tx, p, observed.serverVersion)
          if (meta?.server && BigInt(meta.server.serverVersion) > BigInt(observed.serverVersion)) await conflict(tx, p.kind, p.recordId, 'CHANGED_AFTER_LEGACY_WRITE', meta.server)
        } else if (!meta?.opaque && (meta?.version ?? null) === op.baseServerVersion) {
          await request(tx.objectStore('syncMeta').put(withReceipt(meta, p, { status: 'unchanged-base', serverVersion: op.baseServerVersion })))
          const id = crypto.randomUUID()
          const next = { ...p, id, dispatched: null, operation: { ...op, operationId: id } } satisfies Pending
          await request(tx.objectStore('syncOutbox').delete(p.id))
          await request(tx.objectStore('syncOutbox').add(next))
          const successor = pending.find(row => row.after === p.id)
          if (successor) await request(tx.objectStore('syncOutbox').put({ ...successor, after: id }))
        } else {
          await conflict(tx, p.kind, p.recordId, 'REVIEW_LEGACY_OUTCOME', meta?.server ?? null)
        }
      }
    })
  }
  async apply(response: DownloadPage, sent: Mutation[], scope: string, controlVersion?: number, commonPending = false, protocol: 1 | 2 = 1, writesOnly = false) {
    return this.write(async tx => {
      const s = await getSettings(tx)
      if (controlVersion !== undefined && (!s.enabled || (s.controlVersion ?? 0) !== controlVersion)) return
      if (s.spaceId !== scope || s.phase !== 'ready') throw new Error('Sync scope changed; retry retained operations.')
      if (response.results.length !== sent.length || sent.some((op, i) => response.results[i].operationId !== op.operationId)) throw new Error('Invalid operation acknowledgements')
      for (const r of response.results) {
        const p = await request(tx.objectStore('syncOutbox').get(r.operationId!)) as Pending | undefined
        if (!p || !same(p.operation, sent.find(op => op.operationId === r.operationId))) throw new Error('Operation changed; response not applied')
        if (r.status === 'rejected' && compatibilityError(r.code)) continue
        const previous = await request(tx.objectStore('syncMeta').get(p.key)) as Meta | undefined
        const meta = withReceipt(previous, p, r)
        await request(tx.objectStore('syncMeta').put(meta))
        // Two first devices may create the same record before either sees the
        // other's upload. The server already holds this exact put and labels.
        const converged = r.status === 'conflict' && r.current && (
          (p.kind === 'journal' && p.operation?.type === 'delete' && r.current.deleted) ||
          (p.operation?.type === 'put' && p.operation.baseServerVersion === null && !r.current.deleted &&
            same(p.value, r.current.value) && same(p.people, r.current.people)))
        const version = r.status === 'accepted' ? r.serverVersion : converged ? r.current!.serverVersion : undefined
        if (version) {
          const newer = !meta?.version || BigInt(version) >= BigInt(meta.version)
          const later = (await all<Pending>(tx, 'syncOutbox')).some(x => x.key === p.key && x.id !== p.id)
          if (newer) await request(tx.objectStore('syncMeta').put({ ...meta, id: p.key, version, people: later ? meta?.people ?? p.people : p.people, deleted: p.value === null } satisfies Meta))
          await promote(tx, p, version)
          // Preflight can advance the cursor past a snapshot withheld from the
          // local record while this write was pending. A replay returns its
          // original outcome. Successors still need that older base.
          const downloaded = meta.server
          if (!newer && !later && !meta.opaque && downloaded && downloaded.serverVersion === meta.version) {
            const existing = await request(tx.objectStore('syncConflicts').get(p.key)) as Conflict | undefined
            if (existing) await conflict(tx, p.kind, p.recordId, existing.code, downloaded)
            else {
              const local = await localValue(tx, p.kind, p.recordId)
              await acceptDownloaded(tx, downloaded, local, Boolean(p.kind === 'journal' && local && !meta.journalLinked))
              await request(tx.objectStore('syncMeta').put({ ...meta, people: downloaded.people }))
            }
          }
        } else if (r.status !== 'accepted') {
          const raw = r.status === 'conflict' ? r.current : null
          const current = raw ? supportedSnapshot(raw, journalEnrolled(s.observedPolicy)) : undefined
          if (raw && (raw.kind !== p.kind || raw.recordId !== p.recordId)) throw new Error('Conflict record does not match the saved operation.')
          if (raw && !current) await rememberOpaque(tx, raw, meta)
          else if (p.kind === 'journal' && current?.value && meta?.journalLinked && (p.journalBase || p.operation?.baseServerVersion === null)) {
            const local = await localValue(tx, p.kind, p.recordId) as JournalValue | undefined
            const merged = local && mergeJournal(p.journalBase, local, current.value as JournalValue)
            if (merged) {
              await backup(tx, `Before merging journal edits for ${p.recordId}`)
              for (const pending of await all<Pending>(tx, 'syncOutbox')) if (pending.key === p.key) await request(tx.objectStore('syncOutbox').delete(pending.id))
              await request(tx.objectStore('syncMeta').put({ ...meta, version: current.serverVersion, server: current, people: current.people, deleted: false }))
              await putLocal(tx, 'journal', merged)
              await enqueue(tx, 'journal', merged)
            } else await conflict(tx, p.kind, p.recordId, r.code, current)
          } else await conflict(tx, p.kind, p.recordId, r.code, current ?? (r.status === 'conflict' ? null : meta?.server ?? null))
        }
      }
      const allowJournal = journalEnrolled(s.observedPolicy)
      const formerlyOpaque = !writesOnly && protocol === 2 && allowJournal ? (await all<Meta>(tx, 'syncMeta')).flatMap(row =>
        row.opaque?.kind === 'journal' && supportedSnapshot(row.opaque, true) ? [row.opaque] : []) : []
      for (const raw of writesOnly ? [] : [...formerlyOpaque, ...response.changes]) {
        const key = keyOf(raw.kind, raw.recordId)
        const meta = await request(tx.objectStore('syncMeta').get(key)) as Meta | undefined
        if (meta?.version && BigInt(raw.serverVersion) < BigInt(meta.version)) continue
        const change = supportedSnapshot(raw, allowJournal)
        if (!change) { await rememberOpaque(tx, raw, meta); continue }
        const queue = (await all<Pending>(tx, 'syncOutbox')).filter(p => p.key === key)
        const legacy = queue.find(p => p.operation && dispatchProtocol(p) === 1 && BigInt(p.operation.baseServerVersion ?? '0') + 1n === BigInt(change.serverVersion))
        if (legacy && change.deviceId === s.deviceId) await request(tx.objectStore('syncOutbox').put({ ...legacy, observedLegacy: change }))
        const pending = queue.length > 0
        let existing = await request(tx.objectStore('syncConflicts').get(key)) as Conflict | undefined
        if (existing?.code === 'UNSUPPORTED_SERVER_RECORD') {
          await request(tx.objectStore('syncConflicts').delete(key))
          existing = undefined
        }
        const local = await localValue(tx, change.kind, change.recordId)
        const privateJournal = Boolean(change.kind === 'journal' && local && !meta?.journalLinked)
        if (existing) {
          if (!existing.current || !same(change, existing.current)) await conflict(tx, change.kind, change.recordId, existing.code, change)
        } else if (!pending) {
          await acceptDownloaded(tx, change, local, privateJournal, same(meta?.server, change))
        }
        await request(tx.objectStore('syncMeta').put({ id: key, version: change.serverVersion, people: pending || existing ? meta?.people ?? [] : change.people, deleted: change.deleted, server: change, receipts: meta?.receipts, ...(change.kind === 'journal' && !privateJournal && { journalLinked: true }) } satisfies Meta))
      }
      if (protocol === 2) s.v2Cursor = response.cursor
      else s.cursor = response.cursor
      s.failures = 0; s.nextRetry = 0; s.error = undefined
      // Older installations recorded each committed exchange page in lastSuccess.
      s.lastSuccess = new Date().toISOString()
      s.catchUpPending = commonPending || response.hasMore || sent.length > 0
      if (!s.catchUpPending && !await request(tx.objectStore('syncOutbox').count()) && !await request(tx.objectStore('syncConflicts').count())) {
        s.lastConfirmed = s.lastSuccess
      }
      await request(tx.objectStore('syncSettings').put(s))
    })
  }
  async startRecovery(controlVersion?: number, protocol: 1 | 2 = 1) {
    return this.write(async tx => { const s = await getSettings(tx); if (controlVersion !== undefined && (!s.enabled || (s.controlVersion ?? 0) !== controlVersion)) return; await backup(tx, 'Before cursor recovery'); await request(tx.objectStore('syncRemote').clear()); Object.assign(s, { phase: 'recovery', stageProtocol: protocol === 2 ? 2 : undefined, stageCursor: null, stageComplete: false, error: 'Server history changed. Review recovery before uploading.', nextRetry: 0 }); await request(tx.objectStore('syncSettings').put(s)) })
  }
  async prepareV2Stage(controlVersion: number) {
    return this.write(async tx => {
      const s = await getSettings(tx)
      if (!s.enabled || (s.controlVersion ?? 0) !== controlVersion || s.phase === 'ready' || s.stageProtocol === 2) return
      if (s.stageCursor || s.stageComplete) await backup(tx, 'Before restarting a legacy staged download')
      await request(tx.objectStore('syncRemote').clear())
      await request(tx.objectStore('syncSettings').put({ ...s, stageProtocol: 2, stageCursor: null, stageComplete: false }))
    })
  }
  async stage(response: DownloadPage, controlVersion?: number) {
    return this.write(async tx => {
      const s = await getSettings(tx)
      if (controlVersion !== undefined && (!s.enabled || (s.controlVersion ?? 0) !== controlVersion)) return
      if (!['initial', 'recovery'].includes(s.phase)) throw new Error('No reconciliation in progress')
      if (response.results.length) throw new Error('Unexpected operation outcome during download.')
      for (const change of response.changes) {
        const id = keyOf(change.kind, change.recordId)
        const previous = await request(tx.objectStore('syncRemote').get(id)) as { snapshot: RemoteSnapshot } | undefined
        if (!previous || BigInt(change.serverVersion) >= BigInt(previous.snapshot.serverVersion)) await request(tx.objectStore('syncRemote').put({ id, snapshot: change }))
      }
      s.stageCursor = response.cursor; s.stageComplete = !response.hasMore; s.error = undefined; s.nextRetry = 0; s.failures = 0
      await request(tx.objectStore('syncSettings').put(s))
    })
  }
  async reconcile(controlVersion?: number, draft?: string | null) {
    return this.write(async tx => {
      const s = await getSettings(tx)
      if (!s.enabled || (controlVersion !== undefined && (s.controlVersion ?? 0) !== controlVersion)) return
      if (!s.stageComplete || !['initial', 'recovery'].includes(s.phase)) throw new Error('Wait for the complete server snapshot.')
      await backup(tx, `Before ${s.phase} reconciliation`, draft)
      const remote = new Map((await all<{ id: string; snapshot: RemoteSnapshot }>(tx, 'syncRemote')).map(x => [x.id, x.snapshot]))
      const local = new Map<string, { kind: Kind; value: Value }>()
      for (const kind of ['plan', 'session'] as const) for (const value of await all<Value>(tx, storeFor(kind))) local.set(keyOf(kind, value.id), { kind, value })
      const pending = await all<Pending>(tx, 'syncOutbox')
      const metadata = await all<Meta>(tx, 'syncMeta')
      const keys = new Set([...remote.keys(), ...local.keys(), ...pending.map(p => p.key), ...metadata.map(m => m.id)])
      for (const key of keys) {
        const raw = remote.get(key); const [prefix] = key.split(':', 1)
        const kind = prefix as Kind; const recordId = key.slice(kind.length + 1)
        const old = metadata.find(m => m.id === key); const queue = pending.filter(p => p.key === key)
        const server = raw ? supportedSnapshot(raw, journalEnrolled(s.observedPolicy)) ?? null : null
        if (raw && !server) { await rememberOpaque(tx, raw, old); continue }
        if (old?.opaque && !server) continue
        const value = kind === 'journal' ? await localValue(tx, kind, recordId) : local.get(key)?.value
        const row = value ? { value } : undefined
        if (kind === 'journal' && row && !old?.journalLinked) {
          if (server) {
            await conflict(tx, kind, recordId, 'JOURNAL_PRIVATE_COLLISION', server)
            await request(tx.objectStore('syncMeta').put({ ...old, id: key, version: server.serverVersion, people: [], deleted: server.deleted, server } satisfies Meta))
          }
          continue
        }
        const equal = server && !server.deleted && row && same(row.value, server.value) && same(old?.people ?? [], server.people)
        // Independently initialized demo records can be identical. Only retire
        // unsent first-connection puts when every queued copy already exists remotely.
        if (s.phase === 'initial' && equal && queue.every(p => same(p.value, server.value) && same(p.people, server.people))) {
          for (const p of queue) await request(tx.objectStore('syncOutbox').delete(p.id))
        } else if (s.phase === 'initial' && row && !server && !queue.length) await enqueue(tx, kind, row.value)
        else if ((row || queue.length || old?.version) && !(s.phase === 'initial' && !server) && (!equal || queue.length > 0)) {
          if (!(kind === 'journal' && server?.deleted && !row && !queue.length)) await conflict(tx, kind, recordId, s.phase === 'recovery' ? 'RESTORE_RECONCILIATION' : 'INITIAL_COLLISION', server)
        }
        else if (!row && !queue.length && server && !server.deleted) await install(tx, server)
        await request(tx.objectStore('syncMeta').put({ id: key, version: server?.serverVersion ?? null, people: row ? old?.people ?? [] : server?.people ?? [], deleted: server?.deleted ?? false, receipts: old?.receipts, ...(server ? { server } : {}), ...(kind === 'journal' && { journalLinked: true }) } satisfies Meta))
      }
      // A restored service invalidates both cursors. A fallback V1 writer must not
      // re-enter recovery on the first upload after the user reviewed the V2 snapshot.
      if (s.phase === 'recovery' && s.stageProtocol === 2) s.cursor = null
      if (s.stageProtocol === 2) s.v2Cursor = s.stageCursor ?? null
      else s.cursor = s.stageCursor ?? null
      s.phase = 'ready'; s.stageComplete = false; s.error = undefined; s.catchUpPending = true
      await request(tx.objectStore('syncSettings').put(s)); await request(tx.objectStore('syncRemote').clear())
    })
  }
  async resolve(id: string, generation: string, choice: 'local' | 'server') {
    return this.write(async tx => {
      const s = await getSettings(tx); if (s.phase !== 'ready') throw new Error('Finish server recovery first.')
      const c = await request(tx.objectStore('syncConflicts').get(id)) as Conflict | undefined
      if (!c || c.generation !== generation) throw new Error('This comparison changed. Review the latest versions again.')
      const prior = await request(tx.objectStore('syncMeta').get(id)) as Meta | undefined
      if (prior?.opaque) throw new Error('Update Workout to review this server record. Both copies are retained.')
      if (choice === 'local' && c.local && exceedsSyncRecordByteLimit(c.local)) {
        throw new Error('This copy is still over the 65,536-byte sync limit. Shorten it on this device before choosing Keep local version.')
      }
      if (choice === 'local' && c.kind === 'journal' && (!prior?.journalLinked || c.current?.deleted)) throw new Error('This journal copy stays private or has a server deletion. Review the preserved copies.')
      await backup(tx, `Conflict resolution: keep ${choice} for ${id}`)
      for (const p of await all<Pending>(tx, 'syncOutbox')) if (p.key === id) await request(tx.objectStore('syncOutbox').delete(p.id))
      const local = await localValue(tx, c.kind, c.recordId)
      const people = choice === 'local' && c.kind !== 'journal' ? c.people : c.current?.people ?? c.people
      const m: Meta = { id, version: c.current?.serverVersion ?? null, people, deleted: c.current?.deleted ?? false, receipts: prior?.receipts, ...(c.current ? { server: c.current } : {}), ...(c.kind === 'journal' && { journalLinked: true }) }
      await request(tx.objectStore('syncMeta').put(m)); await request(tx.objectStore('syncConflicts').delete(id))
      s.catchUpPending = true
      await request(tx.objectStore('syncSettings').put(s))
      markLocalChange(tx)
      if (choice === 'local') {
        if (local) await enqueue(tx, c.kind, local, c.recordId, people, c.current?.deleted ?? false)
        else if (c.current && !c.current.deleted) await enqueue(tx, c.kind, null, c.recordId)
      } else if (c.current) await install(tx, c.current)
      else await request(tx.objectStore(storeFor(c.kind)).delete(localKey(c.kind, c.recordId)))
    })
  }
  async tag(kind: WorkoutKind, recordId: string, people: Association[]) {
    associationsSchema.parse(people)
    return this.write(async tx => {
      const value = await request(tx.objectStore(storeFor(kind)).get(recordId)) as Value | undefined
      if (!value) throw new Error('Save the record before adding People.')
      await enqueue(tx, kind, value, recordId, people)
    })
  }
  async delete(kind: WorkoutKind, recordId: string) {
    return this.write(async tx => {
      const value = await request(tx.objectStore(storeFor(kind)).get(recordId)) as Value | undefined
      if (!value) return
      await backup(tx, `Before local deletion of ${recordId}`)
      await enqueue(tx, kind, null, recordId); await request(tx.objectStore(storeFor(kind)).delete(recordId))
    })
  }
  async cacheDirectory(people: Person[], spaces: Space[]) { return this.write(async tx => { for (const p of people) await request(tx.objectStore('syncPeople').put(p)); for (const s of spaces) await request(tx.objectStore('syncSpaces').put(s)) }) }
  async common(page: { cursor: string; changes: { entityType: string; value: unknown }[] }, controlVersion?: number) {
    return this.write(async tx => { const s = await getSettings(tx); if (controlVersion !== undefined && (!s.enabled || (s.controlVersion ?? 0) !== controlVersion)) return; for (const c of page.changes) if (c.entityType === 'person' || c.entityType === 'space') await request(tx.objectStore(c.entityType === 'person' ? 'syncPeople' : 'syncSpaces').put(c.value)); s.commonCursor = page.cursor; await request(tx.objectStore('syncSettings').put(s)) })
  }
}
