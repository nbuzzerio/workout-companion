import 'fake-indexeddb/auto'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import App from './App'
import { draftKey, startGuidedWorkout } from './guided-workout'
import { openDatabase, SessionStore } from './storage'
import { reviewPlanMove } from './plan-move'
import { type Snapshot } from './sync'
import { exceedsSyncRecordByteLimit, SyncStore, syncRecordByteLimit } from './sync-store'
import { formatWeekRange, moveDate, reviewWeekReuse } from './weekly-planning'
import { createSession, demoPlan, isStandardPerformance, plannedSets, type Performance, type Plan } from './workouts'

afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear() })

const monday = '2026-11-23'
const tuesday = '2026-11-24'
const friday = '2026-11-27'
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const click = (name: string) => fireEvent.click(button(name))
const calendar = () => screen.getByRole('navigation', { name: 'Workout calendar' })
const tile = (date: string) => calendar().querySelector(`time[datetime="${date}"]`)!.closest('button')!
const dateField = () => screen.getByLabelText<HTMLInputElement>('Workout date')
const setField = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const destinationMonday = '2026-11-30'
const destinationLabel = 'Destination week (pick any day)'
const weekRange = (monday: string) => formatWeekRange(monday, moveDate(monday, 6)!)
const normalizedRange = (monday: string) => weekRange(monday).replace(/\s+/gu, ' ')

function storeForWeek() {
  vi.setSystemTime(new Date(2026, 10, 24, 12))
  const name = `weekly-${crypto.randomUUID()}`
  return new SessionStore(() => openDatabase(name))
}

test('cancels or moves the entire one-time plan and keeps its former override off the calendar on reload', async () => {
  const store = storeForWeek()
  await store.ensurePlan(demoPlan)
  const plan = await store.schedulePlan({
    ...demoPlan, id: 'sheets-2026-11-23-1', name: 'Monday technique', workoutDate: monday, demo: false,
    exercises: [{ ...demoPlan.exercises[0], coachNotes: 'Pause at the bottom', musclesSource: 'glutes:high',
      progressionId: 'shared-hinge', prescription: [{ kind: 'bodyweight', reps: 9, perSide: true }] }, demoPlan.exercises[1]],
  })
  const sync = new SyncStore(store.open)
  const pending = (await sync.view()).pending
  const first = render(<App store={store} />)
  await waitFor(() => expect(tile(monday).disabled).toBe(false))
  setField('Workout date', monday)
  click('Move or swap workout')
  setField('Destination date', tuesday)
  expect(screen.getByText(/Only the listed recurring dates are skipped/)).toBeDefined()
  click('Cancel')
  expect(dateField().value).toBe(monday)
  expect((await sync.view()).pending).toEqual(pending)
  expect(await store.plans()).toEqual([demoPlan, plan])

  click('Move or swap workout')
  setField('Destination date', tuesday)
  click('Move this occurrence')
  await screen.findByText('Workout plan moved on this device.')
  expect(dateField().value).toBe(tuesday)
  expect(tile(monday).textContent).toContain('Rest day')
  expect(tile(tuesday).textContent).toContain('Monday technique')
  expect(await store.plans()).toEqual([{ ...demoPlan, excludedDates: [monday] }, { ...plan, workoutDate: tuesday }])
  expect(await store.list()).toEqual([])

  first.unmount()
  render(<App store={store} />)
  await waitFor(() => expect(tile(tuesday).textContent).toContain('Monday technique'))
  click('Edit this date')
  expect(screen.getByText('Pause at the bottom')).toBeDefined()
  click('Cancel')
  setField('Workout date', monday)
  setField('Workout weekday', '1')
  expect(screen.queryByRole('button', { name: 'Start Workout' })).toBeNull()
  click('Import from Google Sheets')
  setField('Paste Google Sheets cells', 'CURRENT WEEK\t\tMon\tReplacement hinge\t40 lbx8\t\t\t\t\t')
  click('Preview import')
  click('Review and edit exercises')
  click('Confirm import')
  await screen.findByText('Replacement hinge')
  expect((await store.plans()).find(row => row.id === plan.id)).toEqual({ ...plan, workoutDate: tuesday })
  expect((await store.plans()).find(row => row.workoutDate === monday)?.id).not.toBe(plan.id)

  setField('Workout date', destinationMonday)
  expect(screen.getByRole('heading', { name: demoPlan.name })).toBeDefined()
})

test('moving a Wednesday workout off Thursday leaves the Wednesday series and its pending edits untouched', async () => {
  const store = storeForWeek()
  const series: Plan = { ...demoPlan, weekday: 3, id: 'wed', name: 'Weekly Wednesday' }
  await store.ensurePlan(series)
  const dated = await store.saveImportedPlan({ ...series, id: 'wed-on-thu', workoutDate: '2026-11-26' })
  const sync = new SyncStore(store.open)
  const pending = async () => (await sync.view()).pending.filter(row => row.recordId === series.id)
  const before = await pending()
  const preview = reviewPlanMove(dated.id, dated.workoutDate!, friday, await store.plans(), [])
  if (!('review' in preview)) throw new Error('Expected a move.')
  expect(preview.review.exclusions).toEqual([])
  await store.movePlan(preview.review)
  expect(await pending()).toEqual(before)
  expect(await store.plans()).toContainEqual(series)
})

test('requires an explicit one-occurrence swap and leaves both weekly series available the following week', async () => {
  const store = storeForWeek()
  await store.ensurePlan(demoPlan)
  const recurring = { ...demoPlan, id: 'tuesday-series', weekday: 2, name: 'Tuesday strength', demo: false,
    exercises: [{ ...demoPlan.exercises[0], coachNotes: 'Smooth lowering' }] } satisfies Plan
  await store.ensurePlan(recurring)
  render(<App store={store} />)
  await waitFor(() => expect(tile(tuesday).disabled).toBe(false))
  click('Move or swap workout')
  setField('Destination date', monday)
  expect(screen.getByText(/Tuesday strength moves to Monday/)).toBeDefined()
  expect(screen.getByText(/DEMO Monday moves to Tuesday/)).toBeDefined()
  expect(button('Swap these occurrences').disabled).toBe(false)
  expect(await store.plans()).toEqual([demoPlan, recurring])
  click('Swap these occurrences')
  await screen.findByText('Workout plans swapped on this device.')
  expect(tile(monday).textContent).toContain(recurring.name)
  expect(tile(tuesday).textContent).toContain(demoPlan.name)
  expect(tile(monday).textContent).not.toContain(demoPlan.name)
  expect(tile(tuesday).textContent).not.toContain(recurring.name)
  click('Edit this date')
  expect(screen.getByText('Smooth lowering')).toBeDefined()
  click('Cancel')
  click('Next week')
  expect(tile(destinationMonday).textContent).toContain(demoPlan.name)
  expect(tile('2026-12-01').textContent).toContain(recurring.name)
})

test('names an oversized dated copy in the move preview and leaves both dates unchanged', async () => {
  const store = storeForWeek()
  const exercise = { ...demoPlan.exercises[0], instructions: '' }
  const series = { ...demoPlan, exercises: [exercise, ...demoPlan.exercises.slice(1)] }
  const bytes = new TextEncoder().encode(JSON.stringify(series)).length
  exercise.instructions = 'a'.repeat(syncRecordByteLimit - bytes - 40)
  expect(exceedsSyncRecordByteLimit({ ...series, excludedDates: [monday] })).toBe(false)
  expect(exceedsSyncRecordByteLimit({ ...series, id: crypto.randomUUID(), workoutDate: friday })).toBe(true)
  // Pre-existing plan from before the completion size check.
  await store.ensurePlan(series)
  const sync = new SyncStore(store.open)
  render(<App store={store} />)
  await waitFor(() => expect(tile(monday).disabled).toBe(false))
  setField('Workout date', monday)
  const pending = (await sync.view()).pending

  click('Move or swap workout')
  setField('Destination date', friday)
  click('Move this occurrence')

  expect((await screen.findByRole('alert')).textContent).toMatch(/DEMO Monday.*2026-11-27.*65,536-byte sync limit/u)
  expect(screen.getByLabelText<HTMLInputElement>('Destination date').value).toBe(friday)
  click('Cancel')
  expect(tile(monday).textContent).toContain('DEMO Monday')
  expect(tile(friday).textContent).toContain('Rest day')
  expect(await store.plans()).toEqual([series])
  expect((await sync.view()).pending).toEqual(pending)
})

test('keeps the recurring editor and its other edits open after an oversized instruction is rejected', async () => {
  const store = storeForWeek()
  const sync = new SyncStore(store.open)
  render(<App store={store} />)
  await waitFor(() => expect(tile(monday).disabled).toBe(false))
  setField('Workout date', monday)
  click('Edit recurring workout')
  const disclosure = screen.getByText('Exercise instructions for DB Deadlift')
  fireEvent.click(disclosure)
  const instructionLabel = 'Exercise Instructions for DB Deadlift'
  const oversized = '\u6f22'.repeat(22_000)
  setField(instructionLabel, oversized)
  setField('Exercise 2 name', 'Slow leg extension')
  const before = await sync.view()

  click('Save workout plan')
  await screen.findByText(/65,536-byte sync limit.*Shorten/u)
  expect(screen.getByLabelText<HTMLTextAreaElement>(instructionLabel).value.length).toBe(oversized.length)
  expect(screen.getByLabelText<HTMLInputElement>('Exercise 2 name').value).toBe('Slow leg extension')
  expect(await sync.view()).toEqual(before)

  setField(instructionLabel, 'Brace before each rep.')
  click('Save workout plan')
  await screen.findByText('Workout plan saved.')
  const [saved] = await store.plans()
  expect(saved.exercises[0].instructions).toBe('Brace before each rep.')
  expect(saved.exercises[1].name).toBe('Slow leg extension')
})

test('refreshes a changed preview and protects started and completed plans', async () => {
  const store = storeForWeek()
  const source = await store.schedulePlan({ ...demoPlan, id: 'source', workoutDate: tuesday, weekday: 2 })
  render(<App store={store} />)
  await waitFor(() => expect(button('Move or swap workout').disabled).toBe(false))
  click('Move or swap workout')
  setField('Destination date', friday)
  expect(button('Confirm move').disabled).toBe(false)
  const target = await act(() => store.schedulePlan({ ...source, id: 'target', name: 'Friday workout', workoutDate: friday, weekday: 5 }))
  await screen.findByText('The plans changed. Review the latest plans to continue.')
  expect(screen.queryByRole('button', { name: 'Confirm swap' })).toBeNull()
  click('Review latest plans')
  expect(button('Confirm swap').disabled).toBe(false)
  const active = await act(() => store.save(createSession(target, friday)))
  await screen.findByText(/A started or completed workout is saved on the destination date/)
  expect(button('Confirm swap').disabled).toBe(true)
  click('Cancel')
  setField('Workout date', friday)
  expect(screen.queryByRole('button', { name: 'Move or swap workout' })).toBeNull()
  await act(() => store.complete(active))
  await screen.findByText(/Training day.*Completed/)
  expect(screen.queryByRole('button', { name: 'Move or swap workout' })).toBeNull()
})

test('chooses the swap partner when several workouts are scheduled and leaves the other plan in place', async () => {
  const store = storeForWeek()
  const source = await store.schedulePlan({ ...demoPlan, id: 'source', workoutDate: tuesday, weekday: 2 })
  const first = await store.schedulePlan({ ...source, id: 'first', name: 'First workout', workoutDate: friday, weekday: 4 })
  const second = await store.schedulePlan({ ...source, id: 'second', name: 'Second workout', workoutDate: friday, weekday: 5 })
  render(<App store={store} />)
  await waitFor(() => expect(button('Move or swap workout').disabled).toBe(false))
  click('Move or swap workout')
  setField('Destination date', friday)
  expect(button('Confirm swap').disabled).toBe(true)
  setField('Workout to swap', second.id)
  expect(screen.getByText(/Second workout moves to Tuesday/)).toBeDefined()
  click('Confirm swap')
  await screen.findByText('Workout plans swapped on this device.')
  expect(await store.plans()).toEqual(expect.arrayContaining([first, { ...second, workoutDate: tuesday }, { ...source, workoutDate: friday }]))
})

test('rechecks exact plans, late sessions and recovered drafts inside confirmation without writing a partial swap', async () => {
  const store = storeForWeek()
  const a = await store.schedulePlan({ ...demoPlan, id: 'one-time-a', workoutDate: tuesday, weekday: 2 })
  const b = await store.schedulePlan({ ...demoPlan, id: 'one-time-b', workoutDate: friday, weekday: 5 })
  const sync = new SyncStore(store.open)
  function review(plans: Plan[]) {
    const result = reviewPlanMove(a.id, tuesday, friday, plans, [])
    if (!('review' in result)) throw new Error('Expected an available swap.')
    return result.review
  }
  const original = review(await store.plans())
  const revised = await store.savePlan(b, b.exercises.slice(0, 1))
  const updated = review(await store.plans())
  const before = (await sync.view()).pending
  await expect(store.movePlan(original)).rejects.toThrow('Review the latest plans')
  const draft = JSON.stringify({ session: startGuidedWorkout(a, tuesday) })
  localStorage.setItem(draftKey, draft)
  await expect(store.movePlan(updated)).rejects.toThrow('A workout draft is open')
  expect(localStorage.getItem(draftKey)).toBe(draft)
  localStorage.removeItem(draftKey)
  expect((await sync.view()).pending).toEqual(before)
  expect(await store.plans()).toEqual([a, revised])

  const results = await Promise.allSettled([store.movePlan(updated), store.movePlan(updated)])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('Review the latest plans') }) })
  expect(await store.plans()).toEqual([{ ...a, workoutDate: friday }, { ...revised, workoutDate: tuesday }])

  const reverse = reviewPlanMove(a.id, friday, tuesday, await store.plans(), [])
  if (!('review' in reverse)) throw new Error('Expected an available swap.')
  const prior = await store.complete(createSession(revised, tuesday))
  const withHistory = await sync.view()
  await expect(store.movePlan(reverse.review)).rejects.toThrow('Review the latest plans')
  expect(await store.list()).toEqual([prior])
  expect((await sync.view()).pending).toEqual(withHistory.pending)
  expect(await store.plans()).toEqual(withHistory.plans)
})

test('keeps the selected date and workout together through date, week and saved plan navigation', async () => {
  const store = storeForWeek()
  const tuesdayPlan: Plan = { ...demoPlan, id: 'tuesday-plan', name: 'Tuesday strength', weekday: 2, demo: false }
  const nextTuesday: Plan = { ...demoPlan, id: 'next-tuesday', name: 'One-time strength', weekday: 1, demo: false, workoutDate: '2026-12-01' }
  await store.ensurePlan(tuesdayPlan)
  await store.saveImportedPlan(nextTuesday)
  const completed = await store.complete(createSession(demoPlan, tuesday))
  const sync = new SyncStore(store.open)
  render(<App store={store} />)
  await waitFor(() => expect(tile(tuesday).disabled).toBe(false))
  const pending = (await sync.view()).pending

  function expectSelection(date: string, title: string) {
    expect(dateField().value).toBe(date)
    expect(calendar().querySelectorAll('[aria-pressed="true"]')).toHaveLength(1)
    expect(tile(date).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('heading', { name: title })).toBeDefined()
    expect(screen.getByRole('region', { name: 'Workout plan' }).querySelector('time')?.dateTime).toBe(date)
  }

  expectSelection(tuesday, tuesdayPlan.name)
  setField('Workout date', '2026-11-25')
  expectSelection('2026-11-25', 'No workout planned')
  click('This week')
  expectSelection(tuesday, tuesdayPlan.name)
  click('Next week')
  expectSelection('2026-12-01', nextTuesday.name)
  click('Edit this date')
  setField('Exercise 1 name', 'Unsaved edit')
  click('Cancel')
  expect(screen.getByRole('dialog', { name: 'Discard unsaved editor changes?' })).toBeDefined()
  click('OK')
  expectSelection('2026-12-01', nextTuesday.name)
  click('Previous week')
  expectSelection(tuesday, tuesdayPlan.name)
  setField('Saved plan', demoPlan.id)
  expectSelection(monday, demoPlan.name)
  setField('Saved plan', tuesdayPlan.id)
  expectSelection(tuesday, tuesdayPlan.name)

  fireEvent.click(tile(friday))
  expectSelection(friday, 'No workout planned')
  click('Next week')
  expectSelection('2026-12-04', 'No workout planned')
  click('This week')
  expectSelection(tuesday, tuesdayPlan.name)

  setField('Workout weekday', '1')
  expectSelection(tuesday, demoPlan.name)
  expect(tile(tuesday).textContent).toMatch(/DEMO Monday.*Completed.*Selected workout/)
  expect(tile(tuesday).textContent).not.toContain('other completed')
  fireEvent.click(tile(tuesday))
  expectSelection(tuesday, tuesdayPlan.name)
  expect(tile(tuesday).textContent).toContain('1 other completed')
  expect(await store.list()).toEqual([completed])
  expect((await sync.view()).pending).toEqual(pending)
})

test('shows the selected calendar week, planned progress and off-weekday history on their dates', async () => {
  const store = storeForWeek()
  const recurring: Plan = { ...demoPlan, id: 'tuesday', name: 'Tuesday training', weekday: 2, demo: false }
  const dated: Plan = { ...recurring, id: 'sheets-friday', name: 'Imported bench', weekday: 1, workoutDate: friday }
  await store.ensurePlan(recurring)
  await store.saveImportedPlan(dated)
  await store.schedulePlan({ ...dated, id: 'empty-off-weekday', workoutDate: tuesday, exercises: [] })
  const completed = await store.complete(createSession(dated, friday))
  const active = await store.save(startGuidedWorkout(recurring, tuesday))
  await store.complete(createSession(recurring, '2026-11-26'))
  await store.complete({ ...createSession(demoPlan, monday), demo: false })

  render(<App store={store} />)
  await waitFor(() => expect(tile(friday).textContent).toContain('Completed'))
  expect(tile(monday).textContent).toContain('Planned')
  expect(tile(monday).textContent).toContain('1 other completed')
  expect(tile(tuesday).textContent).toContain('In progress')
  expect(tile(tuesday).textContent).not.toContain('Rest day')
  expect(tile('2026-11-25').textContent).toContain('Rest day')
  expect(tile('2026-11-26').textContent).toContain('1 other completed')
  expect(tile(tuesday).getAttribute('aria-current')).toBe('date')

  fireEvent.click(tile(friday))
  expect(dateField().value).toBe(friday)
  expect(screen.getByLabelText<HTMLSelectElement>('Workout weekday').value).toBe('1')
  expect(screen.getByRole('heading', { name: dated.name })).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: /2026-11-27.*completed/ }))
  expect(screen.getByRole('heading', { name: 'Workout finished' })).toBeDefined()
  click('Back to plan')
  fireEvent.click(tile(tuesday))
  click('Resume Workout')
  expect(localStorage.getItem(draftKey)).toBeNull()
  expect(await store.reopen(active.id)).toEqual(active)
  expect(await store.reopen(completed.id)).toEqual(completed)
  click('Back to plan')
  click('Next week')
  expect(dateField().value).toBe('2026-12-01')
  expect(tile('2026-12-01').textContent).toContain('Planned')
  click('Previous week')
  expect(dateField().value).toBe(tuesday)
  click('Previous week')
  click('This week')
  expect(dateField().value).toBe(tuesday)
})

test('edits an occurrence, schedules on a rest day, and saves both through the existing sync outbox', async () => {
  const store = storeForWeek()
  const saved = await store.complete(createSession(demoPlan, '2026-11-17'))
  const first = render(<App store={store} />)
  await waitFor(() => expect(tile(monday).disabled).toBe(false))
  fireEvent.click(tile(monday))
  click('Edit this date')
  setField('Exercise 1 name', 'Monday hinge')
  click('Save workout plan')
  await screen.findByText('Monday hinge')
  expect(await store.list()).toEqual([saved])
  expect((await store.plans()).find(row => row.id === demoPlan.id)).toEqual(demoPlan)

  fireEvent.click(tile(tuesday))
  click('Schedule workout')
  click('Add exercise')
  setField('Exercise 1 name', 'Split squat')
  click('Save workout plan')
  await screen.findByText('Split squat')
  expect(tile(tuesday).textContent).toContain('Planned')

  const sync = new SyncStore(store.open)
  const dated = (await store.plans()).filter(plan => plan.workoutDate)
  expect(dated).toHaveLength(2)
  expect(await sync.batch()).toEqual(expect.arrayContaining(dated.map(plan =>
    expect.objectContaining({ type: 'put', kind: 'plan', recordId: plan.id, value: plan }))))

  first.unmount()
  render(<App store={store} />)
  await waitFor(() => expect(tile(tuesday).textContent).toContain('Planned'))
  fireEvent.click(tile(tuesday))
  expect(screen.getByText('Split squat')).toBeDefined()
  click('Edit this date')
  click('Remove Split squat')
  click('Save workout plan')
  await waitFor(() => expect(tile(tuesday).textContent).toContain('Rest day'))
  click('Next week')
  fireEvent.click(tile('2026-11-30'))
  expect(screen.getByText('DB Deadlift')).toBeDefined()
  expect(screen.queryByText('Monday hinge')).toBeNull()
})

test('refreshes a dated workout and its completion when sync installs records', async () => {
  const store = storeForWeek()
  const sync = new SyncStore(store.open)
  const scope = 'weekly-planner'
  await sync.patch({ phase: 'ready', spaceId: scope })
  render(<App store={store} />)
  await waitFor(() => expect(tile(tuesday).disabled).toBe(false))

  const plan: Plan = { ...demoPlan, id: 'synced-plan', name: 'Synced training', demo: false, workoutDate: tuesday, weekday: 2 }
  const session = { ...createSession(plan, tuesday), status: 'completed' } as const
  const snapshot = {
    schemaVersion: 1 as const, deleted: false, people: [], createdAt: tuesday, updatedAt: tuesday,
    updatedBy: crypto.randomUUID(), deviceId: crypto.randomUUID(),
  }
  const changes: Snapshot[] = [
    { ...snapshot, kind: 'plan', recordId: plan.id, value: plan, serverVersion: '1' },
    { ...snapshot, kind: 'session', recordId: session.id, value: session, serverVersion: '2' },
  ]
  await act(() => sync.apply({
    protocolVersion: 1, results: [], acceptedOperationIds: [], rejected: [], conflicts: [],
    changes, cursor: 'week-2', hasMore: false,
  }, [], scope))
  await waitFor(() => expect(tile(tuesday).textContent).toContain('Completed'))
  expect(tile(tuesday).textContent).toContain('Synced training')
  fireEvent.click(tile(tuesday))
  expect(screen.getByRole('heading', { name: plan.name })).toBeDefined()
  expect(screen.getByRole('button', { name: /2026-11-24.*completed/ })).toBeDefined()
})

test('keeps the open workout selected when storage adds a recurring plan for the same weekday', async () => {
  const store = storeForWeek()
  render(<App store={store} />)
  await waitFor(() => expect(tile(tuesday).disabled).toBe(false))
  setField('Workout weekday', '1')
  click('Start Workout')
  await act(() => store.ensurePlan({ ...demoPlan, id: 'another-monday', name: 'Other Monday plan', demo: false }))
  click('Save session')
  click('OK')
  await screen.findByText('Saved on this device.')
  click('Back to plan')

  expect(tile(tuesday).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('heading', { name: demoPlan.name })).toBeDefined()
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Saved plan' }).value).toBe(demoPlan.id)
  click('Resume Workout')
  expect(await store.list()).toEqual([expect.objectContaining({ date: tuesday, planId: demoPlan.id })])
})

test('date-specific scheduling checks the recurring template and competing writes in the same slot', async () => {
  const store = storeForWeek()
  await store.ensurePlan(demoPlan)
  const dated = { ...demoPlan, id: 'date-override', workoutDate: monday }
  const revised = await store.savePlan(demoPlan, demoPlan.exercises.slice(1))
  await expect(store.schedulePlan(dated, demoPlan)).rejects.toThrow('recurring plan changed')

  const candidate = { ...dated, exercises: revised.exercises }
  const imported = { ...dated, id: 'sheets-2026-11-23-1', demo: false }
  const results = await Promise.allSettled([store.schedulePlan(candidate, revised), store.saveImportedPlan(imported)])
  const stored = (await store.plans()).filter(plan => plan.workoutDate === monday)
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('date and day changed') }) })
  expect(stored).toHaveLength(1)
  const pending = (await new SyncStore(store.open).view()).pending
  expect(pending.filter(row => row.recordId === candidate.id || row.recordId === imported.id))
    .toEqual([expect.objectContaining({ value: stored[0] })])
  expect(await store.list()).toEqual([])
})

test('previews, copies and adjusts a week\'s targets while keeping occupied dates and recorded history', async () => {
  const store = storeForWeek()
  await store.ensurePlan(demoPlan)
  const targets: Performance[] = [
    { kind: 'weight', pounds: 42.5, reps: 8 },
    { kind: 'hold', seconds: 25, perSide: true },
    { kind: 'bodyweight', reps: 6 },
  ]
  const source = await store.saveImportedPlan({ ...demoPlan, id: 'source-week', name: 'Strength and mobility', demo: false, workoutDate: monday,
    exercises: [{ id: 'source-exercise', name: 'Split squat', sets: targets.filter(isStandardPerformance),
      prescription: targets, coachNotes: 'Pause at the bottom', musclesSource: 'quads' }],
  })
  const recorded = createSession(source, monday)
  recorded.exercises[0].sets = [{ kind: 'weight', pounds: 85, reps: 3 }]
  recorded.exercises[0].feedback = { rir: '1', painNotes: 'Last week felt tight', coachNotes: 'Historical session note' }
  await store.complete(recorded)

  const wednesday = await store.schedulePlan({ ...source, id: 'wed-plan', name: 'Wednesday source', weekday: 3, workoutDate: '2026-11-25' })
  await store.complete(createSession(wednesday, '2026-12-02'))
  await store.schedulePlan({ ...source, id: 'thu-plan', name: 'Thursday source', weekday: 4, workoutDate: '2026-11-26' })
  await store.schedulePlan({ ...source, id: 'protected-plan', name: 'Existing rest override', weekday: 4, workoutDate: '2026-12-03', exercises: [] })
  const fridayPlan = await store.schedulePlan({ ...source, id: 'fri-plan', name: 'Friday workout', weekday: 2, workoutDate: friday })
  const rest = await store.schedulePlan({ ...source, id: 'rest-plan', name: 'Sunday recovery', weekday: 0, workoutDate: '2026-11-29', exercises: [] })
  const sync = new SyncStore(store.open)
  const originalPlans = await store.plans()
  const originalHistory = await store.list()
  const originalOutbox = (await sync.view()).pending

  render(<App store={store} />)
  await waitFor(() => expect(button('Reuse previous week').disabled).toBe(false))
  click('Reuse previous week')
  expect(screen.getByText(normalizedRange(monday))).toBeDefined()
  click('Cancel')
  expect(await store.plans()).toEqual(originalPlans)
  expect((await sync.view()).pending).toEqual(originalOutbox)

  click('Reuse previous week')
  setField(destinationLabel, '2026-12-02')
  expect(screen.getByText(normalizedRange(monday))).toBeDefined()
  expect(screen.getByText(normalizedRange(destinationMonday))).toBeDefined()
  expect(screen.getAllByText('Pause at the bottom')).toHaveLength(2)
  expect(screen.getAllByText(/42\.5 lb.*8.*25 sec per side.*Bodyweight.*6/)).toHaveLength(2)
  expect(screen.queryByText(/85 lb|Last week felt tight|Historical session note/)).toBeNull()
  expect(screen.getByText('Skipped because a saved workout already exists on 2026-12-02.')).toBeDefined()
  expect(screen.getByText('Skipped because a one-time plan already exists on 2026-12-03.')).toBeDefined()
  expect(screen.getByText('Sunday recovery')).toBeDefined()
  expect(await store.plans()).toEqual(originalPlans)

  click(`Copy 3 plans to ${weekRange(destinationMonday)}`)
  await screen.findByText(`Copied 3 plans to ${normalizedRange(destinationMonday)}.`)
  expect(dateField().value).toBe(destinationMonday)
  expect(tile(destinationMonday).textContent).toContain('Planned')
  expect(tile('2026-12-02').textContent).toContain('1 other completed')
  const savedPlans = await store.plans()
  const copies = savedPlans.filter(plan => !originalPlans.some(row => row.id === plan.id))
  expect(savedPlans).toEqual(expect.arrayContaining(originalPlans))
  expect(copies).toHaveLength(3)
  const copy = copies.find(plan => plan.workoutDate === destinationMonday)!
  expect(copy).toEqual({ ...source, id: expect.any(String), workoutDate: destinationMonday,
    exercises: [{ ...source.exercises[0], id: expect.any(String), progressionId: source.exercises[0].id }],
  })
  expect(copy.exercises[0].id).not.toBe(source.exercises[0].id)
  expect(copies).toContainEqual(expect.objectContaining({ workoutDate: '2026-12-04', weekday: fridayPlan.weekday }))
  expect(copies).toContainEqual({ ...rest, id: expect.any(String), workoutDate: '2026-12-06' })
  expect(await store.list()).toEqual(originalHistory)
  const queued = (await sync.view()).pending
  expect(queued).toHaveLength(originalOutbox.length + 3)
  expect(queued).toEqual(expect.arrayContaining(copies.map(plan =>
    expect.objectContaining({ kind: 'plan', recordId: plan.id, value: plan, operation: expect.objectContaining({ type: 'put', baseServerVersion: null }) }))))

  click('Reuse previous week')
  expect(button('Copy plans').disabled).toBe(true)
  expect(screen.getByText(/All matching dates in the destination week are occupied/)).toBeDefined()
  click('Cancel')
  click('Edit this date')
  setField('Split squat set 1 pounds', '47.5')
  click('Save workout plan')
  await screen.findByText('Workout plan saved.')
  expect((await store.plans()).find(plan => plan.id === source.id)).toEqual(source)
  expect(plannedSets((await store.plans()).find(plan => plan.id === copy.id)!.exercises[0])[0])
    .toEqual({ kind: 'weight', pounds: 47.5, reps: 8 })

  click('Start Workout')
  expect(screen.getByText('47.5 lb × 8')).toBeDefined()
  // Starting the copied dated plan suggests the edited target at zero progress.
  expect(screen.getByLabelText<HTMLInputElement>('Split squat set 1 pounds').value).toBe('47.5')
  expect(screen.getByLabelText<HTMLInputElement>('Split squat set 1 reps').value).toBe('8')
  expect(screen.getByRole('progressbar', { name: 'Sets recorded or skipped' }).getAttribute('value')).toBe('0')
  const draft = JSON.parse(localStorage.getItem(draftKey)!)
  expect(draft.session).toMatchObject({ planId: copy.id, date: destinationMonday, exercises: [{ sets: [], feedback: { coachNotes: 'Pause at the bottom' } }] })
  expect(draft.session.guidance.sets[0][0]).toEqual({ target: { kind: 'weight', pounds: 47.5, reps: 8 } })
  expect(draft.session.id).not.toBe(recorded.id)
  expect(await store.list()).toEqual(originalHistory)
})

test('explains an empty source week and keeps copying unavailable', async () => {
  const store = storeForWeek()
  await store.ensurePlan(demoPlan)
  await store.savePlan(demoPlan, [])
  render(<App store={store} />)

  await waitFor(() => expect(button('Reuse previous week').disabled).toBe(false))
  click('Reuse previous week')
  expect(screen.getByText(/The source week has no plans to copy/)).toBeDefined()
  expect(button('Copy plans').disabled).toBe(true)
  setField(destinationLabel, '')
  expect(screen.getByText('Choose a destination date to see which plans can be copied.')).toBeDefined()
  expect(button('Copy plans').disabled).toBe(true)
})

test('reuses separate progression histories for same-name exercises through edits and another week', async () => {
  const store = storeForWeek()
  const source = await store.schedulePlan({
    ...demoPlan, id: 'two-squats', name: 'Squat day', demo: false, workoutDate: monday,
    exercises: ['squat-a', 'squat-b'].map(id => ({ id, name: 'Squat', sets: [{ kind: 'weight', pounds: 40, reps: 8 }] })),
  })
  const weight = (pounds: number) => ({ kind: 'weight' as const, pounds, reps: 8 })
  const older = createSession(source, '2026-11-16')
  older.exercises[0].sets = [weight(30)]
  older.exercises[1].sets = [weight(70)]
  const savedOlder = await store.complete(older)
  const recent = createSession(source, monday)
  recent.exercises[0].sets = [weight(35)]
  recent.exercises[1].sets = [weight(80)]
  const savedRecent = await store.complete(recent)
  const unrelated = await store.complete(createSession({
    ...source, id: 'other-plan', exercises: [{ id: 'other-squat', name: 'Squat', sets: [weight(120)] }],
  }, friday))

  render(<App store={store} />)
  await waitFor(() => expect(button('Reuse previous week').disabled).toBe(false))
  async function copyWeek(date: string) {
    click('Reuse previous week')
    setField(destinationLabel, date)
    click(`Copy 1 plan to ${weekRange(date)}`)
    await screen.findByText(`Copied 1 plan to ${normalizedRange(date)}.`)
  }
  function expectProgression(region: string, expected: string[][]) {
    const panels = screen.getByRole('region', { name: region }).querySelectorAll('details.exercise-progression')
    expect(panels).toHaveLength(expected.length)
    expected.forEach((values, index) => {
      const panel = panels[index]
      for (const value of values) expect(panel.textContent).toContain(value)
      expect(panel.textContent).not.toContain('120 lb')
    })
  }

  await copyWeek(destinationMonday)
  expectProgression('Workout plan', [['35 lb \u00d7 8', '+5 lb'], ['80 lb \u00d7 8', '+10 lb']])
  click('Edit this date')
  const editor = within(screen.getByRole('region', { name: 'Workout editor' }))
  fireEvent.click(editor.getAllByRole('button', { name: 'Move Squat up' })[1])
  expectProgression('Workout editor', [['80 lb \u00d7 8', '+10 lb'], ['35 lb \u00d7 8', '+5 lb']])
  click('Save workout plan')
  await screen.findByText('Workout plan saved.')

  click('Start Workout')
  expect(screen.getByText(/Last recorded set 1.*80 lb \u00d7 8/)).toBeDefined()
  setField('Squat set 1 pounds', '85')
  setField('Squat set 1 reps', '8')
  click('Next Exercise')
  expect(screen.getByText(/Last recorded set 1.*35 lb \u00d7 8/)).toBeDefined()
  setField('Squat set 1 pounds', '37')
  setField('Squat set 1 reps', '8')
  click('Review Workout')
  click('Finish Workout')
  click('OK')
  await screen.findByText('Saved and completed on this device.')
  click('Back to plan')

  await copyWeek('2026-12-07')
  expectProgression('Workout plan', [['85 lb \u00d7 8', '+5 lb', '70 lb \u00d7 8'], ['37 lb \u00d7 8', '+2 lb', '30 lb \u00d7 8']])
  const stored = await store.list()
  expect(stored).toEqual([expect.objectContaining({ date: destinationMonday, status: 'completed' }), unrelated, savedRecent, savedOlder])
})

test('rejects a stale reuse preview before writing any plans and serializes competing confirmations', async () => {
  const store = storeForWeek()
  await store.ensurePlan(demoPlan)
  const tuesdayPlan = await store.schedulePlan({ ...demoPlan, id: 'tue-plan', weekday: 2, workoutDate: tuesday })
  const review = reviewWeekReuse(destinationMonday, await store.plans(), [])!
  const active = await store.save(startGuidedWorkout(tuesdayPlan, '2026-12-01'))
  const sync = new SyncStore(store.open)
  const initialOutbox = (await sync.view()).pending
  const initialPlans = await store.plans()
  await expect(store.reuseWeek(review)).rejects.toThrow('Review the updated preview')
  expect(await store.plans()).toEqual(initialPlans)
  expect((await sync.view()).pending).toEqual(initialOutbox)

  const revised = reviewWeekReuse(destinationMonday, initialPlans, [active])!
  await store.savePlan(demoPlan, demoPlan.exercises.slice(1))
  const updatedPlans = await store.plans()
  const updatedOutbox = (await sync.view()).pending
  await expect(store.reuseWeek(revised)).rejects.toThrow('Review the updated preview')
  expect(await store.plans()).toEqual(updatedPlans)
  expect((await sync.view()).pending).toEqual(updatedOutbox)

  const current = reviewWeekReuse(destinationMonday, updatedPlans, [active])!
  const results = await Promise.allSettled([store.reuseWeek(current), store.reuseWeek(current)])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('Review the updated preview') }) })
  expect((await store.plans()).filter(plan => plan.workoutDate && plan.workoutDate >= destinationMonday))
    .toEqual([expect.objectContaining({ workoutDate: destinationMonday })])
  expect((await sync.view()).pending).toHaveLength(updatedOutbox.length + 1)
  expect(await store.list()).toEqual([active])
})
