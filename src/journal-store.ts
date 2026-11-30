import { openDatabase, request, transaction } from './database'
import { appendNote, journalSchema, type JournalEntry, type Observations } from './journal'
import { same, type Person } from './sync'

export class JournalStore {
  readonly open: () => Promise<IDBDatabase>
  constructor(open: () => Promise<IDBDatabase> = openDatabase) { this.open = open }

  day(personId: string, date: string) {
    return transaction(this.open, ['journals', 'syncPeople'], 'readonly', async tx => {
      const raw = await request(tx.objectStore('journals').get([personId, date]))
      const people: Person[] = await request(tx.objectStore('syncPeople').getAll())
      return { entry: raw === undefined ? undefined : journalSchema.parse(raw), people }
    })
  }

  async save(personId: string, date: string, fields: Observations, expected?: JournalEntry) {
    const entry = journalSchema.parse({ ...fields, personId, date, version: 1, revision: crypto.randomUUID() })
    return this.change(personId, date, expected, entry)
  }

  async addNote(personId: string, date: string, observation: string) {
    if (!observation.trim()) throw new Error('Enter a quick note first.')
    return transaction(this.open, ['journals'], 'readwrite', async tx => {
      const store = tx.objectStore('journals')
      const raw = await request(store.get([personId, date]))
      const current = raw === undefined ? undefined : journalSchema.parse(raw)
      const entry = journalSchema.parse({
        ...current, version: 1, personId, date, revision: crypto.randomUUID(), notes: appendNote(current?.notes, observation),
      })
      await request(store.put(entry))
      return entry
    })
  }

  remove(entry: JournalEntry) {
    return this.change(entry.personId, entry.date, entry, undefined)
  }

  private change(personId: string, date: string, expected: JournalEntry | undefined, next: JournalEntry | undefined) {
    const key = [personId, date]
    const original = structuredClone(expected)
    return transaction(this.open, ['journals'], 'readwrite', async tx => {
      const store = tx.objectStore('journals')
      const current = await request(store.get(key)) as JournalEntry | undefined
      if (!same(current, original)) {
        throw new Error('This journal entry changed. Reopen it to review the latest entry.')
      }
      if (next) await request(store.put(next))
      else await request(store.delete(key))
    })
  }
}
