import 'fake-indexeddb/auto'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import legWeek from '../tests/fixtures/leg-prescriptions.tsv?raw'
import App from './App'
import { draftKey, startGuidedWorkout, type WorkoutDraft } from './guided-workout'
import { sheetsHeaders, sheetsLegacyHeaders, sheetsTsv } from './sheets-export'
import { inspectSheetsOccurrence } from './sheets-week-import'
import { openDatabase, SessionStore } from './storage'
import { planSchema, sessionSchema } from './sync'
import { SyncStore } from './sync-store'
import { createPlan, createSession, demoPlan, formatCompactSet, formatSet, plannedSets } from './workouts'

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks() })

const date = '2026-11-26'
const otherDate = '2026-11-27'
const importAction = 'Import from Google Sheets'
const target = { kind: 'weight', pounds: 46, reps: 10, perSide: true } as const
const actual = { ...target, pounds: 99, reps: 2 }
const sheet = sheetsTsv([
  sheetsLegacyHeaders,
  ['CURRENT WEEK', '2026-11-09', 'Mon', 'DB Split Squat', formatCompactSet(target), formatCompactSet(actual), '4+', 'Tight', 'Sore knee', 'Slow down'],
  ['CURRENT WEEK', '2026-11-09', 'Mon', 'Side Plank', '35 sec per side | Easy cooldown', '44 sec', '', '', '', ''],
  ['CURRENT WEEK', '2026-11-09', 'Mon', 'Optional cooldown', '', '', '', '', '', ''],
])

function workoutStore() {
  const name = `import-${crypto.randomUUID()}`
  return new SessionStore(() => openDatabase(name))
}

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const click = (name: string | RegExp) => fireEvent.click(button(name))
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const valueOf = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value

async function selectDateAndDay(day: '1' | '2', value = date) {
  await waitFor(() => expect(button(importAction).disabled).toBe(false))
  change('Workout date', value)
  change('Workout weekday', day)
}

function reviewSheet(carryNotes = false) {
  click(importAction)
  change('Paste Google Sheets cells', sheet)
  click('Preview import')
  if (carryNotes) fireEvent.click(screen.getByRole('checkbox', { name: 'Carry forward Coach Notes' }))
  click('Review and edit exercises')
}

test('daily preview flags a likely typo only for the selected source and keeps genuine text', async () => {
  const store = workoutStore()
  render(<App store={store} />)
  await selectDateAndDay('1', '2031-04-07')
  click(importAction)
  change('Paste Google Sheets cells', sheetsTsv([sheetsHeaders, [
    'CURRENT WEEK', '', 'Mon', 'Squat', '21 lb x ten | Easy pace', '21.00lbsx10 | Easy pace', '', '', '', '', '', '21 lb x 10 if comfortable.',
  ]]))
  click('Preview import')
  expect(screen.getByText(/Check Squat, set 1/).textContent).toContain('21 lb x 10')
  expect(screen.getAllByText('Freeform · one text box')).toHaveLength(2)
  fireEvent.click(screen.getByRole('radio', { name: 'Use Actual values' }))
  expect(screen.queryByText(/Check Squat/)).toBeNull()
  expect(screen.getByText('1 set uses a single text box.')).toBeDefined()
  click('Review and edit exercises')
  expect(valueOf('Squat set 1 pounds')).toBe('21')
  expect(valueOf('Squat set 1 reps')).toBe('10')
  expect(valueOf('Squat set 2 performance')).toBe('Easy pace')
  expect(valueOf('Exercise Instructions for Squat')).toBe('21 lb x 10 if comfortable.')
})

test('reviews and saves flexible prescriptions for all seven days with no extra confirmation', async () => {
  const store = workoutStore()
  render(<App store={store} />)
  await selectDateAndDay('1', '2031-04-07')
  click(importAction)
  change('Paste Google Sheets cells', legWeek)
  click('Preview import')
  expect(screen.getByText(/Check Circuit, set 2/).closest('details')).toBeNull()
  click('Review and edit exercises')
  for (const name of ['Goblet squat', 'Step up', 'Deadlift', 'Calf raise', 'Lunge']) {
    for (const number of [1, 2]) {
      const heavier = name === 'Goblet squat' && number === 2
      const decimal = name === 'Goblet squat' || name === 'Lunge'
      const perSide = name === 'Lunge' && number === 2 ? ' per side' : ''
      expect(valueOf(`${name} set ${number} pounds`)).toBe(heavier ? '25' : decimal ? '21.5' : '21')
      expect(valueOf(`${name} set ${number} reps${perSide}`)).toBe(heavier ? '8' : '10')
    }
  }
  expect(valueOf('Leg extension set 1 machine position')).toBe('P9')
  expect(valueOf('Leg extension set 2 reps per side')).toBe('8')
  click('Confirm week import')
  await screen.findByText('Imported 7 workout plans.')
  const plans = (await store.plans()).filter(plan => plan.workoutDate)
  expect(plans).toHaveLength(7)
  const circuit = plans.find(plan => plan.weekday === 0)!.exercises[0]
  expect(circuit.instructions).toBe('Use 21 lb x 10 as a guide only.')
  expect(plannedSets(circuit)).toEqual(['3x8', '21 lb x ten', 'Easy pace'].map(value => ({ kind: 'freeform', value })))
  click('Start Workout')
  expect(valueOf('Goblet squat set 1 pounds')).toBe('21.5')
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe('0')
  click('Next Set')
  expect(valueOf('Goblet squat set 2 reps')).toBe('8')
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe('1')
})

test('validates paste, previews the destination and targets, and saves edits only on confirmation', async () => {
  const store = workoutStore()
  const completed = await store.complete(createSession(demoPlan, date))
  const first = render(<App store={store} />)
  await selectDateAndDay('2')
  click(importAction)
  change('Paste Google Sheets cells', 'Incomplete row')
  click('Preview import')
  expect(screen.getByRole('alert').textContent).toContain('Line 1 has 1 columns')
  expect(screen.queryByRole('button', { name: 'Review and edit exercises' })).toBeNull()
  change('Paste Google Sheets cells', sheet)
  click('Preview import')
  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Use Target values' }).checked).toBe(true)
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Carry forward Coach Notes' }).checked).toBe(false)
  expect(screen.getByRole('status').textContent).toBe('3 exercises ready to review.')
  expect(screen.getByText('Mon · 2026-11-09')).toBeDefined()
  expect(screen.getByText(`Tue · ${date}`)).toBeDefined()
  expect(screen.getByText(/spreadsheet date and day differ/)).toBeDefined()
  expect(screen.getByText(formatSet(target))).toBeDefined()
  expect(screen.getByText('Easy cooldown')).toBeDefined()
  expect(screen.getByText('No targets')).toBeDefined()
  expect(within(screen.getByRole('region', { name: 'Exercises and targets' })).queryByText(/99 lb|Sore knee|Slow down/)).toBeNull()
  change('Paste Google Sheets cells', `${sheet}\n`)
  expect(screen.queryByRole('button', { name: 'Review and edit exercises' })).toBeNull()
  click('Preview import')
  click('Review and edit exercises')
  expect(screen.getByText(/Confirming will save a one-time plan/).textContent).toContain(`Tue · ${date}`)
  change('Exercise 1 name', 'Rear-foot elevated split squat')
  change('Rear-foot elevated split squat set 1 pounds', '48.5')
  expect(await store.plans()).toEqual([demoPlan])
  expect(await store.list()).toEqual([completed])
  expect(localStorage.getItem(draftKey)).toBeNull()
  click('Confirm import')
  await screen.findByText(`Workout plan imported for Tue · ${date}.`)

  const [imported] = (await store.plans()).filter(plan => plan.workoutDate)
  expect(imported).toMatchObject({ workoutDate: date, weekday: 2, demo: false })
  expect(imported.exercises.map(exercise => exercise.name)).toEqual(['Rear-foot elevated split squat', 'Side Plank', 'Optional cooldown'])
  expect(plannedSets(imported.exercises[0])).toEqual([{ kind: 'weight', pounds: 48.5, reps: 10, perSide: true }])
  expect((await store.plans()).find(plan => plan.demo)).toEqual(demoPlan)
  expect(await store.list()).toEqual([completed])
  const operation = (await new SyncStore(store.open).batch()).find(operation => operation.recordId === imported.id)
  expect(operation?.type).toBe('put')
  expect(planSchema.parse(operation && 'value' in operation && operation.value)).toEqual(imported)

  first.unmount()
  render(<App store={store} />)
  await selectDateAndDay('2')
  expect(screen.getByRole('heading', { name: /Imported workout/ })).toBeDefined()
  expect(screen.getByText(formatSet({ ...target, pounds: 48.5 }))).toBeDefined()
  change('Workout date', otherDate)
  expect(screen.getByRole('heading', { name: 'No workout planned' })).toBeDefined()
  change('Workout date', date)
  change('Workout weekday', '1')
  expect(screen.getByRole('heading', { name: 'DEMO Monday' })).toBeDefined()
  change('Workout weekday', '2')
  click('Edit this date')
  expect(valueOf('Exercise 1 name')).toBe('Rear-foot elevated split squat')
  click('Cancel')
  click('Start Workout')
  expect(screen.getByRole('heading', { name: 'Rear-foot elevated split squat' })).toBeDefined()
  // A new dated set suggests the reviewed target before any actual is recorded.
  expect(valueOf('Rear-foot elevated split squat set 1 pounds')).toBe('48.5')
  expect(valueOf('Rear-foot elevated split squat set 1 reps per side')).toBe('10')
  expect(screen.getByText(/Suggested from the plan/)).toBeDefined()
  fireEvent.click(screen.getByText('Exercise feedback'))
  expect(screen.getAllByRole<HTMLInputElement>('radio').every(input => !input.checked)).toBe(true)
  expect(valueOf('Pain/Notes')).toBe('')
  change('Rear-foot elevated split squat set 1 reps per side', '')
  click('Next Exercise')
  expect(screen.getByRole('alert').textContent).toContain('Enter nonnegative measurements')
  expect(valueOf('Rear-foot elevated split squat set 1 reps per side')).toBe('')
  expect(screen.getByRole('progressbar', { name: 'Sets recorded or skipped' }).getAttribute('value')).toBe('0')
  const draft: WorkoutDraft = JSON.parse(localStorage.getItem(draftKey)!)
  expect(draft.session).toMatchObject({ date, planWeekday: 2, planId: imported.id, demo: false })
  expect(draft.session.exercises.every(exercise => !exercise.sets.length && !exercise.feedback)).toBe(true)
  expect(draft.session.guidance?.sets.flat().every(set => !set.outcome)).toBe(true)
  expect(sessionSchema.parse(draft.session)).toEqual(draft.session)
  expect(await store.list()).toEqual([completed])
})

test.each([false, true])('Actual values start a fresh draft with carry notes=%s after reload', async carryNotes => {
  const store = workoutStore()
  const completed = await store.complete(createSession(demoPlan, date))
  const first = render(<App store={store} />)
  await selectDateAndDay('1')
  click(importAction)
  change('Paste Google Sheets cells', sheet)
  click('Preview import')
  const preview = within(screen.getByRole('region', { name: 'Exercises and targets' }))
  fireEvent.click(preview.getByRole('radio', { name: 'Use Actual values' }))
  expect(preview.getByText(formatSet(actual))).toBeDefined()
  expect(preview.queryByText(formatSet(target))).toBeNull()
  const carry = preview.getByRole('checkbox', { name: 'Carry forward Coach Notes' })
  fireEvent.click(carry)
  expect(preview.getByText('Slow down')).toBeDefined()
  if (!carryNotes) fireEvent.click(carry)
  expect(preview.queryByText('Slow down') !== null).toBe(carryNotes)
  click('Review and edit exercises')
  expect(valueOf('DB Split Squat set 1 pounds')).toBe('99')
  expect(screen.queryByText('Slow down') !== null).toBe(carryNotes)
  click('Confirm import')
  await screen.findByRole('heading', { name: /Imported workout/ })
  first.unmount()

  render(<App store={store} />)
  await selectDateAndDay('1')
  click('Start Workout')
  // Imported Actual values become targets. The new session starts with a suggestion and no results.
  expect(valueOf('DB Split Squat set 1 pounds')).toBe('99')
  expect(valueOf('DB Split Squat set 1 reps per side')).toBe('2')
  expect(screen.getByText(/Suggested from the plan/)).toBeDefined()
  fireEvent.click(screen.getByText('Exercise feedback'))
  expect(valueOf('Coach Notes')).toBe(carryNotes ? 'Slow down' : '')
  expect(valueOf('Pain/Notes')).toBe('')
  const { session }: WorkoutDraft = JSON.parse(localStorage.getItem(draftKey)!)
  expect(session.id).not.toBe(completed.id)
  expect(session.exercises.map(exercise => exercise.sets)).toEqual([[], [], []])
  expect(session.exercises.map(exercise => exercise.feedback)).toEqual([
    carryNotes ? { coachNotes: 'Slow down' } : undefined, undefined, undefined,
  ])
  expect(session.guidance).toEqual({ cursor: 0, source: 'plan', sets: [
    [{ target: actual }], [{ target: { kind: 'hold', seconds: 44 } }], [],
  ] })
  expect(await store.list()).toEqual([completed])
})

test('cancels reviewed imports, protects recovered drafts, and rechecks active sessions at confirmation', async () => {
  const store = workoutStore()
  const first = render(<App store={store} />)
  await selectDateAndDay('1')
  reviewSheet(true)
  click('Cancel')
  expect(screen.getByRole('dialog', { name: 'Discard unsaved editor changes?' })).toBeDefined()
  click('OK')
  expect(await store.plans()).toEqual([demoPlan])

  click('Start Workout')
  change('DB Deadlift set 1 pounds', '52')
  const draft = localStorage.getItem(draftKey)
  first.unmount()
  render(<App store={store} />)
  await waitFor(() => expect(button('Discard unsaved changes').disabled).toBe(false))
  click(/Tue\s*No plan/)
  await waitFor(() => expect(button(importAction).disabled).toBe(true))
  expect(localStorage.getItem(draftKey)).toBe(draft)
  click(/Mon\s*Strength/)
  expect(valueOf('DB Deadlift set 1 pounds')).toBe('52')
  click('Discard unsaved changes')
  click('OK')

  change('Workout weekday', '1')
  reviewSheet()
  const active = await act(() => store.save(startGuidedWorkout(demoPlan, date)))
  click('Confirm import')
  await screen.findByText(/An active workout exists for this date and day/)
  click('Cancel')
  click('OK')
  expect(button(importAction).disabled).toBe(true)
  expect(await store.list()).toEqual([active])
  expect(await store.plans()).toEqual([demoPlan])
  change('Workout weekday', '2')
  expect(button(importAction).disabled).toBe(false)
  reviewSheet()
  click('Confirm import')
  await screen.findByText(`Workout plan imported for Tue · ${date}.`)
  expect(await store.list()).toEqual([active])
})

test('a reviewed reimport replaces only its one-time plan and rejects a stale confirmation', async () => {
  const store = workoutStore()
  render(<App store={store} />)
  await selectDateAndDay('1')
  reviewSheet(true)
  click('Confirm import')
  await screen.findByText(`Workout plan imported for Mon · ${date}.`)
  const [original] = (await store.plans()).filter(plan => plan.workoutDate)
  expect(original.exercises[0].coachNotes).toBe('Slow down')
  click(importAction)
  expect(screen.getByText(/Confirming will replace the one-time plan/).textContent).toContain(date)
  change('Paste Google Sheets cells', sheet)
  click('Preview import')
  click('Review and edit exercises')
  change('Exercise 1 name', 'Reimported squat')
  expect((await store.plans()).find(plan => plan.id === original.id)).toEqual(original)
  click('Confirm import')
  await screen.findByText('Reimported squat')
  const [replacement] = (await store.plans()).filter(plan => plan.workoutDate)
  expect(replacement.id).toBe(original.id)
  expect(replacement.exercises[0].coachNotes).toBeUndefined()
  expect((await store.plans()).find(plan => plan.demo)).toEqual(demoPlan)
  await expect(store.saveImportedPlan(original, original)).rejects.toThrow('plan for this date and day changed')
})

test('keeps muscle assignments through blank-cell and omitted-column imports into the selected calendar date', async () => {
  const store = workoutStore()
  const recurring = structuredClone(demoPlan)
  recurring.exercises[0].musclesSource = 'glutes:high, hamstrings:medium'
  recurring.exercises[1].musclesSource = 'raw legacy metadata'
  await store.ensurePlan(recurring)
  render(<App store={store} />)
  await waitFor(() => expect(button(importAction).disabled).toBe(false))
  const monday = '2026-11-30'
  change('Workout date', monday)
  const rows = [
    ['CURRENT WEEK', '', 'Mon', 'DB Deadlift', '46 lb×10', '', '', '', '', ''],
    ['CURRENT WEEK', '', 'Mon', 'Leg Extension', 'P9×12', '', '', '', '', ''],
  ]

  async function saveImport(tsv: string) {
    click(importAction)
    change('Paste Google Sheets cells', tsv)
    click('Preview import')
    expect(screen.getByText('Mon · Date omitted')).toBeDefined()
    expect(screen.queryByText(/spreadsheet date.*differ/)).toBeNull()
    const preview = within(screen.getByRole('region', { name: 'Exercises and targets' }))
    expect(preview.getByText('Muscle targets: glutes:high, hamstrings:medium')).toBeDefined()
    click('Review and edit exercises')
    click('Confirm import')
    await screen.findByText(`Workout plan imported for Mon · ${monday}.`)
    const [plan] = (await store.plans()).filter(plan => plan.workoutDate)
    expect(plan).toMatchObject({ workoutDate: monday, weekday: 1 })
    expect(plan.exercises.map(exercise => exercise.musclesSource)).toEqual(['glutes:high, hamstrings:medium', 'raw legacy metadata'])
    return plan
  }

  const first = await saveImport(sheetsTsv([sheetsHeaders, ...rows.map(row => [...row, ''])]))
  const second = await saveImport(sheetsTsv([sheetsLegacyHeaders, ...rows].map(row => row.filter((_, index) => index !== 1))))
  expect(second.id).toBe(first.id)
  expect((await store.plans()).find(plan => plan.demo)).toEqual(recurring)
})

const weekRows = sheetsTsv([
  sheetsHeaders,
  ['CURRENT WEEK', '', 'Sun', 'Side plank', '30 sec', '', '', '', '', '', '', 'Keep your hips stacked.'],
  ['CURRENT WEEK', '', 'Monday', 'DB Deadlift', formatCompactSet(target), '', '', '', '', '', 'glutes:high', 'Stand tall.'],
  ['CURRENT WEEK', date, 'Wed', 'Press', '30 sec', '', '', '', '', '', '', ''],
  ['CURRENT WEEK', '2026-11-23', 'Mon', 'Warmup', '20 sec', '', '', '', '', '', '', 'Breathe slowly.'],
])

test('previews dates and the existing occurrence, requires replacement approval, and saves all workouts with edited instructions', async () => {
  const store = workoutStore()
  const prior = createPlan({ name: 'Earlier press', workoutDate: date, weekday: 3, demo: false,
    exercises: [{ id: 'press', name: 'Press', sets: [], instructions: 'Use a light grip.' }] })
  await store.ensurePlan(prior)
  const app = render(<App store={store} />)
  await waitFor(() => expect(button(importAction).disabled).toBe(false))
  change('Workout date', '2026-11-24')
  click(importAction)
  change('Paste Google Sheets cells', weekRows)
  click('Preview import')
  expect(screen.getByText('Selected week · 2026-11-23 through 2026-11-29')).toBeDefined()
  expect(screen.getAllByRole('heading', { level: 4 }).map(heading => heading.textContent)).toEqual([
    'Mon · 2026-11-23', 'Wed · 2026-11-26', 'Sun · 2026-11-29',
  ])
  expect(screen.getByText(/Date mismatch. 2026-11-26 falls on Thu/)).toBeDefined()
  expect(screen.getByText(/cover this occurrence of DEMO Monday/)).toBeDefined()
  expect(screen.getByText(/One-time plan at this destination · Earlier press/)).toBeDefined()
  expect(button('Review and edit exercises').disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox', { name: 'Replace the listed one-time plans' }))
  change('Week containing', '2026-11-30')
  expect(screen.getByText(/outside the selected week.*2026-11-26/)).toBeDefined()
  expect(screen.getByRole('heading', { name: 'Sun · 2026-12-06' })).toBeDefined()
  expect(button('Review and edit exercises').disabled).toBe(true)
  change('Week containing', '2026-11-24')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Replace the listed one-time plans' }))
  click('Review and edit exercises')
  expect(screen.getByRole('heading', { name: 'Review imported week' })).toBeDefined()
  change('Exercise Instructions for DB Deadlift', 'Stand tall.\nKeep the weights close.')
  change('Exercise Instructions for Warmup', '')
  expect(await store.plans()).toHaveLength(2)
  click('Confirm week import')
  await screen.findByText('Imported 3 workout plans.')
  expect(screen.getByText('Exercise instructions for DB Deadlift').closest('details')?.open).toBe(false)
  const plans = await store.plans()
  const monday = plans.find(plan => plan.workoutDate === '2026-11-23')!
  expect(monday.exercises.map(exercise => exercise.name)).toEqual(['DB Deadlift', 'Warmup'])
  expect(monday.exercises.map(exercise => exercise.instructions)).toEqual(['Stand tall.\nKeep the weights close.', undefined])
  expect(plans.find(plan => plan.id === prior.id)?.exercises[0].instructions).toBe('Use a light grip.')
  expect(plans.find(plan => plan.id === demoPlan.id)).toEqual(demoPlan)
  const pending = (await new SyncStore(store.open).batch()).find(operation => operation.recordId === monday.id)
  expect(planSchema.parse(pending?.type === 'put' ? pending.value : undefined)).toEqual(monday)
  app.unmount()

  render(<App store={store} />)
  await waitFor(() => expect(button(importAction).disabled).toBe(false))
  change('Workout date', '2026-11-29')
  click('Start Workout')
  expect(screen.getByText('Exercise instructions', { exact: true }).closest('details')?.open).toBe(false)
  expect(sessionSchema.parse(JSON.parse(localStorage.getItem(draftKey)!).session).exercises[0].instructions).toBe('Keep your hips stacked.')
})

test('blocked destinations stop review and an active workout that appears after review prevents the entire import', async () => {
  const store = workoutStore()
  const sunday = createPlan({ ...demoPlan, demo: false, weekday: 0 })
  await store.ensurePlan(sunday)
  await store.save(startGuidedWorkout(sunday, '2026-11-29'))
  render(<App store={store} />)
  await waitFor(() => expect(button(importAction).disabled).toBe(false))
  change('Workout date', '2026-11-24')
  click(importAction)
  change('Paste Google Sheets cells', weekRows)
  click('Preview import')
  expect(screen.getByText('An active workout is saved on this date.')).toBeDefined()
  expect(button('Review and edit exercises').disabled).toBe(true)
  change('Week containing', '2026-11-30')
  expect(button('Review and edit exercises').disabled).toBe(true)
  change('Paste Google Sheets cells', weekRows.replace(date, '').replace('2026-11-23', ''))
  click('Preview import')
  click('Review and edit exercises')
  await act(() => store.save(startGuidedWorkout(sunday, '2026-12-06')))
  const before = await new SyncStore(store.open).batch()
  click('Confirm week import')
  await screen.findByText(/The destination for 2026-12-06 changed or is blocked/)
  expect((await store.plans()).filter(plan => plan.workoutDate)).toEqual([])
  expect(await new SyncStore(store.open).batch()).toEqual(before)
})

test('a Wednesday row dated Thursday protects the Thursday session before preview and at confirmation', async () => {
  const store = workoutStore()
  const thursday = createPlan({ ...demoPlan, weekday: 4, name: 'Thursday strength', demo: false })
  await store.ensurePlan(thursday)
  render(<App store={store} />)
  await waitFor(() => expect(button(importAction).disabled).toBe(false))
  change('Workout date', '2026-11-24')
  click(importAction)
  change('Paste Google Sheets cells', weekRows)
  click('Preview import')
  expect(screen.getByText('Also scheduled · Thursday strength')).toBeDefined()
  click('Review and edit exercises')
  const active = await act(() => store.save(startGuidedWorkout(thursday, date)))
  const sync = new SyncStore(store.open)
  const before = await sync.view()
  click('Confirm week import')
  await screen.findByText(/The destination for 2026-11-26 changed or is blocked/)
  expect(await sync.view()).toEqual(before)
  click('Cancel')
  click('OK')
  click(importAction)
  change('Paste Google Sheets cells', weekRows)
  click('Preview import')
  expect(screen.getByText('Active · Thursday strength')).toBeDefined()
  expect(button('Review and edit exercises').disabled).toBe(true)
  expect(await store.list()).toEqual([active])
})

test('keeps the edited week open for correction when one day exceeds the sync record limit', async () => {
  const store = workoutStore()
  const sync = new SyncStore(store.open)
  render(<App store={store} />)
  await waitFor(() => expect(button(importAction).disabled).toBe(false))
  change('Workout date', '2026-11-24')
  click(importAction)
  change('Paste Google Sheets cells', weekRows)
  click('Preview import')
  click('Review and edit exercises')

  const largeInstructions = '呼吸を整える。'.repeat(1_600)
  const mondayInstructions = 'Exercise Instructions for DB Deadlift'
  const warmupInstructions = 'Exercise Instructions for Warmup'
  const sundayInstructions = 'Exercise Instructions for Side plank'
  change(mondayInstructions, largeInstructions)
  change(warmupInstructions, largeInstructions)
  change(sundayInstructions, 'Exhale slowly.')
  const { plans, pending } = await sync.view()

  click('Confirm week import')
  await screen.findByText(/The plan for 2026-11-23 exceeds the 65,536-byte sync limit/u)
  expect(screen.getByRole('heading', { name: 'Review imported week' })).toBeDefined()
  expect(valueOf(mondayInstructions)).toBe(largeInstructions)
  expect(valueOf(warmupInstructions)).toBe(largeInstructions)
  expect(valueOf(sundayInstructions)).toBe('Exhale slowly.')
  expect(await sync.view()).toMatchObject({ plans, pending })

  change(mondayInstructions, 'Stand tall.')
  change(warmupInstructions, 'Breathe slowly.')
  click('Confirm week import')
  await screen.findByText('Imported 3 workout plans.')
  const sunday = (await store.plans()).find(plan => plan.workoutDate === '2026-11-29')
  expect(sunday?.exercises[0].instructions).toBe('Exhale slowly.')
})

test('rolls back every plan and outbox entry when queuing a later import fails', async () => {
  const store = workoutStore()
  const workouts = ['2026-11-23', '2026-11-29'].map((date, index) => {
    const plan = createPlan({ ...demoPlan, workoutDate: date, weekday: index ? 0 : 1 })
    return { plan, destination: inspectSheetsOccurrence({ date, weekday: plan.weekday }, [], []) }
  })
  const add = IDBObjectStore.prototype.add
  let queued = 0
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, ...args) {
    if (this.name === 'syncOutbox' && ++queued === 2) throw new Error('Synthetic storage failure')
    return add.apply(this, args)
  })
  await expect(store.saveImportedWeek(workouts)).rejects.toThrow('Synthetic storage failure')
  expect(queued).toBe(2)
  expect(await store.plans()).toEqual([])
  expect(await new SyncStore(store.open).batch()).toEqual([])
  expect(await store.saveImportedWeek(workouts)).toHaveLength(2)
})
