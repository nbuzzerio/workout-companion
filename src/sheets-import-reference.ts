import { muscleIntensityLevels, muscleRegionIds, muscleRegionLabels, type MuscleIntensity } from './muscle-diagram'
import { sheetsHeaders, sheetsSetSeparator, sheetsTsv, sheetsWeekMarker } from './sheets-export'
import { formatCompactSet, type Performance } from './workouts'

export const importReferenceTitle = 'Workout Import Reference'

const columnDescriptions: Record<typeof sheetsHeaders[number], string> = {
  '.': `Required marker. Enter ${sheetsWeekMarker} exactly in every exercise row. The header is a single period.`,
  Date: 'Optional column and value. Use a real calendar date in YYYY-MM-DD format, such as 2026-11-30. A blank cell supplies no source date. The destination always uses the date selected in Workout Companion.',
  Day: 'Required source workout day. Use a weekday such as Mon or Monday. Any nonblank label is accepted when the layout is unambiguous. Every row must use the same exact text. Headerless rows without Date need a weekday name or three-letter abbreviation.',
  Exercise: 'Required exercise name. Enter nonblank text, such as Floor press. Use one row per exercise. Names may repeat, and row order is preserved.',
  Target: 'Required column, optional value. Planned sets such as 40 lbx8. Preview uses Target by default. A blank cell supplies no sets for that exercise.',
  Actual: 'Required column, optional value. Completed sets such as 37.5 lbx8. Choose Use Actual values in Preview to use these as the new targets. Blank and skip-only cells supply no sets.',
  RIR: 'Required column, optional value. Reps in reserve from the source workout, such as 4+. Any text or a blank is accepted. Import ignores it and starts RIR blank.',
  Mobility: 'Required column, optional value. Source mobility feedback, such as Tight. Any text or a blank is accepted. Import ignores it and starts Mobility blank.',
  'Pain/Notes': 'Required column, optional value. Source pain or feedback notes, such as Sore after warmup. Any text or a blank is accepted. Import ignores it and starts Pain/Notes blank.',
  'Coach Notes': 'Required column, optional value. Free text such as Lower slowly. Coach Notes start blank unless you select Carry forward Coach Notes in Preview. A blank cell supplies no note.',
  'Muscle Targets': 'Optional final column and value. Use muscle:intensity pairs, such as chest:high, arms:low. A blank or missing cell carries forward saved targets for a matching exercise when available.',
}

const weight = { kind: 'weight', pounds: 40, reps: 8 } as const
const machine = { kind: 'machine', position: 'P9', reps: 12 } as const
const bodyweight = { kind: 'bodyweight', reps: 10 } as const
const band = { kind: 'band', resistance: 'Heavy green', reps: 12 } as const
const hold = { kind: 'hold', seconds: 35.5 } as const

const intensityDescriptions: Record<MuscleIntensity, string> = {
  none: 'No assigned intensity. The region is gray, as are unlisted regions.',
  low: 'Low intensity. The region is yellow.',
  medium: 'Medium intensity. The region is orange.',
  high: 'High intensity. The region is red.',
}

export const importReferenceSections = [
  {
    title: 'Rows, headers and dates',
    paragraphs: [
      'Copy cells for one workout from Google Sheets and paste them as tab-separated values (TSV). Use an actual tab between columns and a new line between rows. Keep empty cells as tabs, including trailing blanks through Coach Notes. Fully blank rows are ignored. CSV and space-aligned columns do not work.',
      'Headers are optional. If included, use the exact names and order below, once as the first nonblank row. To omit Date, remove its header and all Date cells. To leave Date blank, keep its header and empty cells. Muscle Targets can be omitted from the end, or left blank per row when its header is present. Use headers when omitting Date to avoid ambiguous headerless rows.',
      'To include a tab or line break inside a cell, wrap the cell in double quotes and double any literal quotes inside it. Use LF, CRLF or CR for line breaks between rows.',
      'All rows must have the same Day text. You may mix blank dates with one explicit source date. Every nonblank Date must agree. Preview shows the sheet date and day and flags differences. The selected Workout date and Workout weekday always determine where the plan goes.',
      'Copy at least one and at most 200 exercises. Review supports up to 100 sets per exercise from the selected prescription source. Add at least one target in review if the workout has none and you want to start it.',
    ],
  },
  { title: 'Columns in order', entries: sheetsHeaders.map(header => ({ term: header, description: columnDescriptions[header] })) },
  {
    title: 'Set and repetition syntax',
    paragraphs: [
      `Enter one set per segment. Separate sets with the exact delimiter “${sheetsSetSeparator}” (one space, a pipe, one space) with no extra spaces around each set. Repeat the full set for each occurrence, such as ${[weight, weight].map(formatCompactSet).join(sheetsSetSeparator)}.`,
      'Use lowercase x without spaces before the rep count. Reps are nonnegative whole numbers. Pounds and seconds are nonnegative and can be decimal. Use the compact spelling as shown, with no leading zeros or redundant decimal zeros. The exporter uses scientific notation for very small or large measurements, and the parser accepts that exact spelling. Append the exact suffix “ per side” to any supported set to apply its reps or duration to each side.',
      'Other notation is kept as text per segment. Set counts and rep ranges (3x8 or 3x8-12), kg, clock times (1:30), left or right labels, alternate units, and AMRAP have no structured interpretation. Commas, bare pipes and line breaks do not separate sets. When a set segment is empty, the remaining notation is kept together as one text target.',
      'In Actual only, Skipped and Skipped (reason) entries are ignored. Blank prescription cells and skip-only Actual cells add no targets.',
    ],
    entries: [
      { term: formatCompactSet(weight), description: 'Weight in pounds followed by reps.' },
      { term: formatCompactSet(machine), description: 'Machine position, uppercase P followed by digits, then reps.' },
      { term: formatCompactSet(bodyweight), description: 'Bodyweight reps. Capitalize Bodyweight as shown.' },
      { term: formatCompactSet(band), description: 'A nonblank resistance label followed by lowercase band and the rep count.' },
      { term: formatCompactSet(hold), description: 'Timed hold in seconds. Use lowercase sec.' },
      { term: formatCompactSet({ ...bodyweight, perSide: true }), description: 'Unilateral reps. The same suffix works for weighted, machine and band sets.' },
      { term: formatCompactSet({ ...hold, perSide: true }), description: 'Unilateral timed hold, with the given duration for each side.' },
    ],
  },
  {
    title: 'Muscle Targets',
    paragraphs: [
      'Enter one muscle:intensity pair per region. Separate pairs with commas, as in chest:high, arms:low. Capitalization and spaces around each key and intensity are ignored. Use the canonical keys below, including their hyphens. Unknown keys or intensities, duplicate muscles, missing parts, extra colons and trailing commas cause an import error.',
      'A blank or omitted Muscle Targets cell keeps saved targets for a matching exercise in the selected plan. Matching ignores capitalization and extra spacing. Repeated exercise names match by occurrence. Without a match, no targets are assigned. Entering any pair replaces the full muscle assignment for that row. Use none for an explicitly gray region.',
    ],
  },
  {
    title: 'Muscle identifiers',
    entries: muscleRegionIds.map(id => ({ term: id, description: muscleRegionLabels[id] })),
  },
  {
    title: 'Intensity and diagram color',
    entries: muscleIntensityLevels.map(level => ({ term: level, description: intensityDescriptions[level] })),
  },
]

type ExampleCells = Partial<Record<typeof sheetsHeaders[number], string>>

function example(title: string, description: string, date: string | undefined, rows: ExampleCells[]) {
  const headers = sheetsHeaders.filter(header => header !== 'Date' || date !== undefined)
  return {
    title, description,
    tsv: sheetsTsv([headers, ...rows.map(row => {
      const cells = { ...row, '.': sheetsWeekMarker, Date: date, Day: 'Mon' }
      return headers.map(header => cells[header] ?? '')
    })]),
  }
}

const sets = (...values: Performance[]) => values.map(formatCompactSet).join(sheetsSetSeparator)
const sampleDate = '2026-11-30'

export const importReferenceExamples = [
  example('Resistance training', 'Pounds, machine positions and band resistance. Actual shows a completed set and a skipped set.', sampleDate, [
    { Exercise: 'Floor press', Target: sets(weight, { ...weight, pounds: 42.5, reps: 6 }), Actual: `${sets({ ...weight, pounds: 37.5 })}${sheetsSetSeparator}Skipped (Fatigue)`, RIR: '4+', Mobility: 'Tight', 'Pain/Notes': 'Sore after warmup', 'Coach Notes': 'Lower slowly' },
    { Exercise: 'Leg extension', Target: sets(machine) },
    { Exercise: 'Band pull-apart', Target: sets(band) },
  ]),
  example('Bodyweight with Date blank', 'The Date header and its empty cell are both included.', '', [
    { Exercise: 'Push-up', Target: sets(bodyweight, bodyweight) },
  ]),
  example('Timed holds with Date omitted', 'The Date header and its cells are removed. The remaining columns keep their order.', undefined, [
    { Exercise: 'Front plank', Target: sets({ kind: 'hold', seconds: 30 }, hold) },
  ]),
  example('Unilateral exercises', 'Use per side for a rep-based set or a hold.', sampleDate, [
    { Exercise: 'Reverse lunge', Target: sets({ ...bodyweight, perSide: true }) },
    { Exercise: 'Side plank', Target: sets({ ...hold, perSide: true }) },
  ]),
  example('Multiple muscle targets', 'Each exercise sets several regions with a comma-separated list.', sampleDate, [
    { Exercise: 'Floor press', Target: sets(weight), 'Muscle Targets': 'chest:high, shoulders:none, arms:low' },
    { Exercise: 'Hip bridge', Target: sets({ ...bodyweight, reps: 12 }), 'Muscle Targets': 'glutes:medium, hamstrings:low' },
  ]),
]

export function formatImportSpecification() {
  return [
    importReferenceTitle,
    ...importReferenceSections.map(({ title, paragraphs = [], entries = [] }) =>
      [title, ...paragraphs, ...entries.map(({ term, description }) => `- ${term} — ${description}`)].join('\n')),
    'Copyable TSV examples',
    ...importReferenceExamples.map(({ title, description, tsv }) => `${title}\n${description}\n${tsv}`),
  ].join('\n\n')
}
