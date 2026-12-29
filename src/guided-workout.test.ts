import { expect, test } from 'vitest'
import { getGuide, guidedActualEntry, guideSteps, movePrevious, navigateDraft, recordSet, skipSets, startGuidedWorkout, upcomingExercises } from './guided-workout'
import { formatSet, type Plan } from './workouts'

const plan: Plan = { id: 'up-next-unit', version: 1, name: 'Preview fixture', weekday: 1, demo: true, exercises: [
  { id: 'row', name: 'Row', sets: [20, 25, 30, 35].map(pounds => ({ kind: 'weight', pounds, reps: 8 })) },
  { id: 'empty', name: 'Empty station', sets: [] },
  { id: 'row-later', name: 'Row', sets: [{ kind: 'machine', position: 'P9', reps: 12 }] },
  { id: 'hold', name: 'Side plank', sets: [{ kind: 'hold', seconds: 35, perSide: true }] },
] }

test('groups unrecorded targets in order and retains original set and exercise numbers after revisiting skips', () => {
  let session = startGuidedWorkout(plan, '2026-12-07')
  session = skipSets(recordSet(session, { kind: 'weight', pounds: 19, reps: 7 }, true), 'set', '')
  session = recordSet(session, { kind: 'weight', pounds: 28, reps: 6 }, true)
  for (let move = 0; move < 3; move++) session = movePrevious(session)

  const guide = getGuide(session)
  const original = structuredClone(guide)
  const steps = guideSteps(guide)
  const upcoming = upcomingExercises(guide, steps[guide.cursor])
  expect(upcoming.map(group => [group.exerciseNumber, session.exercises[group.exerciseIndex].name,
    group.sets.map(set => [set.number, formatSet(set.target)])])).toEqual([
    [1, 'Row', [[4, '35 lb × 8']]],
    [2, 'Row', [[1, 'P9 × 12']]],
    [3, 'Side plank', [[1, '35 sec per side']]],
  ])
  expect(guide).toEqual(original)
  expect(upcomingExercises(guide, steps.at(-1)!)).toEqual([])
})

test('omits fully skipped later exercises and retains unverified legacy prefills', () => {
  const guide = getGuide(startGuidedWorkout(plan, '2026-12-07'))
  const [skipped] = guide.sets[2]
  skipped.outcome = { status: 'skipped' }
  const [copied] = guide.sets[3]
  copied.prefillSource = 'copied'
  copied.outcome = { status: 'recorded', actual: copied.target }

  expect(upcomingExercises(guide, guideSteps(guide)[3])).toEqual([
    { exerciseIndex: 3, exerciseNumber: 3, sets: [{ number: 1, target: copied.target }] },
  ])
})

test('a dated suggestion requires a valid prescribed load and repetitions, with no prior outcome or prefill', () => {
  const date = '2026-12-07'
  const session = startGuidedWorkout({ ...plan, workoutDate: date }, date)
  const draft = { session, suggestDatedActuals: true } as const
  const step = getGuide(session).sets[0][0]
  expect(guidedActualEntry(draft, step)).toMatchObject({ suggested: true, initiallyEmpty: false })
  expect(guidedActualEntry({ session }, step)).toMatchObject({ suggested: false, initiallyEmpty: true })
  for (const target of [
    { kind: 'machine', position: 'P', reps: 8 },
    { kind: 'weight', pounds: 20, reps: NaN },
    { kind: 'weight', pounds: -1, reps: 6 },
    { kind: 'hold', seconds: 30 },
  ] as const) {
    expect(guidedActualEntry(draft, { target })).toMatchObject({ suggested: false, initiallyEmpty: true })
  }
  expect(guidedActualEntry(draft, { ...step, prefillSource: 'draft' }).suggested).toBe(false)
  expect(guidedActualEntry(draft, { ...step, outcome: { status: 'skipped' } }).suggested).toBe(false)
})

test('skipping a whole exercise discards only the parked edits it crosses', () => {
  const session = startGuidedWorkout(plan, '2026-12-07')
  const parkedFields = { 2: { pounds: '' }, 4: { position: 'P10' }, 5: { seconds: '37' } }
  const next = navigateDraft({ session, parkedFields }, skipSets(session, 'exercise', ''))
  expect(next.fields).toEqual({ position: 'P10' })
  expect(next.parkedFields).toEqual({ 5: { seconds: '37' } })
  expect(getGuide(next.session).sets[0].every(set => set.outcome?.status === 'skipped')).toBe(true)
  expect(next.session.exercises.every(exercise => exercise.sets.length === 0)).toBe(true)
})
