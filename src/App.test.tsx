import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import App from './App'
import { draftKey, getGuide, recordSet, skipSets, startGuidedWorkout, type WorkoutDraft } from './guided-workout'
import { JournalStore } from './journal-store'
import { journalCollection } from './journal'
import { SessionStore } from './storage'
import type { Person, Space } from './sync'
import { SyncStore } from './sync-store'
import { createSession, demoPlan, type Plan, type Session } from './workouts'

beforeEach(() => vi.setSystemTime(new Date(2026, 10, 23, 12)))
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear() })

function memoryStore(plans = [demoPlan]) {
  const store = new SessionStore()
  const rows: Session[] = []
  vi.spyOn(store, 'ensurePlan').mockResolvedValue(undefined)
  vi.spyOn(store, 'plans').mockResolvedValue(plans)
  vi.spyOn(store, 'list').mockImplementation(async date => structuredClone(rows.filter(row => !date || row.date === date)))
  vi.spyOn(store, 'save').mockImplementation(async session => {
    const saved = { ...structuredClone(session), revision: session.revision + 1 }
    const index = rows.findIndex(row => row.id === session.id)
    if (index < 0) rows.push(saved)
    else rows[index] = saved
    return saved
  })
  return store
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => fireEvent.click(button(name))
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const valueOf = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value

async function start() {
  await waitFor(() => expect((button('Start Workout') as HTMLButtonElement).disabled).toBe(false))
  click('Start Workout')
}

const datedPlan: Plan = {
  version: 1, id: 'quick-entry', name: 'Quick entry fixture', workoutDate: '2026-11-23', weekday: 1, demo: false,
  exercises: [
    { id: 'row', name: 'DB row', sets: [
      { kind: 'weight', pounds: 25.5, reps: 8 }, { kind: 'weight', pounds: 30, reps: 6 },
      { kind: 'weight', pounds: 35, reps: 5 },
    ] },
    { id: 'press', name: 'Leg press', sets: [{ kind: 'machine', position: 'P09', reps: 12 }] },
    { id: 'hold', name: 'Plank', sets: [{ kind: 'hold', seconds: 35 }] },
    { id: 'empty', name: 'No target', sets: [] },
  ],
}

test('new dated workouts suggest per-set weight and plate values while confirmation alone logs them', async () => {
  const store = memoryStore([demoPlan, datedPlan])
  const progress = () => screen.getByRole('progressbar', { name: 'Sets recorded or skipped' }).getAttribute('value')
  const recovery = (): WorkoutDraft => JSON.parse(localStorage.getItem(draftKey)!)
  const first = render(<App store={store} />)
  await start()
  // New dated weight and machine sets show editable suggestions. Other dated entries and old sessions still start blank.
  expect(valueOf('DB row set 1 pounds')).toBe('25.5')
  expect(valueOf('DB row set 1 reps')).toBe('8')
  expect(screen.getByText(/Suggested from the plan/)).toBeDefined()
  expect(progress()).toBe('0')
  expect(getGuide(recovery().session).sets.flat().every(step => !step.outcome)).toBe(true)
  expect(recovery().session.exercises.every(exercise => exercise.sets.length === 0)).toBe(true)
  expect(await store.list()).toEqual([])
  first.unmount()
  const second = render(<App store={store} />)
  await waitFor(() => expect((button('Next Set') as HTMLButtonElement).disabled).toBe(false))
  expect(valueOf('DB row set 1 pounds')).toBe('25.5')
  expect(progress()).toBe('0')
  click('Next Set')
  expect(progress()).toBe('1')
  expect(valueOf('DB row set 2 pounds')).toBe('30')
  expect(valueOf('DB row set 2 reps')).toBe('6')

  change('DB row set 2 pounds', '32.5')
  change('DB row set 2 reps', '')
  click('Next Set')
  expect(screen.getByRole('alert').textContent).toContain('whole repetitions')
  click('Previous Set')
  expect(screen.getByText('Recorded result')).toBeDefined()
  expect(progress()).toBe('1')
  expect(getGuide(recovery().session).sets[0][1].outcome).toBeUndefined()
  second.unmount()

  render(<App store={store} />)
  await waitFor(() => expect((button('Next Set') as HTMLButtonElement).disabled).toBe(false))
  click('Next Set')
  expect(valueOf('DB row set 2 pounds')).toBe('32.5')
  expect(valueOf('DB row set 2 reps')).toBe('')
  expect(progress()).toBe('1')
  change('DB row set 2 reps', '7')
  click('Next Set')
  expect(progress()).toBe('2')
  click('Skip Set')
  click('Confirm Skip Set')
  expect(progress()).toBe('3')
  expect(valueOf('Leg press set 1 machine position')).toBe('P09')
  expect(valueOf('Leg press set 1 reps')).toBe('12')
  click('Previous Set')
  expect(screen.queryByText(/Suggested from the plan/)).toBeNull()
  click('Next Exercise')
  expect(progress()).toBe('3')
  click('Next Exercise')
  expect(valueOf('Plank set 1 seconds')).toBe('')
  expect(screen.queryByRole('heading', { name: 'No target' })).toBeNull()
  click('Skip Exercise')
  click('Confirm Skip Exercise')
  click('Finish Workout')
  click('OK')
  await screen.findByText('Saved and completed on this device.')
  const [saved] = await store.list()
  expect(saved.exercises.map(exercise => exercise.sets)).toEqual([
    [{ kind: 'weight', pounds: 25.5, reps: 8 }, { kind: 'weight', pounds: 32.5, reps: 7 }],
    [{ kind: 'machine', position: 'P09', reps: 12 }], [], [],
  ])
  expect(getGuide(saved).sets[0][2].outcome).toEqual({ status: 'skipped' })
})

test('an untouched dated suggestion survives a storage refresh of the open session but starts blank on explicit reopen', async () => {
  const store = memoryStore([demoPlan, datedPlan])
  render(<App store={store} />)
  await start()
  expect(valueOf('DB row set 1 pounds')).toBe('25.5')
  click('Save session')
  click('OK')
  await screen.findByText('Saved on this device.')
  expect(valueOf('DB row set 1 pounds')).toBe('25.5')
  expect(valueOf('DB row set 1 reps')).toBe('8')

  await act(async () => { window.dispatchEvent(new CustomEvent('workout-storage')) })

  expect(valueOf('DB row set 1 pounds')).toBe('25.5')
  expect(valueOf('DB row set 1 reps')).toBe('8')
  expect(screen.getByText(/Suggested from the plan/)).toBeDefined()
  expect(screen.getByRole('progressbar', { name: 'Sets recorded or skipped' }).getAttribute('value')).toBe('0')
  expect(localStorage.getItem(draftKey)).toBeNull()
  const [saved] = await store.list()
  expect(saved.actualsStartEmpty).toBe(true)
  expect(getGuide(saved).sets.flat().every(step => !step.outcome)).toBe(true)
  expect(saved.exercises.every(exercise => exercise.sets.length === 0)).toBe(true)
  click('Back to plan')
  click('Resume Workout')
  expect(valueOf('DB row set 1 pounds')).toBe('')
  expect(valueOf('DB row set 1 reps')).toBe('')
  click('Next Set')
  expect(screen.getByRole('alert').textContent).toContain('whole repetitions')
})

async function refreshStorage() {
  await act(async () => { window.dispatchEvent(new CustomEvent('workout-storage', { detail: { type: 'refresh' } })) })
}

test('opening dated history after reload keeps untouched entries blank and previously recorded values intact', async () => {
  const store = memoryStore([demoPlan, datedPlan])
  const first = render(<App store={store} />)
  await start()
  change('DB row set 1 pounds', '26')
  click('Next Set')
  click('Save session')
  click('OK')
  await screen.findByText('Saved on this device.')
  expect(valueOf('DB row set 2 pounds')).toBe('30')
  first.unmount()

  render(<App store={store} />)
  fireEvent.click(await screen.findByRole('button', { name: /2026-11-23.*active/ }))
  await refreshStorage()
  expect(valueOf('DB row set 2 pounds')).toBe('')
  expect(valueOf('DB row set 2 reps')).toBe('')
  expect(screen.queryByText(/Suggested from the plan/)).toBeNull()
  click('Previous Set')
  expect(valueOf('DB row set 1 pounds')).toBe('26')
  expect(valueOf('DB row set 1 reps')).toBe('8')
  click('Next Set')
  expect(valueOf('DB row set 2 pounds')).toBe('')
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe('1')
})

test('repeated refreshes follow saved progress, results and skips while leaving a dirty dated draft alone', async () => {
  const store = memoryStore([demoPlan, datedPlan])
  render(<App store={store} />)
  await start()
  click('Save session')
  click('OK')
  await screen.findByText('Saved on this device.')
  const [initial] = await store.list()
  expect(initial).not.toHaveProperty('suggestDatedActuals')

  // Another device recorded the first set and skipped the second.
  const remote = await store.save(skipSets(recordSet(initial, { kind: 'weight', pounds: 23, reps: 9 }, true), 'set', 'Rest'))
  await refreshStorage()
  await refreshStorage()
  expect(valueOf('DB row set 3 pounds')).toBe('35')
  expect(valueOf('DB row set 3 reps')).toBe('5')
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe('2')
  expect(localStorage.getItem(draftKey)).toBeNull()
  click('Previous Set')
  expect(screen.getByText('Rest')).toBeDefined()
  change('DB row set 2 pounds', '31')
  click('Save session')
  click('OK')
  await screen.findByText('Saved on this device.')
  await refreshStorage()
  expect(valueOf('DB row set 2 pounds')).toBe('31')
  expect(getGuide((await store.list())[0]).sets[0][1].outcome).toEqual(getGuide(remote).sets[0][1].outcome)
  click('Previous Set')
  expect(valueOf('DB row set 1 pounds')).toBe('23')
  expect(valueOf('DB row set 1 reps')).toBe('9')
  click('Next Set')
  click('Next Set')
  change('DB row set 3 pounds', '37.5')
  change('DB row set 3 reps', '')
  const draft = localStorage.getItem(draftKey)
  await refreshStorage()
  await refreshStorage()
  expect(localStorage.getItem(draftKey)).toBe(draft)
  expect(valueOf('DB row set 3 pounds')).toBe('37.5')
  expect(valueOf('DB row set 3 reps')).toBe('')
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe('2')
  expect(getGuide((await store.list())[0]).sets).toEqual(getGuide(remote).sets)
})

test('checkpoint and reload keep parked edits local, and only confirmed actuals reach saved history', async () => {
  const store = memoryStore([demoPlan, datedPlan])
  const first = render(<App store={store} />)
  await start()
  click('Next Set')
  change('DB row set 2 pounds', '32')
  change('DB row set 2 reps', '')
  click('Previous Set')
  click('Save session')
  click('OK')
  await screen.findByText('Saved on this device.')
  await refreshStorage()
  const [saved] = await store.list()
  expect(saved.exercises[0].sets).toEqual([{ kind: 'weight', pounds: 25.5, reps: 8 }])
  expect(saved).not.toHaveProperty('parkedFields')
  expect(getGuide(saved).sets[0][1].outcome).toBeUndefined()
  first.unmount()
  render(<App store={store} />)
  await waitFor(() => expect((button('Next Set') as HTMLButtonElement).disabled).toBe(false))
  click('Next Set')
  expect(valueOf('DB row set 2 pounds')).toBe('32')
  expect(valueOf('DB row set 2 reps')).toBe('')
  change('DB row set 2 reps', '7')
  click('Save session')
  const dialog = screen.getByRole('dialog', { name: /Record 32 lb × 7/ })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(await store.list()).toEqual([saved])
  click('Save session')
  click('OK')
  await screen.findByText('Saved on this device.')
  await refreshStorage()
  expect(valueOf('DB row set 2 pounds')).toBe('32')
  expect(screen.getByText('Recorded result')).toBeDefined()
  expect(localStorage.getItem(draftKey)).toBeNull()
  click('Next Set')
  expect(valueOf('DB row set 3 pounds')).toBe('35')
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe('2')
})

test.each([
  { change: 'rescheduled', weekday: 5, legacyDay: 'Fri' },
  { change: 'deleted', weekday: undefined, legacyDay: 'Wed' },
] as const)('re-exports the original scheduled day after a plan is $change', async ({ weekday, legacyDay }) => {
  const plan: Plan = { ...demoPlan, id: 'sample-plan', exercises: demoPlan.exercises.slice(0, 1) }
  const store = memoryStore([demoPlan, plan])
  const session = startGuidedWorkout(plan, '2026-11-18')
  const saved = await store.complete(skipSets(session, 'exercise', ''))
  const legacy = await store.complete(createSession(plan, '2026-11-25'))

  function expectDay(day: string) {
    click('Export to Google Sheets')
    const preview = within(screen.getByRole('region', { name: 'Google Sheets preview' }))
    expect(preview.getAllByRole('cell')[2].textContent).toBe(day)
  }

  const first = render(<App store={store} />)
  await waitFor(() => expect((button('Start Workout') as HTMLButtonElement).disabled).toBe(false))
  change('Workout date', saved.date)
  click(/2026-11-18.*completed/)
  expectDay('Mon')
  first.unmount()

  vi.mocked(store.plans).mockResolvedValue(weekday === undefined ? [demoPlan] : [demoPlan, { ...plan, weekday }])
  render(<App store={store} />)
  await waitFor(() => expect((button('Start Workout') as HTMLButtonElement).disabled).toBe(false))
  change('Workout date', saved.date)
  click(/2026-11-18.*completed/)
  expectDay('Mon')
  click('Back to plan')
  change('Workout date', legacy.date)
  click(/2026-11-25.*completed/)
  expectDay(legacyDay)
  expect(await store.list()).toEqual([saved, legacy])
})

test('a single set guides navigation, reload, skips and a read-only summary without double logging', async () => {
  const store = memoryStore()
  const first = render(<App store={store} />)
  await start()
  expect(screen.getByText('Exercise 1 of 3')).toBeDefined()
  expect(screen.getByText('Set 1 of 4')).toBeDefined()
  expect(within(screen.getByRole('group', { name: 'Actual performance' })).getAllByRole('textbox')).toHaveLength(2)
  expect(valueOf('DB Deadlift set 1 pounds')).toBe('46')
  expect(screen.queryByLabelText('DB Deadlift set 2 pounds')).toBeNull()
  expect(screen.queryByText('Leg Extension')).toBeNull()
  change('DB Deadlift set 1 pounds', '51.5')
  change('DB Deadlift set 1 reps', '9')
  click('Next Set')
  expect(screen.getByText('Set 2 of 4')).toBeDefined()
  click('Previous Set')
  expect(valueOf('DB Deadlift set 1 pounds')).toBe('51.5')
  expect(screen.getByText('46 lb × 10')).toBeDefined()
  change('DB Deadlift set 1 reps', '8')
  click('Next Set')
  click('Skip Set')
  change('Reason for skipping (optional)', 'Short on time')
  click('Confirm Skip Set')
  expect(screen.getByText('Set 3 of 4')).toBeDefined()
  click('Previous Set')
  expect(screen.getByText('Short on time')).toBeDefined()
  click('Next Set')
  expect(screen.getByText('Set 3 of 4')).toBeDefined()
  first.unmount()
  render(<App store={store} />)
  await screen.findByText(/Recovered draft/)
  expect(screen.getByText('Set 3 of 4')).toBeDefined()
  click('Skip Exercise')
  change('Reason for skipping (optional)', 'Training time')
  click('Confirm Skip Exercise')
  expect(screen.getByText('Exercise 2 of 3')).toBeDefined()
  expect(valueOf('Leg Extension set 1 machine position')).toBe('P9')
  change('Leg Extension set 1 machine position', 'P12')
  click('Next Set')
  click('Next Exercise')
  click('Skip Exercise')
  click('Confirm Skip Exercise')
  expect(screen.getByRole('heading', { name: 'Review workout' })).toBeDefined()
  expect(screen.getByText('Short on time')).toBeDefined()
  expect(screen.getAllByText('Training time')).toHaveLength(2)
  expect(screen.getByText('51.5 lb × 8')).toBeDefined()
  click('Finish Workout')
  click('OK')
  await screen.findByText('Saved and completed on this device.')
  expect(screen.getByRole('heading', { name: 'Workout finished' })).toBeDefined()
  expect(screen.queryByRole('textbox', { name: 'Leg Extension set 1 machine position' })).toBeNull()
  const [saved, ...others] = await store.list()
  expect(others).toHaveLength(0)
  expect(saved.demo).toBe(true)
  expect(saved.status).toBe('completed')
  expect(saved.exercises.map(exercise => exercise.sets)).toEqual([
    [{ kind: 'weight', pounds: 51.5, reps: 8 }],
    [{ kind: 'machine', position: 'P12', reps: 12 }, { kind: 'machine', position: 'P10', reps: 10 }],
    [],
  ])
  expect(localStorage.getItem(draftKey)).toBeNull()
})

test('the guided fields support bodyweight and time per side, bands, and multiline freeform values', async () => {
  const plan: Plan = { ...demoPlan, id: 'synthetic-mixed', name: 'Mixed plan', weekday: 2, exercises: [
    { id: 'lunge', name: 'Lunge', sets: [], prescription: [{ kind: 'bodyweight', reps: 8, perSide: true }] },
    { id: 'pull', name: 'Band pull', sets: [], prescription: [{ kind: 'band', resistance: 'medium', reps: 12 }] },
    { id: 'plank', name: 'Side plank', sets: [{ kind: 'hold', seconds: 30, perSide: true }] },
    { id: 'flow', name: 'Cooldown', sets: [], prescription: [{ kind: 'freeform', value: '2 easy rounds' }] },
  ] }
  const store = memoryStore([demoPlan, plan])
  render(<App store={store} />)
  fireEvent.change(await screen.findByLabelText('Saved plan'), { target: { value: plan.id } })
  await start()
  expect(screen.getByText('Bodyweight × 8 per side')).toBeDefined()
  change('Lunge set 1 reps per side', '9')
  click('Next Exercise')
  expect(valueOf('Band pull set 1 resistance')).toBe('medium')
  change('Band pull set 1 resistance', 'light')
  click('Next Exercise')
  expect(valueOf('Side plank set 1 seconds per side')).toBe('30')
  change('Side plank set 1 seconds per side', '42,5')
  click('Next Exercise')
  change('Cooldown set 1 performance', '1 easy round\nwith breathing')
  click('Review Workout')
  expect(screen.getByText('Bodyweight × 9 per side')).toBeDefined()
  expect(screen.getByText('light band × 12')).toBeDefined()
  expect(screen.getByText('42.5 sec per side')).toBeDefined()
  expect(screen.getByText('1 easy round with breathing')).toBeDefined()
})

test('save requires confirmation, reports a denied write, and can reopen the same cursor', async () => {
  const store = memoryStore()
  vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('denied'))
  const first = render(<App store={store} />)
  await start()
  click('Next Set')
  change('DB Deadlift set 2 pounds', '57')
  click('Save session')
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Save this session on this device?' })).getByRole('button', { name: 'Cancel' }))
  expect(store.save).not.toHaveBeenCalled()
  click('Save session')
  click('OK')
  await screen.findByText('Save failed: denied')
  expect(valueOf('DB Deadlift set 2 pounds')).toBe('57')
  click('Save session')
  click('OK')
  await screen.findByText('Saved on this device.')
  first.unmount()
  render(<App store={store} />)
  await waitFor(() => expect((button('Resume Workout') as HTMLButtonElement).disabled).toBe(false))
  click('Resume Workout')
  expect(valueOf('DB Deadlift set 2 pounds')).toBe('57')
  expect(screen.getByText('55 lb × 10')).toBeDefined()
})

test('a failed quick note save keeps the observation and the unrecorded set available for retry', async () => {
  const savedNote = { version: 1 as const, revision: crypto.randomUUID(), personId: 'local', date: '2026-11-23', notes: 'Felt steady.' }
  vi.spyOn(JournalStore.prototype, 'day').mockResolvedValue({ entry: undefined, people: [], targets: [], spaceId: undefined, spaceName: undefined, linked: false, scope: undefined, deleted: false })
  const save = vi.spyOn(JournalStore.prototype, 'addNote').mockRejectedValueOnce(new Error('Journal storage unavailable'))
    .mockResolvedValueOnce(savedNote)
  render(<App store={memoryStore()} />)
  await start()
  change('DB Deadlift set 1 reps', '9')
  const before = localStorage.getItem(draftKey)
  click('Quick note')
  change('Quick observation', savedNote.notes)
  await waitFor(() => expect((button('Save note') as HTMLButtonElement).disabled).toBe(false))
  click('Save note')
  await screen.findByText('Journal storage unavailable')
  expect(valueOf('Quick observation')).toBe(savedNote.notes)
  click('Save note')
  await screen.findByText('Quick note saved.')
  expect(save.mock.calls).toEqual(Array(2).fill(['local', '2026-11-23', 'Felt steady.', undefined]))
  expect(valueOf('DB Deadlift set 1 reps')).toBe('9')
  expect(localStorage.getItem(draftKey)).toBe(before)
})

test.each(['full editor', 'quick note'] as const)('enrollment leaves the open private %s local until adoption', async control => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  const store = memoryStore()
  const sync = new SyncStore(store.open)
  const journal = new JournalStore(store.open)
  const person: Person = { id: crypto.randomUUID(), displayName: 'Synthetic Person', archived: false, serverVersion: '1' }
  const space: Space = { id: crypto.randomUUID(), name: 'Synthetic Space', kind: 'personal', archived: false, serverVersion: '1' }
  const principalId = crypto.randomUUID()
  await sync.cacheDirectory([person], [space])
  await sync.patch({ phase: 'ready', spaceId: space.id, principalId })
  render(<App store={store} />)
  await screen.findByRole('option', { name: person.displayName })
  change('Journal person', person.id)
  await screen.findByRole('button', { name: 'Add entry' })
  const note = 'Private when I started typing.'
  if (control === 'full editor') {
    click('Add entry')
    expect(screen.getByRole('dialog', { name: 'Daily journal' }).textContent).toContain('This entry stays on this device.')
    change('Journal notes', note)
  } else {
    click('Quick note')
    change('Quick observation', note)
  }

  await act(async () => {
    await sync.patch({ observedPolicy: {
      name: 'Workout Companion', space: 'personal', spaceId: space.id, principalId,
      minReader: 2, minWriter: 2, revision: 2, collections: [journalCollection],
    } })
  })
  await screen.findByText('Personal Space journal. Saved changes sync across signed-in devices.')
  click(control === 'full editor' ? 'Save entry' : 'Save note')
  await screen.findByText(note)
  expect(await journal.day(person.id, '2026-11-23')).toMatchObject({ entry: { notes: note }, linked: false, targets: [person] })
  expect(await sync.summary()).toMatchObject({ pending: 0 })
  click('Adopt local entry')
  const confirm = screen.getByRole('dialog')
  expect(confirm.textContent).toContain(`${person.displayName} (${person.id}) in the personal Space ${space.name}`)
  fireEvent.click(within(confirm).getByRole('button', { name: 'OK' }))
  await screen.findByText(/Entry adopted/)
  expect(await sync.summary()).toMatchObject({ pending: 1 })
})

test('the first expired-session response from Refresh People and Spaces makes a new named entry private', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  vi.stubGlobal('navigator', {
    onLine: true,
    locks: { request: async (_name: string, _options: LockOptions, run: () => unknown) => run() },
  })
  const store = memoryStore()
  const sync = new SyncStore(store.open)
  const person: Person = { id: crypto.randomUUID(), displayName: 'Synthetic Person', archived: false, serverVersion: '1' }
  const space: Space = { id: crypto.randomUUID(), name: 'Synthetic Space', kind: 'personal', archived: false, serverVersion: '1' }
  const principalId = crypto.randomUUID()
  await sync.cacheDirectory([person], [space])
  await sync.patch({ phase: 'ready', paused: true, spaceId: space.id, principalId, observedPolicy: {
    name: 'Workout Companion', space: 'personal', spaceId: space.id, principalId,
    minReader: 2, minWriter: 2, revision: 2, collections: [journalCollection],
  } })
  const fetchApi = vi.fn(async (path: string) => {
    if (path === '/api/v1/auth/session') return Response.json({ principalId, csrfToken: 'synthetic-csrf', expiresAt: Date.now() + 360000 })
    expect(path).toBe('/api/v1/people?limit=100')
    return Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 })
  })
  vi.stubGlobal('fetch', fetchApi)

  render(<App store={store} />)
  await screen.findByRole('option', { name: person.displayName })
  change('Journal person', person.id)
  await screen.findByText('Personal Space journal. Saved changes sync across signed-in devices.')
  fireEvent.click(screen.getByText('Advanced sync settings'))
  const refresh = await screen.findByRole('button', { name: 'Refresh People and Spaces' })
  await waitFor(() => expect((refresh as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(refresh)
  await screen.findByText('Sign in required')
  expect(fetchApi.mock.calls).toEqual([['/api/v1/auth/session', expect.anything()], ['/api/v1/people?limit=100', expect.anything()]])
  expect(await sync.settings()).toMatchObject({ principalId, signInRequired: true })

  await screen.findByText('Journal saved on this device. Existing entries need adoption to sync.')
  click('Add entry')
  const editor = screen.getByRole('dialog', { name: 'Daily journal' })
  expect(editor.textContent).toContain('This entry stays on this device.')
  change('Journal notes', 'Private after refreshing People and Spaces.')
  click('Save entry')
  await screen.findByText('Private after refreshing People and Spaces.')
  expect(await sync.summary()).toMatchObject({ pending: 0 })
})

test('a partially typed machine position survives reload and blocks recording until valid', async () => {
  const store = memoryStore()
  const first = render(<App store={store} />)
  await start()
  click('Skip Exercise')
  click('Confirm Skip Exercise')
  change('Leg Extension set 1 machine position', 'P')
  first.unmount()
  render(<App store={store} />)
  await waitFor(() => expect((button('Next Set') as HTMLButtonElement).disabled).toBe(false))
  expect(valueOf('Leg Extension set 1 machine position')).toBe('P')
  click('Next Set')
  expect(screen.getByRole('alert').textContent).toContain('Enter a machine position')
  expect(await store.list()).toEqual([])
  change('Leg Extension set 1 machine position', 'P12')
  click('Next Set')
  expect(valueOf('Leg Extension set 2 machine position')).toBe('P10')
})

test('the original recovery format and saved actuals reopen with demo history isolated', async () => {
  const store = memoryStore()
  const prior = createSession(demoPlan, '2026-11-01')
  prior.status = 'completed'
  prior.exercises[0].sets[0] = { kind: 'weight', pounds: 99, reps: 3 }
  await store.save(prior)
  const real = { ...prior, id: 'synthetic-real', demo: false, date: '2026-11-02' }
  await store.save(real)
  const draft = createSession(demoPlan, '2026-11-09')
  draft.exercises[0].sets[0] = { kind: 'weight', pounds: 57, reps: 9 }
  localStorage.setItem(draftKey, JSON.stringify(draft))
  render(<App store={store} />)
  const progression = await screen.findByLabelText('Recent performance for DB Deadlift')
  expect(progression.textContent).toContain('Last recorded set 1 · 99 lb × 3 · 2026-11-01')
  expect(valueOf('DB Deadlift set 1 pounds')).toBe('57')
  expect(screen.queryByText('2026-11-02', { exact: true })).toBeNull()
  expect(await store.list(draft.date)).toEqual([])
})

test('a save committed before draft cleanup reopens the same completed workout', async () => {
  const store = memoryStore()
  const first = render(<App store={store} />)
  await start()
  for (let i = 0; i < 3; i++) {
    click('Skip Exercise')
    click('Confirm Skip Exercise')
  }
  const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw new Error('denied') })
  click('Finish Workout')
  click('OK')
  await screen.findByText('Saved and completed on this device.')
  expect(localStorage.getItem(draftKey)).toBeTruthy()
  remove.mockRestore()
  first.unmount()
  render(<App store={store} />)
  await screen.findByText('Reopened saved workout.')
  expect(screen.getByRole('heading', { name: 'Workout finished' })).toBeDefined()
  expect((await store.list()).length).toBe(1)
  expect(localStorage.getItem(draftKey)).toBeNull()
})

test('discard cancellation keeps edits open when draft storage is denied', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
  render(<App store={memoryStore()} />)
  await start()
  expect(screen.getByRole('alert').textContent).toContain('Draft storage failed')
  expect(screen.getByRole('status').textContent).toBe('Unsaved changes')
  click('Discard unsaved changes')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
  expect(valueOf('DB Deadlift set 1 pounds')).toBe('46')
})

test('retry rereads a transiently inaccessible draft and retains malformed recovery data', async () => {
  const store = memoryStore()
  const first = render(<App store={store} />)
  await start()
  change('DB Deadlift set 1 pounds', '57')
  first.unmount()
  const raw = localStorage.getItem(draftKey)!
  localStorage.setItem(draftKey, '{broken')
  render(<App store={store} />)
  await screen.findByText(/Draft recovery unavailable/)
  expect((button('Start Workout') as HTMLButtonElement).disabled).toBe(true)
  expect(localStorage.getItem(draftKey)).toBe('{broken')
  localStorage.setItem(draftKey, raw)
  await waitFor(() => expect((button('Retry storage / refresh history') as HTMLButtonElement).disabled).toBe(false))
  click('Retry storage / refresh history')
  await screen.findByText(/Recovered draft/)
  expect(valueOf('DB Deadlift set 1 pounds')).toBe('57')
  expect(localStorage.getItem(draftKey)).toBe(raw)
})
