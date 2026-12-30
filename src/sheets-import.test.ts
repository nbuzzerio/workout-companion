import { expect, test } from 'vitest'
import { recordFeedback, recordSet, skipSets, startGuidedWorkout } from './guided-workout'
import { sheetsExportTsv, sheetsHeaders, sheetsLegacyHeaders, sheetsMuscleHeaders, sheetsRows, sheetsTsv } from './sheets-export'
import { carrySavedExerciseDetails, parseSheetsSelection, parseSheetsWorkout, recognizePlanTargets, type SheetsExercise } from './sheets-import'
import { muscleIntensityLevels, muscleRegionIds } from './muscle-diagram'
import { demoPlan, formatCompactSet, validateSession, type Plan } from './workouts'

const date = '2026-11-18'
const day = 'Mon'
const exercises: SheetsExercise[] = [
  { name: 'DB Deadlift', targets: [
    { kind: 'weight', pounds: 46, reps: 10 },
    { kind: 'weight', pounds: 55.5, reps: 8, perSide: true },
  ] },
  { name: 'Leg Extension', targets: [
    { kind: 'machine', position: 'P9', reps: 12, perSide: true },
    { kind: 'machine', position: 'P10', reps: 10 },
  ] },
  { name: 'Side Plank', targets: [{ kind: 'hold', seconds: 35.5, perSide: true }] },
  { name: 'Band Pull', targets: [{ kind: 'band', resistance: 'Heavy green', reps: 12 }] },
  { name: 'Lunge', targets: [{ kind: 'bodyweight', reps: 6, perSide: true }] },
  { name: 'DB Deadlift', targets: [{ kind: 'weight', pounds: 0, reps: 0 }] },
  { name: 'Walk', targets: [{ kind: 'freeform', value: '0.5 mi in 8:00' }] },
  { name: 'Optional Cooldown', targets: [] },
]

function workoutPlan(items: SheetsExercise[]): Plan {
  return {
    ...demoPlan,
    exercises: items.map(({ name, targets, musclesSource, instructions }, index) => ({
      name, id: `exercise-${index}`, sets: [], prescription: targets,
      ...(musclesSource !== undefined && { musclesSource }), ...(instructions !== undefined && { instructions }),
    })),
  }
}

function exportedRows() {
  let previous = startGuidedWorkout(workoutPlan(exercises), date)
  previous = recordSet(previous, { kind: 'weight', pounds: 40, reps: 6 }, true)
  previous = skipSets(previous, 'set', 'Fatigue | back felt tight')
  previous = recordFeedback(previous, 0, { rir: '4+', mobility: 'Tight', painNotes: 'Sore\nthen fine', coachNotes: 'Lower slowly' })
  previous = recordFeedback(previous, 7, { coachNotes: 'Optional today' })
  return sheetsRows(previous, day)
}

test.each([false, true])('imports exported exercise order and targets with headers=%s', withHeaders => {
  const rows = exportedRows()
  expect(rows[0].slice(5)).toEqual(['40 lb×6 | Skipped (Fatigue | back felt tight)', '4+', '🟡 Tight', 'Sore then fine', 'Lower slowly', '', ''])
  expect(rows[7][4]).toBe('')
  const result = parseSheetsWorkout(sheetsTsv(withHeaders ? [sheetsHeaders, ...rows] : rows))
  const expected = exercises.map((exercise, index) => ({
    ...exercise,
    actuals: index === 0 ? [{ kind: 'weight', pounds: 40, reps: 6 }] : [],
    ...(index === 0 && { coachNotes: 'Lower slowly' }),
    ...(index === 7 && { coachNotes: 'Optional today' }),
  }))
  expect(result).toEqual({ date, day, exercises: expected })

  const fresh = startGuidedWorkout(workoutPlan(result.exercises), date)
  validateSession(fresh)
  expect(fresh.guidance).toEqual({
    cursor: 0, source: 'plan', sets: exercises.map(exercise => exercise.targets.map(target => ({ target }))),
  })
  expect(fresh.exercises.every(exercise => exercise.sets.length === 0 && exercise.feedback === undefined)).toBe(true)
  expect(sheetsRows(fresh, day).every(row => row.slice(5).every(cell => cell === ''))).toBe(true)
})

const row = (name = 'DB Deadlift', target = '46 lb×10', rowDate = date, rowDay = day) =>
  ['CURRENT WEEK', rowDate, rowDay, name, target, '', '', '', '', '']

const omitDate = (cells: readonly string[]) => cells.filter((_, index) => index !== 1)

test.each([
  ['21 lb×10', 21], ['21 lb × 10', 21], ['21 lbx10', 21], ['21 lb x 10', 21],
  ['21 lbs x 10', 21], ['21lbsx10', 21], ['21 LB X 10', 21],
  ['21.5 lb x 10', 21.5], ['21.5 lbs × 10', 21.5],
  ['21.50 lb x 10', 21.5], ['21.00 lbs x 10', 21], ['21.500lbX10', 21.5],
  ['21.0500 lbs × 10', 21.05], ['0.000 lb x 10', 0], ['0.00000100 lb x 10', 0.000001],
  ['1e+21 lb x 10', 1e21],
] as const)('recognizes %s in both prescription sources and exports compact notation', (value, pounds) => {
  const cells = row('Goblet squat', value)
  cells[5] = 'Skipped | ' + value
  const [exercise] = parseSheetsWorkout(sheetsTsv([cells])).exercises
  const sets = [{ kind: 'weight', pounds, reps: 10 }]
  expect(exercise.targets).toEqual(sets)
  expect(exercise.actuals).toEqual(sets)
  const workout = startGuidedWorkout(workoutPlan([exercise]), date)
  expect(sheetsRows(workout, day)[0].slice(4, 6)).toEqual([`${pounds} lb×10`, ''])
})

test('recognizes mixed prescriptions in order without changing resistance labels or freeform text', () => {
  const mixed = '21 lb x 10 | 25 lb x 8 | p09 X 12 PER SIDE | Bodyweight x 7 | Heavy Green BAND × 8 | 35SEC Per Side | Easy pace'
  const [exercise] = parseSheetsWorkout(sheetsTsv([row('Leg circuit', mixed)])).exercises
  expect(exercise.targets).toEqual([
    { kind: 'weight', pounds: 21, reps: 10 }, { kind: 'weight', pounds: 25, reps: 8 },
    { kind: 'machine', position: 'P09', reps: 12, perSide: true }, { kind: 'bodyweight', reps: 7 },
    { kind: 'band', resistance: 'Heavy Green', reps: 8 }, { kind: 'hold', seconds: 35, perSide: true },
    { kind: 'freeform', value: 'Easy pace' },
  ])
  expect(exercise.targets.map(formatCompactSet).join(' | ')).toBe('21 lb×10 | 25 lb×8 | P09×12 per side | Bodyweight×7 | Heavy Green band×8 | 35 sec per side | Easy pace')
})

test('accepts varied spacing and case on per-side weights, bodyweight, bands and machines', () => {
  const value = '  21.500LBS X10 PER  SIDE | body weightX6 per SIDE | Extra light Bandx10 per side | p 12x 8  '
  const [exercise] = parseSheetsWorkout(sheetsTsv([row('Circuit', value)])).exercises
  expect(exercise.targets.map(formatCompactSet)).toEqual([
    '21.5 lb×10 per side', 'Bodyweight×6 per side', 'Extra light band×10 per side', 'P12×8',
  ])
})

test('keeps extended freeform records and over-limit conversions intact', () => {
  const extended = { kind: 'freeform', value: '21 lb x 10', extra: 'Retain this' } as const
  const overLimit = Array(101).fill('21lbsx10').join(' | ')
  const plan = workoutPlan([{ name: 'Squat', targets: [extended, { kind: 'freeform', value: overLimit }] }])
  expect(recognizePlanTargets(plan)).toBeUndefined()
  expect(plan.exercises[0].prescription).toEqual([extended, { kind: 'freeform', value: overLimit }])
  expect(recognizePlanTargets(workoutPlan([{ name: 'Squat', targets: [extended] }]))).toBeUndefined()
})

test('keeps malformed, ambiguous and unsupported prescriptions verbatim', () => {
  for (const value of [
    '21..5 lb x 10', '21,5 lb x 10', '21 lb x -1', '-21 lb x 8', '21 lb x 10.5', '21 lb x',
    '1e400 lb x 8', '21 lb x 9007199254740993', '021 lb x 10', '21 lb x 010',
    '021.500 lb x 10', '21. lb x 10', '.500 lb x 10', '21.50 lb x 10.0', '21.50 kg x 10',
    '21.50000000000000100 lb x 10', '9007199254740993.00 lb x 10', `${'9'.repeat(309)}.00 lb x 10`,
    `0.${'0'.repeat(324)}100 lb x 10`, 'Infinity lb x 10', 'NaN lb x 10', '35.50 sec',
    '21 kg x 10', 'P9A x 10', 'P x 10', 'band x 12', '3x8', '21 x 10', '21 lb x 8-12',
    '21 lb x 10|25 lb x 8', '21 lb x 10 | ', '21 lb x 10 + Red band x 8', 'Use 21 lb x 10 slowly', '21 lb x 10 per leg', '  Easy pace  ',
  ]) {
    expect(parseSheetsWorkout(sheetsTsv([row('Squat', value)])).exercises[0].targets, value)
      .toEqual([{ kind: 'freeform', value }])
  }
})

test.each([false, true])('supports all six column layouts with headers=%s', withHeaders => {
  for (const headers of [sheetsLegacyHeaders, sheetsMuscleHeaders, sheetsHeaders]) {
    for (const hasDate of [false, true]) {
      const hasMuscles = headers.length >= sheetsMuscleHeaders.length
      const hasInstructions = headers.length === sheetsHeaders.length
      const cells = [...row(), ...(hasMuscles ? [' upper-back : Medium, Arms:low, chest:HIGH '] : []),
        ...(hasInstructions ? ['Hold the top position.'] : [])]
      const rows = withHeaders ? [headers, cells] : [cells]
      expect(parseSheetsWorkout(sheetsTsv(hasDate ? rows : rows.map(omitDate)))).toEqual({
        day, ...(hasDate && { date }), exercises: [{
          name: 'DB Deadlift', targets: [{ kind: 'weight', pounds: 46, reps: 10 }], actuals: [],
          ...(hasMuscles && { musclesSource: 'chest:high, arms:low, upper-back:medium' }),
          ...(hasInstructions && { instructions: 'Hold the top position.' }),
        }],
      })
    }
  }
})

test('accepts blank optional cells and uses the first explicit date to identify the source workout', () => {
  const blank = row('Floor press', '40 lb×8', ' ')
  const explicit = row('Side plank', '40 sec')
  expect(parseSheetsWorkout(sheetsTsv([sheetsHeaders, [...blank, ' '], explicit, blank]))).toMatchObject({ date, day })
  const undated = parseSheetsWorkout(sheetsTsv([sheetsHeaders, [...blank, ' '], blank]))
  expect(undated.date).toBeUndefined()
  expect(undated.exercises.every(exercise => exercise.musclesSource === undefined)).toBe(true)
  expect(() => parseSheetsWorkout(sheetsTsv([sheetsHeaders, blank, explicit, row('Squat', '', '2026-11-25')]))).toThrow(/Lines 3 and 4 have different Date values/u)
  expect(() => parseSheetsWorkout(sheetsTsv([sheetsHeaders, blank, row('Squat', '', 'tomorrow')]))).toThrow(/Line 3 needs a valid Date/u)
})

test.each([
  ['triceps:high', /Unknown muscle "triceps".*arms/u],
  ['chest:3', /Invalid intensity "3" for chest.*none, low, medium, high/u],
  ['chest high', /Use comma-separated muscle:intensity pairs/u],
  ['chest:high, chest:low', /Muscle "chest" appears more than once/u],
])('reports the spreadsheet line, exercise and correction for %s', (cell, hint) => {
  const text = sheetsTsv([sheetsHeaders, [...row('Floor press'), cell]])
  expect(() => parseSheetsWorkout(text)).toThrow(/Line 2, Muscle Targets for "Floor press"/u)
  expect(() => parseSheetsWorkout(text)).toThrow(hint)
})

test('round-trips every canonical muscle identifier and intensity through a session export', () => {
  const source = muscleRegionIds.map((muscle, index) => `${muscle}:${muscleIntensityLevels[index % muscleIntensityLevels.length]}`).join(', ')
  const imported = parseSheetsWorkout(sheetsTsv([[...row(), source]]))
  const session = startGuidedWorkout(workoutPlan(imported.exercises), date)
  expect(session.exercises[0].musclesSource).toBe(source)
  const rows = sheetsRows(session, day)
  expect(rows[0][10]).toBe(source)
  expect(parseSheetsWorkout(sheetsTsv([sheetsHeaders, ...rows]))).toEqual(imported)
})

test('retains optional saved metadata by name and occurrence, even when older metadata is opaque', () => {
  const blank = [...row('  DB  Deadlift '), '']
  const workout = parseSheetsWorkout(sheetsTsv([[...row(), 'chest:high'], blank, row()]))
  const existing = [
    { name: 'DB Deadlift', musclesSource: 'arms:low', instructions: 'First cue' },
    { name: 'db deadlift', musclesSource: 'upper-back:medium', instructions: 'Second cue' },
    { name: 'DB Deadlift', musclesSource: 'raw legacy metadata' },
  ]
  expect(carrySavedExerciseDetails(workout, existing).exercises.map(exercise => exercise.musclesSource))
    .toEqual(['chest:high', 'upper-back:medium', 'raw legacy metadata'])
  expect(carrySavedExerciseDetails(workout, existing).exercises.map(exercise => exercise.instructions))
    .toEqual(['First cue', 'Second cue', undefined])
})

test.each([true, false])('round-trips quoted multiline instructions with headers=%s', withHeaders => {
  const instructions = '\t=Brace before lifting\r\nKeep a "soft" bend.\t '
  const first = startGuidedWorkout(workoutPlan([{ name: 'Press', targets: [], instructions }]), '2026-11-23')
  const second = startGuidedWorkout(workoutPlan([{ name: 'Plank', targets: [], instructions: 'Breathe slowly' }]), '2026-11-29')
  const rows = [...sheetsRows(first, 'Mon'), ...sheetsRows(second, 'Sun')]
  const tsv = sheetsExportTsv(rows, withHeaders)
  expect(tsv).toContain(`"'\t=Brace before lifting\r\nKeep a ""soft"" bend.\t "`)
  expect(parseSheetsSelection(tsv).week?.map(row => [row.date, row.exercise.instructions])).toEqual([
    ['2026-11-23', instructions], ['2026-11-29', 'Breathe slowly'],
  ])
})

test('requires a weekday for every row of a week import', () => {
  const tsv = sheetsTsv([sheetsHeaders, row('Side plank', '30 sec', '', 'Mon'), row('Press', '40 sec', '', 'Upper')])
  expect(() => parseSheetsSelection(tsv)).toThrow('Line 3 needs a weekday in Day for a week import.')
})

test.each(['\n', '\r\n'])('reads quoted Sheets cells and optional blanks with line ending %j', newline => {
  const target = `3×8 at RPE 7${newline}Pause at the bottom\t"2 sec"`
  const text = [
    '\uFEFF',
    sheetsTsv([sheetsHeaders]),
    `CURRENT WEEK\t${date}\t${day}\t"DB ""Tempo"" Press"\t"${target.replaceAll('"', '""')}"\t\t\t\t"Sore${newline}after warmup"\t"Coach said ""keep going"""`,
    '\t'.repeat(9),
    row('Side Plank', '0 sec').join('\t'),
    '',
  ].join(newline)
  expect(parseSheetsWorkout(text).exercises).toEqual([
    { name: 'DB "Tempo" Press', targets: [{ kind: 'freeform', value: target }], actuals: [], coachNotes: 'Coach said "keep going"' },
    { name: 'Side Plank', targets: [{ kind: 'hold', seconds: 0 }], actuals: [] },
  ])
})

test('preserves range, set-count, timing and other unstructured notation alongside compact targets', () => {
  const target = '3×8–12 | 1:30 on/0:30 off | 12.5 lb×6 | 2×AMRAP | RPE 6|7'
  const [exercise] = parseSheetsWorkout(sheetsTsv([row('Circuit', target)])).exercises
  expect(exercise.targets).toEqual([
    { kind: 'freeform', value: '3×8–12' },
    { kind: 'freeform', value: '1:30 on/0:30 off' },
    { kind: 'weight', pounds: 12.5, reps: 6 },
    { kind: 'freeform', value: '2×AMRAP' },
    { kind: 'freeform', value: 'RPE 6|7' },
  ])
  expect(exercise.targets.map(formatCompactSet).join(' | ')).toBe(target)
})

test('retains text with a literal separator followed by a blank segment', () => {
  const target = 'Work up to a comfortable weight | '
  expect(parseSheetsWorkout(sheetsTsv([row('Squat', target)])).exercises[0].targets).toEqual([{ kind: 'freeform', value: target }])
})

test('keeps formula-like cell contents as literal strings, including exporter-escaped cells', () => {
  const input = [
    { name: '"Tempo" Press', targets: [{ kind: 'freeform', value: '=SUM(1,2)' }] },
    { name: "'90s Squat", targets: [{ kind: 'freeform', value: '+ challenge set' }] },
  ] satisfies SheetsExercise[]
  const previous = startGuidedWorkout(workoutPlan(input), date)
  const rows = sheetsRows(previous, day)
  expect(rows[0].slice(3, 5)).toEqual([`'"Tempo" Press`, "'=SUM(1,2)"])
  expect(parseSheetsWorkout(sheetsTsv(rows)).exercises).toEqual(input.map(exercise => ({ ...exercise, actuals: [] })))
  expect(parseSheetsWorkout(sheetsTsv([row('=1+1 Press', '=SUM(1,2)')])).exercises).toEqual([
    { name: '=1+1 Press', targets: [{ kind: 'freeform', value: '=SUM(1,2)' }], actuals: [] },
  ])
})

test('reads Actuals from legacy and edited exports and keeps blank and skip-only prescriptions empty', () => {
  const edited = row('Updated exercise', '12.50 lb×6')
  edited[5] = 'Skipped | Bodyweight×0 per side | Skipped (Pain (left) | stopped early) | P10×12 | 35 sec per side | Skipped'
  edited[9] = "'+ set the pin first"
  const legacy = row('Legacy exercise', '')
  legacy[5] = '0 lb×0 | Steady pace'
  const skipped = row('Skipped exercise', '35 sec')
  skipped[5] = 'Skipped (Fatigue | shoulder (left))'
  const blank = row('Optional cooldown', '')
  const { exercises } = parseSheetsWorkout(sheetsTsv([edited, legacy, skipped, blank]))
  expect(exercises).toEqual([
    { name: 'Updated exercise', targets: [{ kind: 'weight', pounds: 12.5, reps: 6 }], actuals: [
      { kind: 'bodyweight', reps: 0, perSide: true },
      { kind: 'machine', position: 'P10', reps: 12 },
      { kind: 'hold', seconds: 35, perSide: true },
    ], coachNotes: '+ set the pin first' },
    { name: 'Legacy exercise', targets: [], actuals: [{ kind: 'weight', pounds: 0, reps: 0 }, { kind: 'freeform', value: 'Steady pace' }] },
    { name: 'Skipped exercise', targets: [{ kind: 'hold', seconds: 35 }], actuals: [] },
    { name: 'Optional cooldown', targets: [], actuals: [] },
  ])
})

test.each([
  ['2026-11-25', 'Mon', /Lines 2 and 3 have different Date values \(2026-11-18 and 2026-11-25\)/u],
  [date, 'Wed', /Lines 2 and 3 have different Day values \(Mon and Wed\)/u],
])('rejects rows from a second Date or Day (%s %s)', (otherDate, otherDay, error) => {
  const tsv = sheetsTsv([sheetsHeaders, row(), row('Side Plank', '40 sec', otherDate, otherDay)])
  expect(() => parseSheetsWorkout(tsv)).toThrow(error)
})

test.each([
  ['', /No exercises found/u],
  [sheetsTsv([sheetsHeaders]), /No exercises found/u],
  [sheetsTsv([row().slice(0, -1)]), /Line 1 has 9 columns.*through Coach Notes/u],
  [sheetsTsv([[...row(), '', '', 'Unexpected cell']]), /Line 1 has 13 columns.*through Coach Notes/u],
  [sheetsTsv([['', ...row().slice(1)]]), /Line 1 must start with the CURRENT WEEK marker/u],
  [sheetsTsv([row('Squat', '46 lb×10', '2026-02-29')]), /Line 1 needs a valid Date in YYYY-MM-DD format/u],
  [sheetsTsv([row('Squat', '46 lb×10', date, '')]), /Line 1 is missing a Day/u],
  [sheetsTsv([sheetsHeaders, row(), row(' ')]), /Line 3 is missing an Exercise name/u],
  [sheetsTsv([[...sheetsHeaders.slice(0, 4), 'Actual', 'Target', ...sheetsHeaders.slice(6)], row()]), /Line 1 has an unexpected header/u],
  [sheetsTsv([row(), sheetsHeaders, row()]), /Line 2 has an unexpected header/u],
])('rejects incomplete or malformed selections (%j)', (input, error) => {
  expect(() => parseSheetsWorkout(input)).toThrow(error)
})

test('reports a malformed row after a quoted newline by its physical start line', () => {
  const tsv = sheetsTsv([sheetsHeaders, row('Side Plank', '"Hold for\n40 sec"'), row().slice(0, 8)])
  expect(() => parseSheetsWorkout(tsv)).toThrow(/Line 4 has 8 columns/u)
})

test.each([
  ['"Hold for\r\n40 sec', /Row starting on line 2, column 5 is missing a closing quote/u],
  ['"Hold for\n40 sec"extra', /Line 3, column 5 has text after a closing quote/u],
])('explains invalid quoted cells (%j)', (target, error) => {
  expect(() => parseSheetsWorkout(sheetsTsv([sheetsHeaders, row('Side Plank', target)]))).toThrow(error)
})
