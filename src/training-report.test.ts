import { expect, test } from 'vitest'
import 'fake-indexeddb/auto'
import fixture from '../tests/fixtures/training-reports.json'
import { request, transaction } from './database'
import { movePrevious, recordSet, skipSets, startGuidedWorkout } from './guided-workout'
import { journalSchema, localPersonId } from './journal'
import { openDatabase, SessionStore } from './storage'
import { planSchema, sessionSchema } from './sync'
import { readTrainingReport } from './training-report-store'
import { reportDays, trainingReport } from './training-report'
import type { Plan, Session } from './workouts'

const [alex, sam] = fixture.people
const sunday = '2027-01-03'
const sample = {
  date: sunday, personId: alex.id, person: alex, period: 'week' as const,
  plans: fixture.plans.map(row => planSchema.parse(row) as Plan),
  sessions: fixture.sessions.map(row => sessionSchema.parse(row) as Session),
  journals: fixture.journals.map(row => journalSchema.parse(row)),
  associations: new Map(fixture.metadata.map(({ id, people }) => [id, people])),
}
const daily = (markdown: string, label: string) => markdown.split(/^## /m).find(section => section.startsWith(label))

test('a Sunday across the year boundary ends its own Monday–Sunday week; Monday starts the next', () => {
  const report = trainingReport(sample)
  expect(report.filename).toBe('training-week-2026-12-28-to-2027-01-03.md')
  expect(report.markdown.match(/^## \w+, \d{4}-\d{2}-\d{2}$/gm)).toEqual([
    '## Monday, 2026-12-28', '## Tuesday, 2026-12-29', '## Wednesday, 2026-12-30',
    '## Thursday, 2026-12-31', '## Friday, 2027-01-01', '## Saturday, 2027-01-02', '## Sunday, 2027-01-03',
  ])
  const monday = trainingReport({ ...sample, date: '2027-01-04' })
  expect(monday.filename).toBe('training-week-2027-01-04-to-2027-01-10.md')
  expect(monday.markdown.match(/No recorded activity\./g)).toHaveLength(7)
  expect(monday.markdown).toContain('Completed workouts: 0')
  expect(monday.markdown).not.toContain('Goblet Squat')
})

test.each([
  ['2027-03-14', '2027-03-08', '2027-03-15'],
  ['2027-11-07', '2027-11-01', '2027-11-08'],
])('dates stay consecutive through the daylight saving transition on %s', (end, first, next) => {
  const days = reportDays('week', end)
  expect(days.map(day => day.weekday)).toEqual([1, 2, 3, 4, 5, 6, 0])
  expect(days[0].date).toBe(first)
  expect(days[6].date).toBe(end)
  expect(reportDays('week', next)[0].date).toBe(next)
})

test('sessions stay together on their actual date and use historical measurements and prescriptions', () => {
  const { markdown } = trainingReport(sample)
  expect(daily(markdown, 'Monday')).toContain('Monday Strength — Planned (one-time plan)')
  expect(daily(markdown, 'Monday')).not.toContain('Goblet Squat')
  const saved = daily(markdown, 'Sunday')
  expect(saved?.match(/Monday Strength — Completed/g)).toHaveLength(2)
  for (const detail of [
    'Planned weekday: Monday', 'Goblet Squat', 'Target 40 lb × 8 · Actual 35 lb × 7',
    'Target 40 lb × 8 · Skipped (Time ran short.)', 'Target 30 sec per side · Actual 25 sec per side',
    'Historical targets unavailable.', 'Actual set 1: 20 lb × 6', 'Muscle targets: quadriceps:high',
    'RIR: 2', 'Mobility feedback: Tight', 'Knee stiff initially.  \n  Eased during warm-up.', 'Pause at the bottom.',
  ]) expect(saved).toContain(detail)
  expect(saved).not.toMatch(/99 lb|Updated Squat/)
  expect(trainingReport({ ...sample, sessions: [...sample.sessions].reverse(), plans: [...sample.plans].reverse() }).markdown).toBe(markdown)
  expect(trainingReport({ ...sample, period: 'day' }).filename).toBe('training-day-2027-01-03.md')
  expect(trainingReport({ ...sample, period: 'day' }).markdown.match(/^## .+$/gm)).toEqual(['## Sunday, 2027-01-03'])
})

test('counts only recorded sets, distinguishes unfinished and planned work, and keeps rest days', () => {
  const { markdown } = trainingReport(sample)
  expect(markdown).toContain('- Completed workouts: 2\n- Training days: 2\n- Recorded exercises: 5\n- Completed sets: 5')
  expect(daily(markdown, 'Wednesday')).toContain('Wednesday Accessories — In progress')
  expect(daily(markdown, 'Wednesday')).toContain('Target P8 × 12 · Actual P7 × 9')
  expect(daily(markdown, 'Wednesday')).toContain('Target Blue band × 10 per side · Unrecorded')
  expect(daily(markdown, 'Thursday')).toContain('Thursday Mobility — Planned (one-time plan)')
  expect(daily(markdown, 'Thursday')).toContain('Target set 1: 12 kg × 20 m')
  expect(daily(markdown, 'Friday')).toContain('No recorded activity.')
  expect(daily(markdown, 'Saturday')).toContain('No recorded activity.')
})

test.each(['day', 'week'] as const)('exports planned or saved exercise instructions in a %s report', period => {
  const plan = { ...sample.plans[0], id: 'instruction-plan', weekday: 0 as const, workoutDate: sunday, demo: false, exercises: [{
    id: 'instructions', name: 'Plank', sets: [{ kind: 'hold' as const, seconds: 25 }], instructions: 'Updated cue.',
  }] }
  const session = startGuidedWorkout({ ...plan, exercises: [{ ...plan.exercises[0], instructions: 'Original cue.\nExhale slowly.' }] }, sunday)
  const input = { ...sample, personId: localPersonId, period, plans: [plan] }
  expect(trainingReport({ ...input, sessions: [] }).markdown).toContain('Exercise instructions: Updated cue.')
  const saved = trainingReport({ ...input, sessions: [session] }).markdown
  expect(saved).toContain('Exercise instructions: Original cue.  \n  Exhale slowly.')
  expect(saved).not.toContain('Updated cue.')
})

test('keeps legacy targets after resuming, advancing and saving an unverified active session', async () => {
  const fixtureSession = sample.sessions.find(session => session.id === 'legacy-resume')!
  const legacy = { ...fixtureSession, exercises: [fixtureSession.exercises[1]] }
  const store = new SessionStore(() => openDatabase('training-report-legacy-resume'))
  await store.save({ ...legacy, revision: 0 })
  const before = (await store.reopen(legacy.id))!
  const { markdown } = trainingReport({ ...sample, plans: [], sessions: [before] })
  expect(markdown).toContain('Saved workout (strength) — In progress')
  expect(markdown).toContain('Target set 1: Bodyweight × 8')
  expect(markdown).toContain('Saved set (completion unverified) 1: 20 lb × 6')
  expect(markdown).toContain('- Training days: 0\n- Recorded exercises: 0\n- Completed sets: 0')

  await store.save(recordSet(before, before.exercises[0].sets[0], true))
  const after = (await store.reopen(legacy.id))!
  expect(after.guidance?.cursor).toBe(1)
  expect(after.revision).toBe(before.revision + 1)
  for (const period of ['day', 'week'] as const) {
    const { markdown } = trainingReport({ ...sample, period, plans: [], sessions: [after] })
    expect(markdown).toContain('- Target set 1: Bodyweight × 8\n- Set 1: Actual 20 lb × 6')
    expect(markdown).not.toContain('Target 20 lb × 6')
    if (period === 'week') expect(markdown).toContain('- Training days: 1\n- Recorded exercises: 1\n- Completed sets: 1')
  }
})

test('partial saves confirm only advanced legacy sets and preserve unavailable targets in both report periods', async () => {
  const fixtureSession = sample.sessions.find(session => session.id === 'legacy-resume')!
  const legacy = { ...fixtureSession, exercises: [fixtureSession.exercises[0]] }
  const store = new SessionStore(() => openDatabase('training-report-legacy-partial-save'))
  const before = await store.save({ ...legacy, revision: 0 })
  const [first, second] = legacy.exercises[0].sets
  await store.save(recordSet(before, first, true))
  const after = (await store.reopen(legacy.id))!
  expect(sessionSchema.parse(after)).toEqual(after)

  for (const period of ['day', 'week'] as const) {
    const getReport = (session: Session) => trainingReport({ ...sample, period, plans: [], sessions: [session] }).markdown
    const initial = getReport(before)
    const resumed = getReport(after)
    expect(initial).toContain('Historical targets unavailable.')
    expect(initial).toContain('- Saved set (completion unverified) 1: 20 lb × 6\n- Saved set (completion unverified) 2: 25 lb × 5')
    expect(resumed).toContain('- Historical targets unavailable.\n- Set 1: Actual 20 lb × 6\n- Saved set (completion unverified) 2: 25 lb × 5')
    expect(resumed).not.toMatch(/Target (20 lb|25 lb)|Actual 25 lb/)
    if (period === 'week') {
      expect(initial).toContain('- Completed sets: 0\n')
      expect(resumed).toContain('- Completed sets: 1\n')
    }
  }
  expect(after.guidance?.cursor).toBe(1)
  expect(after.exercises[0].sets).toEqual([first])
  const confirmed = recordSet(after, second, true)
  expect(confirmed.exercises[0].sets).toEqual([first, second])
  expect(trainingReport({ ...sample, sessions: [confirmed] }).markdown).toContain('- Completed sets: 2\n')
})

test('an explicit unchanged confirmation survives reload and adds exactly one completed set', async () => {
  // The old getGuide copied both values into targets and recorded outcomes before
  // the user advanced the first set and saved. Load that output without re-saving.
  const snapshot = sample.sessions.find(session => session.id === 'legacy-baseline-partial')!
  const store = new SessionStore(() => openDatabase('training-report-baseline-partial'))
  await transaction(store.open, ['sessions'], 'readwrite', tx => request(tx.objectStore('sessions').add(snapshot)))
  const stored = (await store.reopen(snapshot.id))!
  const getReport = async (period: 'day' | 'week') => (await readTrainingReport(store.open, period, sunday, 'local')).markdown
  for (const period of ['day', 'week'] as const) {
    const markdown = await getReport(period)
    expect(markdown).toContain([
      '- Historical targets unavailable.',
      '- Saved set (completion unverified) 1: 20 lb × 6',
      '- Saved set (completion unverified) 2: 25 lb × 5',
    ].join('\n'))
    expect(markdown).not.toMatch(/Target (20 lb|25 lb)|Actual (20 lb|25 lb)|Actual set/)
    if (period === 'week') {
      expect(markdown).toContain('- Training days: 0\n- Recorded exercises: 0\n- Completed sets: 0')
      expect(markdown).toContain('2 sets have unverified completion and are excluded from these totals.')
    }
  }
  expect(await store.reopen(snapshot.id)).toEqual(snapshot)

  const second = stored.exercises[0].sets[1]
  const confirmed = await store.save(recordSet(stored, second, true))
  const reopened = (await new SessionStore(store.open).reopen(snapshot.id))!
  expect(sessionSchema.parse(reopened)).toEqual(confirmed)
  expect(reopened.exercises[0].sets).toEqual([second])
  for (const period of ['day', 'week'] as const) {
    const markdown = await getReport(period)
    expect(markdown).toContain([
      '- Historical targets unavailable.',
      '- Saved set (completion unverified) 1: 20 lb × 6',
      '- Set 2: Actual 25 lb × 5',
    ].join('\n'))
    expect(markdown).not.toMatch(/Target (20 lb|25 lb)|Actual 20 lb/)
    if (period === 'week') expect(markdown).toContain('- Completed sets: 1\n')
  }
  expect(await store.reopen(snapshot.id)).toEqual(confirmed)
})

test('an already-recovered baseline draft keeps its confirmed actual and labels the untouched prefill', async () => {
  const snapshot = sample.sessions.find(session => session.id === 'recovered-baseline-draft')!
  const store = new SessionStore(() => openDatabase('training-report-baseline-recovered-draft'))
  await transaction(store.open, ['sessions'], 'readwrite', tx => request(tx.objectStore('sessions').add(snapshot)))
  for (const period of ['day', 'week'] as const) {
    const { markdown } = await readTrainingReport(store.open, period, sunday, 'local')
    expect(markdown).toContain([
      '- Historical targets unavailable.',
      '- Set 1: Actual 15 lb × 8',
      '- Draft prefill (completion unverified) 2: 20 lb × 5',
    ].join('\n'))
    expect(markdown).not.toMatch(/Target (15 lb|20 lb)|Actual 20 lb/)
    if (period === 'week') expect(markdown).toContain('- Completed sets: 1\n')
  }
  expect(await store.reopen(snapshot.id)).toEqual(snapshot)
})

test('keeps explicit old prescriptions, skips and changed actuals even when other guided outcomes are ambiguous', () => {
  const snapshot = structuredClone(sample.sessions.find(session => session.id === 'legacy-baseline-partial')!)
  snapshot.exercises[0].prescription = [{ kind: 'bodyweight', reps: 8 }]
  const first = snapshot.guidance!.sets[0][0]
  first.outcome = { status: 'recorded', actual: { kind: 'weight', pounds: 22, reps: 6 } }
  snapshot.exercises[0].sets[0] = { kind: 'weight', pounds: 22, reps: 6 }
  const report = () => trainingReport({ ...sample, plans: [], sessions: [snapshot] }).markdown
  expect(report()).toContain('- Target set 1: Bodyweight × 8')
  expect(report()).toContain('- Set 1: Actual 22 lb × 6')
  expect(report()).toContain('- Saved set (completion unverified) 2: 25 lb × 5')
  expect(report()).toContain('- Completed sets: 1')
  snapshot.guidance!.sets[0][1].outcome = { status: 'skipped', reason: 'Shoulder tightness' }
  snapshot.exercises[0].sets.pop()
  expect(report()).toContain('- Set 2: Skipped (Shoulder tightness)')
  expect(report()).toContain('- Saved set value 2 (prescription unverified): 25 lb × 5')
  expect(report()).not.toContain('excluded from these totals.')
})

test('counts equal targets and actuals in a modern recurring workout even after moving the cursor back', () => {
  const [plan] = sample.plans
  const { workoutDate, ...recurring } = plan
  expect(workoutDate).toBeDefined()
  const session = startGuidedWorkout(recurring, sunday)
  const recorded = movePrevious(recordSet(session, plan.exercises[0].sets[0], true))
  const { markdown } = trainingReport({ ...sample, personId: 'local', plans: [], sessions: [sessionSchema.parse(recorded) as Session] })
  expect(markdown).toContain('Target 99 lb × 5 · Actual 99 lb × 5')
  expect(markdown).toContain('- Completed sets: 1')
  expect(markdown).not.toContain('unverified')
})

test.each(['record', 'skip'] as const)('keeps an older recurring guide’s targets and actuals after %s and reload', async action => {
  const first = { kind: 'weight', pounds: 20, reps: 6 } as const
  const second = { kind: 'weight', pounds: 25, reps: 5 } as const
  const snapshot = sessionSchema.parse({
    id: 'baseline-recurring', version: 1, planId: 'strength', planWeekday: 1, date: sunday,
    demo: false, revision: 1, status: 'active',
    exercises: [{ id: 'press', name: 'Dumbbell Press', sets: [first] }],
    guidance: { cursor: 1, sets: [[{ target: first, outcome: { status: 'recorded', actual: first } }, { target: second }]] },
  })
  const store = new SessionStore(() => openDatabase(`training-report-baseline-recurring-${action}`))
  await transaction(store.open, ['sessions'], 'readwrite', tx => request(tx.objectStore('sessions').add(snapshot)))
  const getReport = async (period: 'day' | 'week') => (await readTrainingReport(store.open, period, sunday, 'local')).markdown
  expect(await getReport('week')).toContain('- Completed sets: 1\n')
  expect(await getReport('day')).toContain('Target 25 lb × 5 · Unrecorded')
  const stored = (await store.reopen(snapshot.id))!
  expect(stored).toEqual(snapshot)

  const updated = action === 'record' ? recordSet(stored, second, true) : skipSets(stored, 'set', 'Time ran short.')
  await store.save(updated)
  const reopened = (await new SessionStore(store.open).reopen(snapshot.id))!
  const dayReport = await getReport('day')
  expect(dayReport).toContain('Target 20 lb × 6 · Actual 20 lb × 6')
  expect(dayReport).toContain(`Target 25 lb × 5 · ${action === 'record' ? 'Actual 25 lb × 5' : 'Skipped (Time ran short.)'}`)
  expect(dayReport).not.toContain('unverified')
  expect(await getReport('week')).toContain(`- Completed sets: ${action === 'record' ? 2 : 1}\n`)
  expect(reopened.guidance?.source).toBe('plan')
  expect(reopened.exercises[0].sets).toEqual(action === 'record' ? [first, second] : [first])
})

test('lists the entire prescription and guided outcomes separately when their lengths differ', () => {
  const legacy = sample.sessions.find(session => session.id === 'legacy-resume')!
  const base = legacy.exercises[1]
  const actual = base.sets[0]
  const resumed = skipSets(recordSet({
    ...legacy, exercises: [{ ...base, sets: [actual, actual], prescription: [
      { kind: 'bodyweight', reps: 8 }, { kind: 'bodyweight', reps: 9 }, { kind: 'bodyweight', reps: 10 },
    ] }],
  }, actual, true), 'set', 'Time ran short.')
  const { markdown } = trainingReport({ ...sample, plans: [], sessions: [resumed] })
  expect(markdown).toContain([
    '- Target set 1: Bodyweight × 8', '- Target set 2: Bodyweight × 9', '- Target set 3: Bodyweight × 10',
    '- Set 1: Actual 20 lb × 6', '- Saved set value 2 (prescription unverified): 20 lb × 6', '- Set 2: Skipped (Time ran short.)',
  ].join('\n'))
  expect(markdown).toContain('- Completed sets: 1')
})

test('exports only the selected person’s journal and eligible records, and excludes demo data', () => {
  const { markdown } = trainingReport(sample)
  expect(markdown).toContain('Person: Alex')
  expect(daily(markdown, 'Tuesday')).toContain('No saved workouts.')
  expect(daily(markdown, 'Tuesday')).toContain('Easy walk on the rest day.')
  const saved = daily(markdown, 'Sunday')
  expect(saved).toContain('Afternoon workout.  \n  Café walk after training.')
  for (const rating of ['Energy: 4/5 · High', 'Sleep quality: 3/5 · Fair', 'Soreness: 2/5 · Mild', 'Mobility: 4/5 · Good']) {
    expect(saved).toContain(rating)
  }
  expect(markdown).not.toMatch(/Sam|Practice Only|Local profile observation/)
  const other = trainingReport({ ...sample, person: sam, personId: sam.id }).markdown
  expect(other).toContain('Sam-only observation.')
  expect(other).toContain("Sam's reverse lunge")
  expect(other).not.toMatch(/Goblet Squat|Café walk/)
  const local = trainingReport({ ...sample, personId: 'local' }).markdown
  expect(local).toContain('Local profile observation.')
  expect(local).not.toMatch(/Goblet Squat|Sam|Café walk/)
})
