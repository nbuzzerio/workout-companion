import { muscleIntensityLevels, muscleRegionIds, muscleRegionLabels, type MuscleIntensity } from './muscle-diagram'
import { sheetsHeaders, sheetsSetSeparator, sheetsTsv, sheetsWeekMarker } from './sheets-export'
import { formatCompactSet, type Performance } from './workouts'
import exampleWeek from '../docs/examples/weekly-workout.tsv?raw'

export const importReferenceTitle = 'Workout Import Reference'

const columnDescriptions: Record<typeof sheetsHeaders[number], string> = {
  '.': `Required marker. Enter ${sheetsWeekMarker} exactly in every exercise row. The header is a single period.`,
  Date: 'Optional column and value. Use YYYY-MM-DD, such as 2026-11-30. A single workout goes to the selected date. In a week import, an explicit Date is kept and a blank Date maps to its Day in the selected week.',
  Day: 'Required source workout day. For a week import, use a full weekday or three-letter abbreviation, such as Monday or Mon. A single workout can also use the same custom day label on every row. Headerless rows without Date need a weekday name or abbreviation.',
  Exercise: 'Required exercise name. Enter nonblank text, such as Floor press. Use one row per exercise. Names may repeat, and row order is preserved.',
  Target: 'Required column, optional value. Planned sets such as 40 lb×8. Preview uses Target by default. A blank cell supplies no sets for that exercise.',
  Actual: 'Required column, optional value. Completed sets such as 37.5 lb×8. Choose Use Actual values in Preview to use these as the new targets. Blank and skip-only cells supply no sets.',
  RIR: 'Required column, optional value. Reps in reserve from the source workout, such as 4+. Any text or a blank is accepted. Import ignores it and starts RIR blank.',
  Mobility: 'Required column, optional value. Source mobility feedback, such as Tight. Any text or a blank is accepted. Import ignores it and starts Mobility blank.',
  'Pain/Notes': 'Required column, optional value. Source pain or feedback notes, such as Sore after warmup. Any text or a blank is accepted. Import ignores it and starts Pain/Notes blank.',
  'Coach Notes': 'Required column, optional value. Free text such as Lower slowly. Coach Notes start blank unless you select Carry forward Coach Notes in Preview. A blank cell supplies no note.',
  'Muscle Targets': 'Optional column and value. Use muscle:intensity pairs, such as chest:high, arms:low. A blank or missing cell carries forward saved targets for a matching exercise when available.',
  'Exercise Instructions': 'Optional last column after Muscle Targets. Keep the Muscle Targets column even if its value is blank. Enter technique cues or setup directions. Blank values keep instructions for matching exercises when available. Edit or clear the text during review.',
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
      'Copy cells for one workout or a week from Google Sheets and paste them as tab-separated values (TSV). Use a tab between columns and a new line between rows. Keep empty cells as tabs, including trailing blanks through Coach Notes. Fully blank rows are ignored. CSV and space-aligned columns do not work.',
      'Headers are optional. If included, use the exact names and order below, once as the first nonblank row. To omit Date, remove its header and all Date cells. To leave Date blank, keep its header and empty cells. The last two columns can be left blank or omitted from the end. Use headers when omitting Date to avoid ambiguous headerless rows.',
      'To include a tab or line break inside a cell, wrap the cell in double quotes and double any literal quotes inside it. Use LF, CRLF or CR for line breaks between rows.',
      'Rows for one Day with at most one explicit Date use the selected Workout date and Workout weekday. Rows across multiple days or dates open a week preview. Choose a date in the destination week to place undated rows. Preview flags explicit dates outside that week or dates that differ from their listed weekday.',
      'All explicit dates must fall within the selected week. Clear Date cells to reuse rows in another week. Omit days to leave them unchanged. For a one-time rest day, enter Rest day under Exercise and leave Target and Actual blank.',
      'Week preview lists existing one-time plans and recurring occurrences. Approve any listed replacements before reviewing. Started and completed workouts block the affected date. All reviewed workouts save together.',
      'Copy at least one exercise and up to 200 exercises per workout. Review supports up to 100 sets per exercise from the chosen prescription source. Add at least one target in review if the workout has none and you want to start it.',
    ],
  },
  { title: 'Columns in order', entries: sheetsHeaders.map(header => ({ term: header, description: columnDescriptions[header] })) },
  {
    title: 'Set and repetition syntax',
    paragraphs: [
      `Enter one set per segment. Separate sets with “${sheetsSetSeparator}” (a space, a pipe, a space). Repeat the full set for each occurrence, such as ${[weight, weight].map(formatCompactSet).join(sheetsSetSeparator)}.`,
      'Use ×, x or X with or without spaces. For example, 21 lb×10, 21 lbs x 10 and 21LBX10 all give separate weight and repetition fields. Capitalization of units and “per side” is optional. Preview labels freeform sets that use one text box.',
      'Reps are nonnegative whole numbers. Pounds and seconds can be decimal. Omit leading zeros. Pounds can include trailing decimal zeros, as in 21.50 lb x 10. Omit trailing decimal zeros for seconds. Append “ per side” for each side.',
      'Other notation is kept as text per segment. Set counts and rep ranges (3x8 or 3x8-12), kg, clock times (1:30), left or right labels, alternate units, and AMRAP have no structured interpretation. Commas, bare pipes and line breaks do not separate sets. When a set segment is empty, the remaining notation is kept together as one text target.',
      'In Actual only, Skipped and Skipped (reason) entries are ignored. Blank prescription cells and skip-only Actual cells add no targets.',
    ],
    entries: [
      { term: formatCompactSet(weight), description: 'Weight in pounds followed by reps.' },
      { term: formatCompactSet(machine), description: 'Machine position, P or p followed by digits, then reps.' },
      { term: formatCompactSet(bodyweight), description: 'Bodyweight followed by reps.' },
      { term: formatCompactSet(band), description: 'A nonblank resistance label followed by band and the rep count.' },
      { term: formatCompactSet(hold), description: 'Timed hold in seconds. Use sec.' },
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
      const cells = { Date: date, Day: 'Mon', ...row, '.': sheetsWeekMarker }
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
  { title: 'Week with exercise instructions', description: 'Six training days and a Saturday rest day. Blank dates map to the week you choose.',
    tsv: exampleWeek.trimEnd().replaceAll('\r\n', '\n') },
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
