import { getGuide, setActual } from './guided-workout'
import { formatMuscleTargets, readSavedMuscleTargets } from './muscle-targets'
import { formatCompactSet, type ExerciseFeedback, type Session } from './workouts'

export const sheetsLegacyHeaders = ['.', 'Date', 'Day', 'Exercise', 'Target', 'Actual', 'RIR', 'Mobility', 'Pain/Notes', 'Coach Notes'] as const
export const sheetsMuscleHeaders = [...sheetsLegacyHeaders, 'Muscle Targets'] as const
export const sheetsHeaders = [...sheetsMuscleHeaders, 'Exercise Instructions'] as const
export const sheetsWeekMarker = 'CURRENT WEEK'
export const sheetsSetSeparator = ' | '
type Cells<Headers extends readonly string[]> = { [Index in keyof Headers]: string | undefined }

const sheetsMobilityLabels = {
  Great: '🟢 Great',
  Tight: '🟡 Tight',
  'Very tight': '🔴 Very tight',
} satisfies Record<NonNullable<ExerciseFeedback['mobility']>, string>

const guardedCellStart = /^[\s\p{Cf}]*[=+@＝＋－＠"'-]/u

function safeCell(value = '') {
  return guardCell(value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' '))
}

function guardCell(value = '') {
  // Treat formula prefixes and leading quotes as literal text when pasted.
  return guardedCellStart.test(value) ? `'${value}` : value
}

export function unescapeSheetsExportCell(value: string) {
  const unescaped = value.slice(1)
  return value.startsWith("'") && guardedCellStart.test(unescaped) ? unescaped : value
}

export function sheetsRows(session: Session, day: string) {
  const guide = getGuide(session)
  return session.exercises.map((exercise, index) => {
    const slots = guide.sets[index]
    // Older snapshots may only have actuals. A live plan cannot supply their historical targets.
    const targets = exercise.prescription?.length
      ? exercise.prescription : slots.filter(slot => !slot.prefillSource).map(slot => slot.target)
    const actual = slots.flatMap(slot => {
      const recorded = setActual(slot)
      if (recorded) return [formatCompactSet(recorded)]
      const { outcome } = slot
      if (outcome?.status === 'skipped') return [outcome.reason ? `Skipped (${outcome.reason})` : 'Skipped']
      return []
    })
    const { rir, mobility, painNotes, coachNotes } = exercise.feedback ?? {}
    const row: Cells<typeof sheetsHeaders> = [
      sheetsWeekMarker, session.date, day, exercise.name, targets.map(formatCompactSet).join(sheetsSetSeparator),
      actual.join(sheetsSetSeparator), rir, mobility && sheetsMobilityLabels[mobility], painNotes, coachNotes,
      formatMuscleTargets(readSavedMuscleTargets(exercise.musclesSource)), exercise.instructions,
    ]
    return row.map((value, index) => index === sheetsHeaders.length - 1 ? guardCell(value) : safeCell(value))
  })
}

export function sheetsTsv(rows: readonly (readonly string[])[]) {
  return rows.map(row => row.join('\t')).join('\n')
}

export function sheetsExportTsv(rows: readonly (readonly string[])[], withHeaders: boolean) {
  const escaped = rows.map(row => row.map((cell, index) =>
    index === sheetsHeaders.length - 1 && /[\t\r\n]/u.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell))
  return sheetsTsv(withHeaders ? [sheetsHeaders, ...escaped] : escaped)
}
