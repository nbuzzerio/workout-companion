import 'fake-indexeddb/auto'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { request, transaction } from './database'
import { draftKey, startGuidedWorkout } from './guided-workout'
import { openDatabase, SessionStore } from './storage'
import { keyOf } from './sync'
import { SyncStore } from './sync-store'
import { readTrainingReport } from './training-report-store'
import { createPlan, createSession, demoPlan, plannedSets, type Plan, type Session } from './workouts'

beforeEach(() => vi.setSystemTime(new Date(2026, 10, 23, 12)))
afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers(); vi.restoreAllMocks() })

function workoutStore() {
  const name = `editor-${crypto.randomUUID()}`
  return new SessionStore(() => openDatabase(name))
}

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const click = (name: string | RegExp) => fireEvent.click(button(name))
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const valueOf = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value
const editDay = 'Edit recurring workout'

async function ready(name: string | RegExp) {
  await waitFor(() => expect(button(name).disabled).toBe(false))
}

const monday = '2026-11-23'
function legacyLegPlan() {
  return createPlan({ name: 'Legs', weekday: 1, workoutDate: monday, demo: false, exercises: [{
    id: 'squat', name: 'Squat', instructions: 'Keep your whole foot planted.', sets: [],
    prescription: ['21.500 lbx10 | 25.00 lb x 8', 'Slow descent', '21 lb x ?', '21 lb x 10 | Easy'].map(value => ({ kind: 'freeform', value })),
  }] })
}

test('recognizes old freeform sets in the editor only and applies them on explicit save', async () => {
  const store = workoutStore()
  const plan = await store.saveImportedPlan(legacyLegPlan())
  render(<App store={store} />)
  await ready('Edit this date')
  const sync = new SyncStore(store.open)
  const before = await sync.batch()
  click('Edit this date')
  expect(screen.getByText(/Recognized sets in freeform text/)).toBeDefined()
  expect(valueOf('Squat set 1 pounds')).toBe('21.5')
  expect(valueOf('Squat set 2 pounds')).toBe('25')
  expect(valueOf('Squat set 2 reps')).toBe('8')
  expect(valueOf('Squat set 3 performance')).toBe('Slow descent')
  expect(valueOf('Squat set 4 performance')).toBe('21 lb x ?')
  expect(valueOf('Squat set 5 performance')).toBe('21 lb x 10 | Easy')
  click('Cancel')
  expect(await store.plans()).toContainEqual(plan)
  expect(await sync.batch()).toEqual(before)
  click('Edit this date')
  change('Squat set 2 pounds', '26')
  click('Save workout plan')
  await screen.findByText('Workout plan saved.')
  const sets = [{ kind: 'weight', pounds: 21.5, reps: 10 }, { kind: 'weight', pounds: 26, reps: 8 }]
  expect(await store.plans()).toContainEqual({ ...plan, exercises: [{
    ...plan.exercises[0], sets, prescription: [...sets, ...plannedSets(plan.exercises[0]).slice(1)],
  }] })
  expect(await store.list()).toEqual([])
  click('Start Workout')
  expect(valueOf('Squat set 1 pounds')).toBe('21.5')
  expect(valueOf('Squat set 1 reps')).toBe('10')
})

test.each(['active', 'completed'])('does not reinterpret an existing plan with a %s session', async status => {
  const store = workoutStore()
  const plan = await store.saveImportedPlan(legacyLegPlan())
  const saved = status === 'active' ? await store.save(startGuidedWorkout(plan, monday)) : await store.complete(createSession(plan, monday))
  render(<App store={store} />)
  await ready('Edit this date')
  click('Edit this date')
  expect(screen.queryByText(/Recognized sets/)).toBeNull()
  expect(valueOf('Squat set 1 performance')).toBe('21.500 lbx10 | 25.00 lb x 8')
  click('Save workout plan')
  await screen.findByText('Workout plan saved.')
  expect(await store.plans()).toContainEqual(plan)
  expect(await store.list()).toEqual([saved])
})

test.each(['session', 'draft', 'sync conflict'])('blocks conversion if a %s appears during review', async reason => {
  const store = workoutStore()
  const plan = await store.saveImportedPlan(legacyLegPlan())
  render(<App store={store} />)
  await ready('Edit this date')
  click('Edit this date')
  const session = startGuidedWorkout(plan, monday)
  if (reason === 'session') await store.save(session)
  if (reason === 'draft') localStorage.setItem(draftKey, JSON.stringify({ session }))
  if (reason === 'sync conflict') {
    await transaction(store.open, ['syncConflicts'], 'readwrite', tx =>
      request(tx.objectStore('syncConflicts').add({ id: keyOf('plan', plan.id) })))
  }
  const sync = new SyncStore(store.open)
  const before = await sync.view()
  click('Save workout plan')
  await screen.findByText(reason === 'sync conflict' ? /Resolve the sync conflict/ : /plan has already started/)
  expect(await sync.view()).toEqual(before)
  if (reason === 'draft') expect(localStorage.getItem(draftKey)).toBe(JSON.stringify({ session }))
})

test('bulk edits a weekly day and reloads typed and freeform targets without creating history', async () => {
  const store = workoutStore()
  const real: Plan = { ...structuredClone(demoPlan), id: 'real-thursday', name: 'Thursday strength', weekday: 4, demo: false }
  const demo = structuredClone(demoPlan)
  demo.exercises[1].musclesSource = 'imported metadata'
  await store.ensurePlan(real)
  await store.ensurePlan(demo)
  const first = render(<App store={store} />)
  await ready(editDay)
  expect(button('Start Workout').disabled).toBe(false)
  click(editDay)
  expect(screen.queryByRole('button', { name: 'Start Workout' })).toBeNull()
  change('Exercise 2 name', 'Single-leg extension')
  click('Move Single-leg extension up')
  expect(valueOf('Exercise 1 name')).toBe('Single-leg extension')
  change('Single-leg extension set 1 machine position', 'P')
  click('Save workout plan')
  expect(screen.getByRole('alert').textContent).toContain('Enter a machine position')
  expect((await store.plans()).find(plan => plan.demo)).toEqual(demo)
  change('Single-leg extension set 1 machine position', 'P11')
  fireEvent.click(screen.getByLabelText('Single-leg extension set 1 per side'))
  click('Remove DB Deadlift set 2')
  change('DB Deadlift set 2 pounds', '65.5')
  click('Remove Seated Military Press')
  click('Add exercise')
  change('Exercise 3 name', 'Cooldown')
  change('Cooldown set 1 target type', 'freeform')
  change('Cooldown set 1 performance', 'P9A-12 | P10A-10\n+ slow negatives')
  click('Add set to Cooldown')
  change('Cooldown set 2 target type', 'hold')
  change('Cooldown set 2 seconds', '42.5')
  click('Save workout plan')
  await screen.findByText('Workout plan saved.')

  const plans = await store.plans()
  const edited = plans.find(plan => plan.demo)!
  expect(edited).toMatchObject({ id: demo.id, name: demo.name, weekday: 1, demo: true })
  expect(edited.exercises.map(exercise => exercise.name)).toEqual(['Single-leg extension', 'DB Deadlift', 'Cooldown'])
  expect(edited.exercises[0].musclesSource).toBe('imported metadata')
  expect(plannedSets(edited.exercises[0])[0]).toEqual({ kind: 'machine', position: 'P11', reps: 12, perSide: true })
  expect(plannedSets(edited.exercises[1])).toEqual([
    { kind: 'weight', pounds: 46, reps: 10 }, { kind: 'weight', pounds: 65.5, reps: 10 }, { kind: 'weight', pounds: 72, reps: 8 },
  ])
  expect(plannedSets(edited.exercises[2])).toEqual([
    { kind: 'freeform', value: 'P9A-12 | P10A-10\n+ slow negatives' }, { kind: 'hold', seconds: 42.5 },
  ])
  expect(plans.find(plan => !plan.demo)).toEqual(real)
  expect(await store.list()).toEqual([])
  expect(localStorage.getItem(draftKey)).toBeNull()

  first.unmount()
  render(<App store={store} />)
  await ready(editDay)
  change('Workout weekday', '2')
  expect(screen.queryByRole('button', { name: editDay })).toBeNull()
  change('Saved plan', real.id)
  expect(valueOf('Workout weekday')).toBe('4')
  change('Saved plan', demo.id)
  click('Start Workout')
  expect(screen.getByRole('heading', { name: 'Single-leg extension' })).toBeDefined()
  expect(valueOf('Single-leg extension set 1 machine position')).toBe('P11')
  expect(valueOf('Single-leg extension set 1 reps per side')).toBe('12')
})

test('the editor protects an unsaved guided draft and changing the plan leaves a saved active session intact', async () => {
  const store = workoutStore()
  render(<App store={store} />)
  await ready('Start Workout')
  click('Start Workout')
  change('DB Deadlift set 1 pounds', '52')
  click('Next Set')
  change('DB Deadlift set 2 pounds', '59')
  const draft = localStorage.getItem(draftKey)
  click(/Tue\s*No plan/)
  expect(screen.queryByRole('button', { name: editDay })).toBeNull()
  expect(localStorage.getItem(draftKey)).toBe(draft)
  click(/Mon\s*Strength/)
  expect(screen.queryByRole('button', { name: 'Correct recorded results' })).toBeNull()
  click('Save session')
  click('OK')
  await screen.findByText('Saved on this device.')
  const [active] = await store.list()
  expect(active.guidance?.cursor).toBe(1)
  click('Back to plan')
  click(editDay)
  change('Exercise 1 name', 'Dumbbell hinge')
  change('Dumbbell hinge set 2 pounds', '75')
  click('Save workout plan')
  await screen.findByText('Workout plan saved.')
  expect(await store.list()).toEqual([active])
  click('Resume Workout')
  expect(screen.getByRole('heading', { name: 'DB Deadlift' })).toBeDefined()
  expect(screen.getByText('Set 2 of 4')).toBeDefined()
  expect(screen.getByText('55 lb \u00d7 10')).toBeDefined()
  expect(valueOf('DB Deadlift set 2 pounds')).toBe('59')
  click('Back to plan')
  change('Workout date', '2026-01-09')
  change('Workout weekday', '1')
  click('Start Workout')
  expect(screen.getByRole('heading', { name: 'Dumbbell hinge' })).toBeDefined()
  click('Next Set')
  expect(valueOf('Dumbbell hinge set 2 pounds')).toBe('75')
  expect(await store.list()).toEqual([active])
})

test('exercise feedback survives draft reload and explicit corrections keep targets, skips and the plan', async () => {
  const store = workoutStore()
  const first = render(<App store={store} />)
  await ready('Start Workout')
  const date = valueOf('Workout date')
  click('Start Workout')
  fireEvent.click(screen.getByText('Exercise feedback'))
  const rir = within(screen.getByRole('group', { name: 'RIR' }))
  const mobility = within(screen.getByRole('group', { name: 'Mobility' }))
  expect(rir.getAllByRole<HTMLInputElement>('radio').map(input => input.value)).toEqual(['0', '1', '2', '3', '4+', 'N/A'])
  expect(mobility.getAllByRole<HTMLInputElement>('radio').map(input => [input.value, input.nextElementSibling?.getAttribute('data-tone')]))
    .toEqual([['Great', 'green'], ['Tight', 'yellow'], ['Very tight', 'red']])
  fireEvent.click(rir.getByRole('radio', { name: '4+' }))
  fireEvent.click(mobility.getByRole('radio', { name: 'Tight' }))
  change('DB Deadlift set 1 pounds', '51.5')
  change('Pain/Notes', 'Left side tired\nNo pain')
  change('Coach Notes', 'Slow the lowering')
  first.unmount()

  const second = render(<App store={store} />)
  await ready('Next Set')
  fireEvent.click(screen.getByText('Exercise feedback'))
  expect(screen.getByRole<HTMLInputElement>('radio', { name: '4+' }).checked).toBe(true)
  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Tight' }).checked).toBe(true)
  expect(valueOf('Pain/Notes')).toBe('Left side tired\nNo pain')
  expect(valueOf('Coach Notes')).toBe('Slow the lowering')
  expect(valueOf('DB Deadlift set 1 pounds')).toBe('51.5')
  click('Next Set')
  click('Skip Exercise')
  change('Reason for skipping (optional)', 'Time limit')
  click('Confirm Skip Exercise')
  fireEvent.click(screen.getByText('Exercise feedback'))
  expect(valueOf('Coach Notes')).toBe('')
  fireEvent.click(screen.getByRole('radio', { name: 'N/A' }))
  for (let i = 0; i < 2; i++) {
    click('Skip Exercise')
    click('Confirm Skip Exercise')
  }
  click('Finish Workout')
  click('OK')
  await screen.findByText('Saved and completed on this device.')
  const [before] = await store.list()
  expect(before.exercises[0].feedback).toEqual({ rir: '4+', mobility: 'Tight', painNotes: 'Left side tired\nNo pain', coachNotes: 'Slow the lowering' })
  expect(before.exercises[1].feedback).toEqual({ rir: 'N/A' })

  click('Correct recorded results')
  const deadlift = within(screen.getByRole('region', { name: 'DB Deadlift' }))
  expect(deadlift.getByText('Planned 46 lb \u00d7 10')).toBeDefined()
  change('DB Deadlift recorded set 1 reps', '8')
  fireEvent.change(deadlift.getByLabelText('Coach Notes'), { target: { value: 'Corrected cue' } })
  click('Save corrections')
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Save corrections to this completed workout?' })).getByRole('button', { name: 'Cancel' }))
  expect(await store.list()).toEqual([before])
  click('Save corrections')
  click('OK')
  await screen.findByText('Recorded results corrected.')
  const [after] = await store.list()
  expect(after).toMatchObject({ id: before.id, date, demo: true, status: 'completed', revision: before.revision + 1 })
  expect(after.exercises[0].sets).toEqual([{ kind: 'weight', pounds: 51.5, reps: 8 }])
  expect(after.guidance?.sets[0][0]).toEqual({ target: { kind: 'weight', pounds: 46, reps: 10 }, outcome: { status: 'recorded', actual: after.exercises[0].sets[0] } })
  expect(after.guidance?.sets[0].slice(1)).toEqual(before.guidance?.sets[0].slice(1))
  expect(after.exercises[1]).toEqual(before.exercises[1])
  expect(await store.plans()).toEqual([demoPlan])

  second.unmount()
  render(<App store={store} />)
  await ready(/DEMO .*completed/)
  click(/DEMO .*completed/)
  expect(screen.getByText('51.5 lb \u00d7 8')).toBeDefined()
  expect(screen.getByText('Corrected cue')).toBeDefined()
  expect(screen.getByText('Tight').getAttribute('data-tone')).toBe('yellow')
  expect(screen.getByText('N/A')).toBeDefined()
})

test('correcting a recorded legacy set to its prefill keeps it confirmed after reload', async () => {
  const store = workoutStore()
  const prefill = { kind: 'weight', pounds: 20, reps: 6 } as const
  const recorded = { ...prefill, pounds: 22 }
  const ambiguous = { kind: 'weight', pounds: 25, reps: 5 } as const
  const snapshot: Session = {
    id: 'legacy-completed', version: 1, planId: 'legacy-plan', planWeekday: 1, date: '2026-11-29',
    demo: false, revision: 2, status: 'completed',
    exercises: [{ id: 'press', name: 'Legacy Press', sets: [recorded, ambiguous] }],
    guidance: { cursor: 2, sets: [[
      { target: prefill, outcome: { status: 'recorded', actual: recorded } },
      { target: ambiguous, outcome: { status: 'recorded', actual: ambiguous } },
    ]] },
  }
  await transaction(store.open, ['sessions'], 'readwrite', tx => request(tx.objectStore('sessions').add(snapshot)))
  const report = async (period: 'day' | 'week') => (await readTrainingReport(store.open, period, snapshot.date, 'local')).markdown
  expect(await report('week')).toContain('- Completed sets: 1\n')

  const savedWorkout = /2026-11-29.*completed.*legacy-c/
  async function reopenWorkout() {
    change('Workout date', snapshot.date)
    await ready(savedWorkout)
    click(savedWorkout)
  }

  const first = render(<App store={store} />)
  await reopenWorkout()
  click('Correct recorded results')
  expect(valueOf('Legacy Press recorded set 1 pounds')).toBe('22')
  expect(screen.queryByLabelText('Legacy Press recorded set 2 pounds')).toBeNull()
  change('Legacy Press recorded set 1 pounds', '20')
  click('Save corrections')
  click('OK')
  await screen.findByText('Recorded results corrected.')
  first.unmount()

  const reloaded = new SessionStore(store.open)
  render(<App store={reloaded} />)
  await reopenWorkout()
  const saved = await reloaded.reopen(snapshot.id)
  expect(saved?.exercises[0].sets).toEqual([prefill])
  expect(saved?.guidance?.sets[0].map(set => set.prefillSource)).toEqual(['saved-set', 'copied'])
  for (const period of ['day', 'week'] as const) {
    const markdown = await report(period)
    expect(markdown).toContain('- Historical targets unavailable.\n- Set 1: Actual 20 lb × 6\n- Saved set (completion unverified) 2: 25 lb × 5')
    if (period === 'week') expect(markdown).toContain('- Completed sets: 1\n')
  }

  click('Export to Google Sheets')
  const cells = within(screen.getByRole('region', { name: 'Google Sheets preview' })).getAllByRole('cell')
  expect(cells.slice(4, 6).map(cell => cell.textContent)).toEqual(['', '20 lb×6'])
  click('Correct recorded results')
  expect(valueOf('Legacy Press recorded set 1 pounds')).toBe('20')
  expect(valueOf('Legacy Press recorded set 1 reps')).toBe('6')
  expect(screen.getByText('Completion unverified · 25 lb × 5')).toBeDefined()
  expect(screen.queryByLabelText('Legacy Press recorded set 2 pounds')).toBeNull()
})
