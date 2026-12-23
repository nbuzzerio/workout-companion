import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest'
import { restoreNewDatabase, validateRecoveryExport } from '../scripts/recover-workout.mjs'
import { openDatabase, request, syncStores } from './database'
import { localPersonId, weeklyAverages } from './journal'
import { JournalStore } from './journal-store'
import { SessionStore } from './storage'
import { SyncStore } from './sync-store'
import { createSession, demoPlan } from './workouts'

const monday = '2026-11-23'
const tuesday = '2026-11-24'
const alex = { id: '3e697c79-85d5-4502-b352-ec36bfab4bb8', displayName: 'Alex', archived: false, serverVersion: '1' }
const sam = { ...alex, id: '5018b9cf-6629-4bf1-9773-43551037b85e', displayName: 'Sam' }
function device() {
  const name = crypto.randomUUID()
  const open = () => openDatabase(name)
  return { name, open, store: new JournalStore(open), workouts: new SessionStore(open), sync: new SyncStore(open) }
}

test('journal create, edit and delete persist for just one person and day, independent of workouts and sync', async () => {
  const { open, store, workouts, sync } = device()
  await sync.cacheDirectory([alex, sam], [])
  await workouts.ensurePlan(demoPlan)
  await workouts.complete(createSession(demoPlan, monday))
  const before = await sync.view()
  const observations = { notes: 'Rested well.\nEasy walk.', energy: 4, sleepQuality: 5, soreness: 1, mobility: 3 }
  await store.save(alex.id, tuesday, observations)
  const restarted = new JournalStore(open)
  const rest = (await restarted.day(alex.id, tuesday)).entry!
  expect(rest).toMatchObject({ personId: alex.id, date: tuesday, ...observations })
  expect((await restarted.day(sam.id, tuesday)).entry).toBeUndefined()
  expect((await restarted.day(alex.id, monday)).entry).toBeUndefined()
  await restarted.save(sam.id, tuesday, { energy: 2 })
  await restarted.save(alex.id, monday, { notes: 'After strength' })
  await restarted.save(localPersonId, tuesday, { mobility: 1 })
  await restarted.save(alex.id, tuesday, { soreness: 2 }, rest)
  const edited = (await store.day(alex.id, tuesday)).entry!
  expect(edited.soreness).toBe(2)
  expect(edited.notes).toBeUndefined()
  expect(edited.energy).toBeUndefined()
  await store.remove(edited)
  expect((await restarted.day(alex.id, tuesday)).entry).toBeUndefined()
  expect((await restarted.day(sam.id, tuesday)).entry).toMatchObject({ energy: 2 })
  expect((await restarted.day(alex.id, monday)).entry).toMatchObject({ notes: 'After strength' })
  expect((await restarted.day(localPersonId, tuesday)).entry).toMatchObject({ mobility: 1 })
  expect(await sync.view()).toEqual(before)
})

test('stale edits, stale deletions and invalid observations cannot replace a journal entry', async () => {
  const { store } = device()
  const person = localPersonId
  const fields = { energy: 2 }
  const writes = await Promise.allSettled([store.save(person, tuesday, fields), store.save(person, tuesday, fields)])
  expect(writes.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(writes.find(result => result.status === 'rejected')?.reason.message).toContain('changed')
  const original = (await store.day(person, tuesday)).entry!
  await store.save(person, tuesday, { energy: 5 }, original)
  await expect(store.save(person, tuesday, fields, original)).rejects.toThrow('changed')
  await expect(store.remove(original)).rejects.toThrow('changed')
  const edited = (await store.day(person, tuesday)).entry!
  for (const bad of [{ soreness: 0 }, { mobility: 6 }, { energy: 2.5 }, { notes: '  ' }]) {
    await expect(store.save(person, tuesday, bad, edited)).rejects.toThrow()
  }
  await expect(store.save(person, '2026-02-30', fields)).rejects.toThrow()
  expect((await store.day(person, tuesday)).entry).toEqual(edited)
  await store.remove(edited)
  await expect(store.save(person, tuesday, fields, edited)).rejects.toThrow('changed')
  await store.save(person, tuesday, fields)
  await expect(store.remove(original)).rejects.toThrow('changed')
})

test('quick observations append atomically to the selected day and retain notes, ratings and workout history', async () => {
  const { open, store, workouts, sync } = device()
  await sync.cacheDirectory([alex, sam], [])
  await workouts.ensurePlan(demoPlan)
  await workouts.complete(createSession(demoPlan, monday))
  const before = await sync.view()
  await store.save(alex.id, monday, { notes: 'First set.\nSecond set.', energy: 4, soreness: 2 })
  const original = (await store.day(alex.id, monday)).entry!
  const otherTab = new JournalStore(open)
  await Promise.all([store.addNote(alex.id, monday, '  Good pace. '), otherTab.addNote(alex.id, monday, 'Last set.')])
  const updated = (await store.day(alex.id, monday)).entry!
  expect(updated.notes?.split('\n').slice(0, 2)).toEqual(['First set.', 'Second set.'])
  expect(updated.notes?.split('\n').slice(2).sort()).toEqual(['Good pace.', 'Last set.'])
  expect(updated).toMatchObject({ energy: 4, soreness: 2 })
  expect(updated.revision).not.toBe(original.revision)
  await expect(store.save(alex.id, monday, { notes: 'Stale editor' }, original)).rejects.toThrow('changed')
  await expect(store.addNote(alex.id, monday, '  ')).rejects.toThrow('Enter a quick note')
  expect((await store.day(sam.id, monday)).entry).toBeUndefined()
  expect(await store.addNote(alex.id, tuesday, 'Rest day.')).toMatchObject({ personId: alex.id, date: tuesday, notes: 'Rest day.' })
  expect((await store.day(alex.id, monday)).entry).toEqual(updated)
  expect(await sync.view()).toEqual(before)
})

test('the v2 upgrade retains device identity, binding, pending work and history', async () => {
  const { name, store, sync } = device()
  const settings = { id: 'settings', deviceId: crypto.randomUUID(), enabled: true, phase: 'ready', spaceId: crypto.randomUUID(), cursor: 'page-7', commonCursor: 'people-2', failures: 0, nextRetry: 0 }
  const session = { ...createSession(demoPlan, monday), status: 'completed', revision: 7 }
  const pending = { id: crypto.randomUUID(), key: 'plan:' + demoPlan.id, kind: 'plan', recordId: demoPlan.id, value: demoPlan, people: [] }
  const v2 = indexedDB.open(name, 2)
  v2.onupgradeneeded = () => {
    const db = v2.result
    for (const name of ['plans', 'sessions', ...syncStores]) db.createObjectStore(name, { keyPath: 'id' })
    const tx = v2.transaction!
    tx.objectStore('syncSettings').add(settings)
    tx.objectStore('syncOutbox').add(pending)
    tx.objectStore('plans').add(demoPlan)
    tx.objectStore('sessions').add(session)
    tx.objectStore('syncPeople').add(alex)
  }
  const legacy = await request(v2)
  legacy.close()
  expect(await store.day(alex.id, tuesday)).toMatchObject({ people: [alex], entry: undefined, linked: false, targets: [] })
  await store.save(alex.id, tuesday, { sleepQuality: 4 })
  expect(await sync.view()).toMatchObject({ settings, pending: [pending], plans: [demoPlan], sessions: [session], people: [alex] })
})

test('supervised recovery round-trips journal owners, days and ratings and still accepts older backups', async () => {
  const { store, sync } = device()
  await sync.cacheDirectory([alex], [])
  await store.save(alex.id, tuesday, { energy: 3, notes: 'Morning walk' })
  await store.save(localPersonId, tuesday, { mobility: 4 })
  const backup = await sync.export()
  expect(validateRecoveryExport(backup)).toMatchObject({ journals: 2, missingPeople: [] })
  expect(validateRecoveryExport({ ...backup, journals: undefined }).journals).toBe(0)
  expect(() => validateRecoveryExport({ ...backup, journals: [...backup.journals!, ...backup.journals!] })).toThrow('Duplicate journal')
  const factory = new IDBFactory()
  await restoreNewDatabase(backup, factory)
  const restored = new JournalStore(() => request(factory.open('workout-companion')))
  for (const person of [alex.id, localPersonId]) {
    expect(await restored.day(person, tuesday)).toEqual(await store.day(person, tuesday))
    expect(await restored.week(person, monday, '2026-11-29')).toEqual(await store.week(person, monday, '2026-11-29'))
  }
})

test('a week includes only this person’s dates and ratings, with jumps over empty weeks across years', async () => {
  const { store } = device()
  const first = '2026-12-28', last = '2027-01-03'
  await store.save(sam.id, last, { sleepQuality: 5 })
  await store.save(sam.id, '2026-12-27', { energy: 5 })
  await store.save(alex.id, '2027-01-24', { notes: 'Next entry' })
  await store.save(alex.id, '2026-12-12', { notes: 'Earlier entry' })
  await store.save(alex.id, first, { notes: 'Monday', energy: 2 })
  await store.save(alex.id, '2026-12-31', { notes: 'Notes only' })
  await store.save(alex.id, last, { energy: 5, soreness: 1 })
  const { entries, earlier, later } = await store.week(alex.id, first, last)
  expect(entries.map(entry => entry.date)).toEqual([last, '2026-12-31', first])
  expect(earlier).toMatchObject({ date: '2026-12-12', notes: 'Earlier entry' })
  expect(later).toBe('2027-01-24')
  expect(weeklyAverages(entries)).toEqual([
    { key: 'energy', label: 'Energy', average: 3.5, count: 2 },
    { key: 'soreness', label: 'Soreness', average: 1, count: 1 },
  ])
  expect(await store.week(localPersonId, first, last)).toEqual({ entries: [], earlier: undefined, later: undefined })
  expect(weeklyAverages([])).toEqual([])
})
