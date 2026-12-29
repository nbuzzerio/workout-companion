import 'fake-indexeddb/auto'
import { expect, test } from 'vitest'
import { importedPlan, inspectSheetsOccurrence, reviewSheetsWeek } from './sheets-week-import'
import { parseSheetsSelection } from './sheets-import'
import { completionAtTargets, recordSet, startGuidedWorkout } from './guided-workout'
import { openDatabase, SessionStore } from './storage'
import { SyncStore } from './sync-store'
import { demoPlan, type Plan } from './workouts'

test.each([
  ['2027-01-03', '2026-12-28', '2027-01-03'],
  ['2028-02-29', '2028-02-28', '2028-03-05'],
  ['2027-03-14', '2027-03-08', '2027-03-14'],
])('undated rows stay in the local calendar week containing %s', (anchor, monday, sunday) => {
  const rows = parseSheetsSelection(['Sun', 'Monday'].map(day =>
    ['CURRENT WEEK', '', day, 'Press', '20 lb×8', '', '', '', '', ''].join('\t')).join('\n')).week!
  const week = reviewSheetsWeek(rows, anchor, [], [])!
  expect(week.workouts.map(row => row.destination.date)).toEqual([monday, sunday])
})

test('completion sizing includes guidance, all actuals, coach feedback and escaped UTF-8 metadata', () => {
  const date = '2028-02-29'
  const plan = importedPlan({ date, weekday: 2 }, [
    { name: 'Split squat', coachNotes: 'Control the descent.', instructions: '足\n"Pause"', musclesSource: 'glutes:high',
      targets: [{ kind: 'weight', pounds: 22.5, reps: 10, perSide: true }, { kind: 'bodyweight', reps: 12 }] },
    { name: 'Circuit', targets: [{ kind: 'band', resistance: 'Green', reps: 12 }, { kind: 'hold', seconds: 32.5 },
      { kind: 'machine', position: 'P15', reps: 9 }, { kind: 'freeform', value: 'Easy pace' }] },
  ])
  let logged = startGuidedWorkout(plan, date)
  for (const exercise of plan.exercises) {
    for (const target of exercise.prescription!) logged = recordSet(logged, target, true)
  }
  expect({ ...completionAtTargets(plan), id: logged.id }).toEqual({ ...logged, status: 'completed', revision: 1 })
})

test('two confirmations of the same preview cannot create duplicate plans or queued operations', async () => {
  const name = crypto.randomUUID()
  const open = () => openDatabase(name)
  const store = new SessionStore(open)
  const workouts = ([{ date: '2027-01-01', weekday: 5 }, { date: '2027-01-02', weekday: 6 }] as const).map(slot => {
    return { plan: importedPlan(slot, [{ name: 'Hold', targets: [{ kind: 'hold', seconds: 20 }] }]),
      destination: inspectSheetsOccurrence(slot, [], []) }
  })
  const results = await Promise.allSettled([store.saveImportedWeek(workouts), store.saveImportedWeek(workouts)])
  expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect(await store.plans()).toHaveLength(2)
  expect((await new SyncStore(open).view()).pending).toHaveLength(2)
})

test('preflights the whole import and queues a plan at exactly 65,536 serialized UTF-8 bytes', async () => {
  const name = `week-size-${crypto.randomUUID()}`
  const open = () => openDatabase(name)
  const store = new SessionStore(open)
  const sync = new SyncStore(open)
  const monday: Plan = { ...demoPlan, id: 'import-mon', workoutDate: '2026-11-23', demo: false }
  const instructions = '漢'.repeat(10_000)
  const sunday: Plan = {
    version: 1, id: 'import-sun', name: 'Sunday', workoutDate: '2026-11-29', weekday: 0, demo: false,
    exercises: [
      { id: 'row', name: 'Row', sets: [], instructions },
      { id: 'press', name: 'Press', sets: [], instructions },
    ],
  }
  const bytes = (plan: Plan) => new TextEncoder().encode(JSON.stringify(plan)).length
  const press = sunday.exercises[1]
  const atLimit = instructions + 'a'.repeat(65_536 - bytes(sunday))
  press.instructions = `${atLimit}a`
  expect(bytes(sunday)).toBe(65_537)
  await store.ensurePlan(demoPlan)
  const workouts = [monday, sunday].map(plan => ({ plan,
    destination: inspectSheetsOccurrence({ date: plan.workoutDate!, weekday: plan.weekday }, [demoPlan], []),
  }))
  const before = await sync.view()

  await expect(store.saveImportedWeek(workouts)).rejects.toThrow(/2026-11-29.*65,536-byte sync limit/u)
  expect(await sync.view()).toEqual(before)

  press.instructions = atLimit
  expect(bytes(sunday)).toBe(65_536)
  expect(await store.saveImportedWeek(workouts)).toEqual([monday, sunday])
  const imported = (await sync.batch()).filter(operation => operation.recordId !== demoPlan.id)
  expect(imported.map(operation => operation.type === 'put' && operation.value)).toEqual(expect.arrayContaining([monday, sunday]))
  expect(await sync.view()).toMatchObject({ conflicts: [] })
})

test('single-day import checks both the plan limit and the recorded size before replacement', async () => {
  const name = `day-size-${crypto.randomUUID()}`
  const open = () => openDatabase(name)
  const store = new SessionStore(open)
  const sync = new SyncStore(open)
  const original: Plan = { ...demoPlan, id: 'single-import', workoutDate: '2026-11-23', demo: false }
  await store.saveImportedPlan(original)
  const exercise = { ...original.exercises[0], instructions: '\u6f22'.repeat(20_000) }
  const replacement = { ...original, exercises: [exercise] }
  const bytes = () => new TextEncoder().encode(JSON.stringify(replacement)).length
  exercise.instructions += 'a'.repeat(65_537 - bytes())
  expect(bytes()).toBe(65_537)
  const before = await sync.view()

  await expect(store.saveImportedPlan(replacement, original)).rejects.toThrow(/2026-11-23.*65,536-byte sync limit/u)
  expect(await sync.view()).toEqual(before)

  exercise.instructions = exercise.instructions.slice(0, -1)
  expect(bytes()).toBe(65_536)
  await expect(store.saveImportedPlan(replacement, original)).rejects.toThrow(/completed at the planned targets/)
  expect(await sync.view()).toEqual(before)
  exercise.instructions = 'Keep a steady tempo.'
  await expect(store.saveImportedPlan(replacement, original)).resolves.toEqual(replacement)
  expect(await new SessionStore(open).plans()).toEqual([replacement])
  expect((await sync.view()).pending).toContainEqual(expect.objectContaining({ after: before.pending[0].id, value: replacement }))
})
