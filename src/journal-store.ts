import { allStores, openDatabase, request, transaction } from './database'
import { appendNote, journalRecordId, journalSchema, journalValueSchema, localPersonId, type JournalEntry, type Observations } from './journal'
import { keyOf, same, type Person, type Space } from './sync'
import { backup, enqueue, getSettings, type Meta, type Settings } from './sync-store'
import { journalEnrolled } from './sync-g1'

const metaId = (personId: string, date: string) => keyOf('journal', journalRecordId(personId, date))
export interface JournalScope { personId: string; spaceId: string; principalId: string }
function scopeFor(settings: Settings, personId: string): JournalScope | undefined {
  if (!settings.signedOut && !settings.signInRequired && settings.spaceId && settings.principalId && personId !== localPersonId) {
    return { personId, spaceId: settings.spaceId, principalId: settings.principalId }
  }
}
function eligible(settings: Settings) {
  const policy = settings.observedPolicy
  return !settings.signedOut && !settings.signInRequired && settings.phase !== 'local' &&
    policy?.spaceId === settings.spaceId && policy?.principalId === settings.principalId &&
    (policy?.minWriter ?? 0) >= 2 && journalEnrolled(policy)
}
async function readMeta(tx: IDBTransaction, personId: string, date: string) {
  return request(tx.objectStore('syncMeta').get(metaId(personId, date))) as Promise<Meta | undefined>
}
async function queueJournal(tx: IDBTransaction, current: JournalEntry | undefined, next: JournalEntry | undefined, personId: string, date: string, scope?: JournalScope) {
  if (personId === localPersonId) return
  const meta = await readMeta(tx, personId, date)
  if (meta?.journalLinked && meta.deleted && !current) throw new Error('This personal Space journal entry was deleted. Choose Local profile to keep a new private note.')
  // No scope is an explicit private save, including when enrollment changes
  // after the editor opens. A linked entry cannot share the same local key.
  if (!scope && !meta?.journalLinked) return
  const settings = await getSettings(tx)
  if (!scope || !same(scope, scopeFor(settings, personId))) throw new Error('Journal sharing changed. Reopen the entry to review its Person, personal Space and sign-in.')
  if (!meta?.journalLinked) {
    if (current || !next || meta || !eligible(settings)) throw new Error('Journal sharing changed. Reopen the entry to review its privacy.')
    const person = await request(tx.objectStore('syncPeople').get(personId)) as Person | undefined
    if (!person || person.archived) throw new Error('The selected Person is no longer available for journal sync.')
    await request(tx.objectStore('syncMeta').put({ id: metaId(personId, date), version: null, people: [], journalLinked: true } satisfies Meta))
  }
  const id = journalRecordId(personId, date)
  if (!next) await backup(tx, `Before deleting personal Space journal entry ${id}`)
  const people = meta?.people.length ? meta.people : [{ personId, role: 'subject' }]
  await enqueue(tx, 'journal', next ? journalValueSchema.parse({ ...next, id }) : null, id, people)
}

export class JournalStore {
  readonly open: () => Promise<IDBDatabase>
  constructor(open: () => Promise<IDBDatabase> = openDatabase) { this.open = open }

  day(personId: string, date: string) {
    return transaction(this.open, ['journals', 'syncPeople', 'syncSpaces', 'syncSettings', 'syncMeta'], 'readonly', async tx => {
      const raw = await request(tx.objectStore('journals').get([personId, date]))
      const people: Person[] = await request(tx.objectStore('syncPeople').getAll())
      const settings = await getSettings(tx)
      const meta = await readMeta(tx, personId, date)
      const space = settings.spaceId ? await request(tx.objectStore('syncSpaces').get(settings.spaceId)) as Space | undefined : undefined
      const targets = eligible(settings) ? people.filter(person => !person.archived && (personId === localPersonId || person.id === personId)) : []
      const linked = Boolean(meta?.journalLinked || (!raw && !meta && targets.some(person => person.id === personId)))
      return { entry: raw === undefined ? undefined : journalSchema.parse(raw), people, targets, spaceId: settings.spaceId,
        spaceName: space?.name, linked, scope: linked ? scopeFor(settings, personId) : undefined,
        deleted: Boolean(!raw && meta?.journalLinked && meta.deleted) }
    })
  }

  week(personId: string, first: string, last: string) {
    return transaction(this.open, ['journals'], 'readonly', async tx => {
      const journals = tx.objectStore('journals')
      const start = [personId, first]
      const end = [personId, last]
      // The compound key orders ISO dates inside a single person's journal.
      const [rows, earlier, later] = await Promise.all([
        request(journals.getAll(IDBKeyRange.bound(start, end))),
        request(journals.openCursor(IDBKeyRange.bound([personId, ''], start, false, true), 'prev')),
        request(journals.openKeyCursor(IDBKeyRange.bound(end, [personId, '\uffff'], true, false))),
      ])
      return {
        entries: rows.reverse().map(row => journalSchema.parse(row)),
        earlier: earlier ? journalSchema.parse(earlier.value) : undefined,
        later: later ? (later.key as [string, string])[1] : undefined,
      }
    })
  }

  async save(personId: string, date: string, fields: Observations, expected?: JournalEntry, scope?: JournalScope) {
    const preserved = { ...expected }
    for (const field of ['notes', 'energy', 'sleepQuality', 'soreness', 'mobility'] as const) delete preserved[field]
    const entry = journalSchema.parse({ ...preserved, ...fields, personId, date, version: 1, revision: crypto.randomUUID() })
    return this.change(personId, date, expected, entry, scope)
  }

  async addNote(personId: string, date: string, observation: string, scope?: JournalScope) {
    if (!observation.trim()) throw new Error('Enter a quick note first.')
    return transaction(this.open, allStores, 'readwrite', async tx => {
      const store = tx.objectStore('journals')
      const raw = await request(store.get([personId, date]))
      const current = raw === undefined ? undefined : journalSchema.parse(raw)
      const entry = journalSchema.parse({
        ...current, version: 1, personId, date, revision: crypto.randomUUID(), notes: appendNote(current?.notes, observation),
      })
      await queueJournal(tx, current, entry, personId, date, scope)
      await request(store.put(entry))
      return entry
    })
  }

  remove(entry: JournalEntry, scope?: JournalScope) {
    return this.change(entry.personId, entry.date, entry, undefined, scope)
  }

  adopt(entry: JournalEntry, target: Person, spaceId: string) {
    const original = structuredClone(entry)
    return transaction(this.open, allStores, 'readwrite', async tx => {
      const settings = await getSettings(tx)
      const person = await request(tx.objectStore('syncPeople').get(target.id)) as Person | undefined
      if (!eligible(settings) || settings.spaceId !== spaceId || !person || person.archived || person.displayName !== target.displayName ||
        (original.personId !== localPersonId && original.personId !== person.id)) throw new Error('The selected Person or personal Space changed. Review the entry before adopting it.')
      const journals = tx.objectStore('journals')
      if (!same(await request(journals.get([original.personId, original.date])), original)) throw new Error('This journal entry changed. Review it before adopting it.')
      const meta = await readMeta(tx, person.id, original.date)
      if (meta?.journalLinked || meta?.deleted || meta?.opaque ||
        (original.personId !== person.id && await request(journals.get([person.id, original.date])))) throw new Error('This Person already has a linked, deleted or unsupported entry for that day. Review the personal journal before adopting.')
      await backup(tx, `Before adopting journal entry for ${person.id} on ${original.date}`)
      const next = journalSchema.parse({ ...original, personId: person.id, revision: crypto.randomUUID() })
      const id = journalRecordId(person.id, original.date)
      await request(tx.objectStore('syncMeta').put({ ...meta, id: metaId(person.id, original.date), version: meta?.version ?? null, people: [], journalLinked: true } satisfies Meta))
      await request(journals.put(next))
      await enqueue(tx, 'journal', journalValueSchema.parse({ ...next, id }), id, meta?.server?.people ?? [{ personId: person.id, role: 'subject' }])
    })
  }

  private change(personId: string, date: string, expected: JournalEntry | undefined, next: JournalEntry | undefined, scope?: JournalScope) {
    const key = [personId, date]
    const original = structuredClone(expected)
    return transaction(this.open, allStores, 'readwrite', async tx => {
      const store = tx.objectStore('journals')
      const current = await request(store.get(key)) as JournalEntry | undefined
      if (!same(current, original)) {
        throw new Error('This journal entry changed. Reopen it to review the latest entry.')
      }
      await queueJournal(tx, current, next, personId, date, scope)
      if (next) await request(store.put(next))
      else await request(store.delete(key))
    })
  }
}
