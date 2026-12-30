import { formatMuscleTargets, parseMuscleTargets } from './muscle-targets'
import { sheetsHeaders, sheetsLegacyHeaders, sheetsMuscleHeaders, sheetsSetSeparator, sheetsWeekMarker, unescapeSheetsExportCell } from './sheets-export'
import { weekdays } from './weekly-planning'
import { assertDate, isStandardPerformance, performanceSchema, type Exercise, type Performance, type Plan } from './workouts'

export interface SheetsExercise {
  name: string
  targets: Performance[]
  coachNotes?: string
  musclesSource?: string
  instructions?: string
}

export interface SheetsWorkout {
  date?: string
  day: string
  exercises: (SheetsExercise & { actuals: Performance[] })[]
}

interface SheetsRow { line: number; cells: string[] }
type WorkoutRow = { line: number; day: string; date?: string; exercise: SheetsWorkout['exercises'][number] }
export type SheetsWeekRow = WorkoutRow & { weekday: Plan['weekday'] }

function* readRows(input: string): Generator<SheetsRow> {
  let cells: string[] = []
  let cell = ''
  let state: 'unquoted' | 'quoted' | 'closed' = 'unquoted'
  let line = 1
  let rowLine = 1

  for (let index = 0; index < input.length; index++) {
    const char = input[index]
    const next = input[index + 1]
    const newline = char === '\r' || char === '\n'
    const crlf = char === '\r' && next === '\n'

    if (state === 'quoted') {
      if (char === '"' && next === '"') {
        cell += '"'
        index++
      } else if (char === '"') {
        state = 'closed'
      } else {
        cell += crlf ? '\r\n' : char
        if (newline) line++
        if (crlf) index++
      }
      continue
    }

    if (char === '\t' || newline) {
      cells.push(cell)
      cell = ''
      state = 'unquoted'
      if (newline) {
        yield { line: rowLine, cells }
        cells = []
        rowLine = ++line
        if (crlf) index++
      }
    } else if (state === 'closed') {
      throw new Error(`Line ${line}, column ${cells.length + 1} has text after a closing quote. Copy the cell again or double any quotes inside it.`)
    } else if (char === '"' && cell === '') {
      state = 'quoted'
    } else {
      cell += char
    }
  }

  if (state === 'quoted') {
    throw new Error(`Row starting on line ${rowLine}, column ${cells.length + 1} is missing a closing quote. Copy the complete row again.`)
  }
  yield { line: rowLine, cells: [...cells, cell] }
}

const quantity = String.raw`(\d+(?:\.\d+)?(?:e[+-]?\d+)?)`
const holdTarget = new RegExp(`^${quantity}\\s*sec(\\s+per\\s+side)?$`, 'iu')
const weightTarget = new RegExp(`^${quantity}\\s*lbs?$`, 'iu')

// Keep the old lossless numeric check, independent of unit spelling and spacing.
function exactNumber(text: string) {
  const number = Number(text)
  return String(number) === text ? number : NaN
}

function readMeasurement(value: string): Performance | undefined {
  if (/[\r\n|]/u.test(value)) return
  const hold = holdTarget.exec(value)
  if (hold) return { kind: 'hold', seconds: exactNumber(hold[1]), ...(hold[2] && { perSide: true }) }

  const match = /^(.+?)[×x]\s*(\d+)(\s+per\s+side)?$/iu.exec(value)
  if (!match) return

  const load = match[1].trimEnd()
  const reps = exactNumber(match[2])
  const perSide = match[3] ? { perSide: true } : {}
  const weight = weightTarget.exec(load)
  if (weight) {
    // Strip only redundant fractional zeros before checking for rounding.
    const pounds = exactNumber(weight[1].replace(/(\.\d*[1-9])0+$|\.0+$/u, '$1'))
    return { kind: 'weight', pounds, reps, ...perSide }
  }
  const machine = /^P\s*(\d+)$/iu.exec(load)
  if (machine) return { kind: 'machine', position: 'P' + machine[1], reps, ...perSide }
  if (/^body\s*weight$/iu.test(load)) return { kind: 'bodyweight', reps, ...perSide }
  const band = /^(.*\S)\s+band$/iu.exec(load)
  if (band && !/\d\s*(?:lbs?\s*)?[×x]\s*\d/iu.test(band[1])) return { kind: 'band', resistance: band[1], reps, ...perSide }
}

function structuredTarget(value: string) {
  const measurement = readMeasurement(value.trim())
  if (!measurement) return
  const target = performanceSchema.safeParse(measurement)
  return target.success ? target.data : undefined
}

export function looksLikeWeight(value: string) {
  return /^\s*[+\-\d.,][\d.,+\-\s]*(?:lbs?|kg)/iu.test(value)
}

// The editor offers a preview only. Never reinterpret saved sessions or actuals.
export function recognizePlanTargets(plan: Plan): Plan | undefined {
  const exercises = plan.exercises.map(exercise => {
    const original = exercise.prescription
    if (!original) return exercise
    const prescription = original.flatMap(target => {
      // Leave extended records intact if conversion would drop unknown fields.
      if (target.kind !== 'freeform' || Object.keys(target).length !== 2) return [target]
      const sets = target.value.split(sheetsSetSeparator).map(structuredTarget)
      return sets.every(set => set !== undefined) ? sets : [target]
    })
    if (prescription.length > 100 || prescription.every((set, i) => set === original[i])) return exercise
    return { ...exercise, prescription, sets: prescription.filter(isStandardPerformance) }
  })
  return exercises.some((exercise, i) => exercise !== plan.exercises[i]) ? { ...plan, exercises } : undefined
}

function withoutSkips(values: string[]): string[] {
  const measurements: string[] = []

  for (let index = 0; index < values.length; index++) {
    const value = values[index]
    if (value === 'Skipped') continue
    if (value.startsWith('Skipped (')) {
      // Reasons can contain the set separator or parentheses of their own.
      let depth = 0
      let end: number | undefined
      for (let part = index; part < values.length; part++) {
        for (const [bracket] of values[part].matchAll(/[()]/gu)) depth += bracket === '(' ? 1 : -1
        if (!values[part].endsWith(')')) continue
        // Keep a fallback for exported reasons with unmatched parentheses.
        end ??= part
        if (depth === 0) { end = part; break }
      }
      if (end !== undefined) { index = end; continue }
    }
    measurements.push(value)
  }
  return measurements
}

function readPrescriptions(cell: string, actual = false): Performance[] {
  const segments = unescapeSheetsExportCell(cell).split(sheetsSetSeparator)
  const values = actual ? withoutSkips(segments) : segments
  const notation = values.join(sheetsSetSeparator)
  if (!notation.trim()) return []

  // A blank segment cannot be an exported set. Keep the full notation in that case.
  if (values.some(value => !value.trim())) return [{ kind: 'freeform', value: notation }]

  return values.map(value => structuredTarget(value) ?? { kind: 'freeform', value })
}

const sheetLayouts = [sheetsHeaders, sheetsMuscleHeaders, sheetsLegacyHeaders].flatMap(headers => [
  { hasDate: true, headers },
  { hasDate: false, headers: headers.filter(header => header !== 'Date') },
])

export function sheetsWeekday(value = ''): Plan['weekday'] | undefined {
  const day = value.trim().toLowerCase()
  const index = weekdays.findIndex(weekday => day === weekday.toLowerCase() || day === weekday.slice(0, 3).toLowerCase())
  return index === -1 ? undefined : index as Plan['weekday']
}

function parseWorkoutRows(tsv: string): WorkoutRow[] {
  let firstRow = true
  let layout: typeof sheetLayouts[number] | undefined
  const rows: WorkoutRow[] = []

  for (const { line, cells } of readRows(tsv.replace(/^\uFEFF/u, ''))) {
    if (cells.every(cell => !cell.trim())) continue

    const [marker] = cells
    if (marker === sheetsHeaders[0]) {
      layout = sheetLayouts.find(({ headers }) => headers.length === cells.length && headers.every((header, index) => header === cells[index]))
      if (!firstRow || !layout) {
        throw new Error(`Line ${line} has an unexpected header. Use the Workout Companion export headers once, above the workout rows.`)
      }
      firstRow = false
      continue
    }
    firstRow = false

    // With no header, a weekday immediately after the marker identifies a selection without Date.
    // For ambiguous widths, give the dated layout precedence when both cells look like weekdays.
    const withoutDate = cells.length < sheetsHeaders.length && sheetsWeekday(cells[1]) !== undefined
      && (cells.length === sheetsLegacyHeaders.length - 1 || sheetsWeekday(cells[2]) === undefined)
    const hasDate = layout?.hasDate ?? !withoutDate
    const requiredLength = sheetsLegacyHeaders.length - Number(!hasDate)
    const maxLength = layout?.headers.length ?? requiredLength + 2
    if (cells.length < requiredLength || cells.length > maxLength) {
      throw new Error(`Line ${line} has ${cells.length} columns. Copy from CURRENT WEEK through Coach Notes, including blank cells. Date, Muscle Targets and Exercise Instructions are optional. Include headers if you removed Date.`)
    }
    if (marker !== sheetsWeekMarker) throw new Error(`Line ${line} must start with the CURRENT WEEK marker. Include the first column when copying.`)
    const date = hasDate ? cells[1].trim() : ''
    const [day, exercise, target, actual, , , , notes, muscleCell = '', instructionCell = ''] = cells.slice(hasDate ? 2 : 1)
    if (date) {
      try { assertDate(date) }
      catch { throw new Error(`Line ${line} needs a valid Date in YYYY-MM-DD format or a blank Date cell.`) }
    }
    if (!day.trim()) throw new Error(`Line ${line} is missing a Day. Fill in the scheduled day for this exercise.`)
    const name = unescapeSheetsExportCell(exercise)
    if (!name.trim()) throw new Error(`Line ${line} is missing an Exercise name. Fill it in or exclude the row.`)

    let musclesSource: string
    try { musclesSource = formatMuscleTargets(parseMuscleTargets(muscleCell)) }
    catch (error) { throw new Error(`Line ${line}, Muscle Targets for "${name}". ${(error as Error).message}`, { cause: error }) }

    const coachNotes = unescapeSheetsExportCell(notes)
    const instructions = unescapeSheetsExportCell(instructionCell)
    rows.push({ line, day, ...(date && { date }), exercise: {
      name,
      targets: readPrescriptions(target),
      actuals: readPrescriptions(actual, true),
      ...(coachNotes.trim() && { coachNotes }),
      ...(musclesSource && { musclesSource }),
      ...(instructions.trim() && { instructions }),
    } })
  }

  if (!rows.length) throw new Error('No exercises found. Copy at least one workout row from Google Sheets.')
  return rows
}

/** Parse one workout using the legacy single-day format. */
export function parseSheetsWorkout(tsv: string): SheetsWorkout {
  const rows = parseWorkoutRows(tsv)
  const [first] = rows
  const dated = rows.find(row => row.date)
  for (const row of rows) {
    if (row.day !== first.day) throw new Error(`Lines ${first.line} and ${row.line} have different Day values (${first.day} and ${row.day}).`)
    if (dated && row.date && row.date !== dated.date) {
      throw new Error(`Lines ${dated.line} and ${row.line} have different Date values (${dated.date} and ${row.date}).`)
    }
  }
  return { day: first.day, ...(dated && { date: dated.date }), exercises: rows.map(row => row.exercise) }
}

export function parseSheetsSelection(tsv: string) {
  const rows = parseWorkoutRows(tsv)
  const day = rows[0].day
  const weekday = sheetsWeekday(day)
  const dates = new Set(rows.flatMap(row => row.date ? [row.date] : []))
  if (dates.size <= 1 && rows.every(row => weekday === undefined ? row.day === day : sheetsWeekday(row.day) === weekday)) {
    const [date] = dates
    return { single: { day, ...(date && { date }), exercises: rows.map(row => row.exercise) } satisfies SheetsWorkout } as const
  }
  return { week: rows.map((row): SheetsWeekRow => {
    const weekday = sheetsWeekday(row.day)
    if (weekday === undefined) throw new Error(`Line ${row.line} needs a weekday in Day for a week import. Use names such as Monday or Mon.`)
    return { ...row, weekday }
  }) } as const
}

/** Match duplicate exercise names by occurrence so each row keeps its own details. */
export function carrySavedExerciseDetails(workout: SheetsWorkout, existing: readonly Pick<Exercise, 'name' | 'musclesSource' | 'instructions'>[]): SheetsWorkout {
  const byName = new Map<string, (typeof existing)[number][]>()
  const nameKey = (name: string) => name.trim().replace(/\s+/gu, ' ').toLowerCase()
  for (const exercise of existing) {
    const key = nameKey(exercise.name)
    const sources = byName.get(key) ?? []
    sources.push(exercise)
    byName.set(key, sources)
  }
  return { ...workout, exercises: workout.exercises.map(exercise => {
    const saved = byName.get(nameKey(exercise.name))?.shift()
    return {
      ...exercise,
      ...(exercise.musclesSource === undefined && saved?.musclesSource !== undefined && { musclesSource: saved.musclesSource }),
      ...(exercise.instructions === undefined && saved?.instructions !== undefined && { instructions: saved.instructions }),
    }
  }) }
}
