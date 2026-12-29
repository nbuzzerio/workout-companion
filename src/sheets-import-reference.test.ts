import { expect, test } from 'vitest'
import { formatImportSpecification, importReferenceExamples } from './sheets-import-reference'
import { parseSheetsSelection, parseSheetsWorkout, type SheetsWorkout } from './sheets-import'

const expected: Record<string, SheetsWorkout> = {
  'Resistance training': {
    date: '2026-11-30', day: 'Mon', exercises: [
      { name: 'Floor press', targets: [
        { kind: 'weight', pounds: 40, reps: 8 }, { kind: 'weight', pounds: 42.5, reps: 6 },
      ], actuals: [{ kind: 'weight', pounds: 37.5, reps: 8 }], coachNotes: 'Lower slowly' },
      { name: 'Leg extension', targets: [{ kind: 'machine', position: 'P9', reps: 12 }], actuals: [] },
      { name: 'Band pull-apart', targets: [{ kind: 'band', resistance: 'Heavy green', reps: 12 }], actuals: [] },
    ],
  },
  'Bodyweight with Date blank': {
    day: 'Mon', exercises: [{ name: 'Push-up', targets: [
      { kind: 'bodyweight', reps: 10 }, { kind: 'bodyweight', reps: 10 },
    ], actuals: [] }],
  },
  'Timed holds with Date omitted': {
    day: 'Mon', exercises: [{ name: 'Front plank', targets: [
      { kind: 'hold', seconds: 30 }, { kind: 'hold', seconds: 35.5 },
    ], actuals: [] }],
  },
  'Unilateral exercises': {
    date: '2026-11-30', day: 'Mon', exercises: [
      { name: 'Reverse lunge', targets: [{ kind: 'bodyweight', reps: 10, perSide: true }], actuals: [] },
      { name: 'Side plank', targets: [{ kind: 'hold', seconds: 35.5, perSide: true }], actuals: [] },
    ],
  },
  'Multiple muscle targets': {
    date: '2026-11-30', day: 'Mon', exercises: [
      { name: 'Floor press', targets: [{ kind: 'weight', pounds: 40, reps: 8 }], actuals: [], musclesSource: 'chest:high, shoulders:none, arms:low' },
      { name: 'Hip bridge', targets: [{ kind: 'bodyweight', reps: 12 }], actuals: [], musclesSource: 'glutes:medium, hamstrings:low' },
    ],
  },
}

test.each(importReferenceExamples.filter(({ title }) => title in expected))('parses the published TSV example: $title', ({ title, tsv }) => {
  expect(parseSheetsWorkout(tsv)).toEqual(expected[title])
  expect(formatImportSpecification()).toContain(tsv)
})

test('publishes a copyable week including dates, days and instructions', () => {
  const { tsv } = importReferenceExamples.find(({ title }) => title === 'Week with exercise instructions')!
  const week = parseSheetsSelection(tsv).week!
  expect(week.map(row => row.day)).toEqual(['Mon', 'Mon', 'Tue', 'Tue', 'Wed', 'Thu', 'Thu', 'Fri', 'Sat', 'Sun'])
  expect(week.every(row => !row.date && row.exercise.instructions)).toBe(true)
  expect(week[8].exercise.targets).toEqual([])
  expect(week.flatMap(row => row.exercise.targets)).toHaveLength(18)
  expect(week.flatMap(row => row.exercise.targets).some(set => set.kind === 'freeform')).toBe(false)
  expect(formatImportSpecification()).toContain(tsv)
})

test('provides both date layouts with the original column separators and blank cells', () => {
  const [, blank, omitted] = importReferenceExamples.map(({ tsv }) => tsv)
  expect(blank).toContain('.\tDate\tDay\tExercise')
  expect(blank).toContain('CURRENT WEEK\t\tMon\tPush-up')
  expect(omitted).toContain('.\tDay\tExercise')
  expect(omitted).toContain('CURRENT WEEK\tMon\tFront plank')
  expect(blank.endsWith('\t\t\t\t\t\t\t')).toBe(true)
  expect(omitted.endsWith('\t\t\t\t\t\t\t')).toBe(true)
})
