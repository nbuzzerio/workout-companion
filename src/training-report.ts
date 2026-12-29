import { journalRatings, localPersonId, type JournalEntry } from './journal'
import { getGuide } from './guided-workout'
import { sheetsRows } from './sheets-export'
import { keyOf, type Association, type Kind, type Person } from './sync'
import { buildWeek, dayFor, hasTargets, matchesWorkout, weekdays } from './weekly-planning'
import { formatSet, plannedSets, sessionWeekday, type ExerciseFeedback, type Plan, type Session } from './workouts'

export type ReportPeriod = 'day' | 'week'
export type ReportBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; items: string[] }

interface ReportInput {
  period: ReportPeriod
  date: string
  personId: string
  person?: Person
  plans: Plan[]
  sessions: Session[]
  journals: JournalEntry[]
  associations: ReadonlyMap<string, Association[]>
}

export interface TrainingReport {
  title: string
  filename: string
  blocks: ReportBlock[]
  markdown: string
  sheets: { first: string; last: string; rows: ReturnType<typeof sheetsRows> }
}

const byId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0
const heading = (level: 1 | 2 | 3 | 4, text: string): ReportBlock => ({ type: 'heading', level, text })
const paragraph = (text: string): ReportBlock => ({ type: 'paragraph', text })
const list = (items: string[]): ReportBlock[] => items.length ? [{ type: 'list', items }] : []

export function reportDays(period: ReportPeriod, date: string, plans: Plan[] = []) {
  const week = buildWeek(date, plans, [])
  const days = period === 'week' ? week : week.filter(day => day.date === date)
  if (days.length !== (period === 'week' ? 7 : 1)) throw new Error('Choose a date within the report calendar.')
  return days
}

function feedbackDetails(feedback?: ExerciseFeedback) {
  if (!feedback) return []
  const { rir, mobility, painNotes, coachNotes } = feedback
  return [
    ...(rir ? [`RIR: ${rir}`] : []),
    ...(mobility ? [`Mobility feedback: ${mobility}`] : []),
    ...(painNotes ? [`Pain / exercise notes: ${painNotes}`] : []),
    ...(coachNotes ? [`Coach notes: ${coachNotes}`] : []),
  ]
}

function sessionReport(session: Session, plan: Plan | undefined) {
  const name = plan?.name ?? `Saved workout (${session.planId})`
  const status = session.status === 'completed' ? 'Completed' : 'In progress'
  const blocks = [
    heading(3, `${name} — ${status}`),
    ...(plan ? [paragraph('Workout name from the current plan.')] : []),
    ...(session.planWeekday === undefined ? [] : [paragraph(`Planned weekday: ${weekdays[session.planWeekday]}`)]),
  ]
  let recordedExercises = 0
  let completedSets = 0
  let unverifiedSets = 0
  const guide = session.guidance && getGuide(session)
  for (const [index, exercise] of session.exercises.entries()) {
    const slots = guide?.sets[index]
    const { prescription } = exercise
    let recordedSets = 0

    const details = [
      ...(exercise.musclesSource ? [`Muscle targets: ${exercise.musclesSource}`] : []),
      ...(exercise.instructions ? [`Exercise instructions: ${exercise.instructions}`] : []),
      ...feedbackDetails(exercise.feedback),
    ]
    if (!prescription?.length && !slots?.some(slot => !slot.prefillSource)) {
      details.push('Historical targets unavailable.')
    }
    // A separate prescription can have different set numbering from legacy values.
    for (const [setIndex, target] of (prescription ?? []).entries()) details.push(`Target set ${setIndex + 1}: ${formatSet(target)}`)
    if (slots) {
      for (const [setIndex, { target, outcome, prefillSource }] of slots.entries()) {
        if (prefillSource === 'copied' || (!outcome && prefillSource)) {
          const label = prefillSource === 'draft' ? 'Draft prefill' : 'Saved set'
          details.push(`${label} (completion unverified) ${setIndex + 1}: ${formatSet(target)}`)
          unverifiedSets++
          continue
        }
        if (prefillSource === 'saved-set' && outcome?.status === 'skipped') {
          details.push(`Saved set value ${setIndex + 1} (prescription unverified): ${formatSet(target)}`)
        }
        if (outcome?.status === 'recorded') recordedSets++
        const result = outcome?.status === 'recorded' ? `Actual ${formatSet(outcome.actual)}`
          : outcome?.status === 'skipped' ? `Skipped${outcome.reason ? ` (${outcome.reason})` : ''}`
          : 'Unrecorded'
        const targetText = prescription?.length || prefillSource ? '' : `Target ${formatSet(target)} · `
        details.push(`Set ${setIndex + 1}: ${targetText}${result}`)
      }
    } else {
      const label = session.status === 'completed' ? 'Actual set' : 'Saved set (completion unverified)'
      for (const [setIndex, actual] of exercise.sets.entries()) details.push(`${label} ${setIndex + 1}: ${formatSet(actual)}`)
      if (session.status === 'completed') recordedSets = exercise.sets.length
      else unverifiedSets += exercise.sets.length
    }
    completedSets += recordedSets
    if (recordedSets) recordedExercises++
    blocks.push(heading(4, exercise.name), ...list(details))
  }
  if (!session.exercises.length) blocks.push(paragraph('No exercises in the saved session.'))
  return { blocks, recordedExercises, completedSets, unverifiedSets }
}

function plannedWorkout(plan: Plan): ReportBlock[] {
  const source = plan.workoutDate ? 'one-time plan' : 'current recurring plan'
  return [heading(3, `${plan.name} — Planned (${source})`), ...plan.exercises.flatMap(exercise => [
    heading(4, exercise.name),
    ...list([
      ...plannedSets(exercise).map((target, index) => `Target set ${index + 1}: ${formatSet(target)}`),
      ...(exercise.musclesSource ? [`Muscle targets: ${exercise.musclesSource}`] : []),
      ...(exercise.instructions ? [`Exercise instructions: ${exercise.instructions}`] : []),
      ...(exercise.coachNotes ? [`Coach notes: ${exercise.coachNotes}`] : []),
    ]),
  ])]
}

function journalReport(entry: JournalEntry): ReportBlock[] {
  return [heading(3, 'Daily training journal'), ...list([
    ...(entry.notes ? [`Observations: ${entry.notes}`] : []),
    ...journalRatings.flatMap(({ key, label, levels }) => {
      const value = entry[key]
      return value === undefined ? [] : [`${label}: ${value}/5 · ${levels[value - 1]}`]
    }),
  ])]
}

// Treat user-entered content as text in Markdown, including on continuation lines.
function markdownText(value: string, indent = '') {
  return value.replace(/\r\n?/g, '\n').split('\n').map(line => line
    .replace(/[\\`*_{}[\]<>#~&|]/g, '\\$&')
    .replace(/^(\s*)([-+=])/g, '$1\\$2')
    .replace(/^(\s*\d+)([.)])/g, '$1\\$2')
    .replace(/^[ \t]+/g, padding => padding.replaceAll(' ', '&#32;').replaceAll('\t', '&#9;')),
  ).join(`  \n${indent}`)
}

function toMarkdown(blocks: ReportBlock[]) {
  return blocks.map(block => {
    if (block.type === 'heading') return `${'#'.repeat(block.level)} ${markdownText(block.text.replace(/\r\n?|\n/g, ' '))}`
    if (block.type === 'paragraph') return markdownText(block.text)
    return block.items.map(item => `- ${markdownText(item, '  ')}`).join('\n')
  }).join('\n\n') + '\n'
}

export function trainingReport({ period, date, personId, person, plans, sessions, journals, associations }: ReportInput): TrainingReport {
  const subjectsOf = (kind: Kind, id: string) => associations.get(keyOf(kind, id))?.filter(({ role }) => role === 'subject') ?? []
  function inScope(kind: Kind, row: Plan | Session) {
    if (row.demo) return false
    const subjects = subjectsOf(kind, row.id)
    return personId === localPersonId ? subjects.length === 0 : subjects.some(subject => subject.personId === personId)
  }
  const scopedPlans = plans.filter(plan => inScope('plan', plan)).sort(byId)
  const planById = new Map(scopedPlans.map(plan => [plan.id, plan]))
  const scopedSessions = sessions.filter(session => inScope('session', session)).sort(byId)
  const journalByDate = new Map(journals.filter(entry => entry.personId === personId).map(entry => [entry.date, entry]))
  const days = reportDays(period, date, scopedPlans)
  const weekly = period === 'week'
  const first = days[0].date
  const last = days[days.length - 1].date
  const title = weekly ? 'Weekly training report' : 'Daily training report'
  const blocks = [
    heading(1, title),
    paragraph(weekly ? `Date range: ${first} through ${last} (Monday–Sunday)` : `Report date: ${first}`),
    paragraph(personId === localPersonId ? 'Person: Local profile · workouts without a subject label'
      : `Person: ${person?.id === personId ? person.displayName : personId} · workouts with this subject label`),
  ]
  let completedWorkouts = 0
  let trainingDays = 0
  let recordedExercises = 0
  let completedSets = 0
  let unverifiedSets = 0
  const rows: ReturnType<typeof sheetsRows> = []
  const dailyBlocks = days.flatMap(day => {
    const saved = scopedSessions.filter(session => session.date === day.date)
    const planned = day.workouts.map(({ plan }) => plan).filter(plan => hasTargets(plan)
      && !saved.some(session => matchesWorkout(session, plan, day.date)))
    const entry = journalByDate.get(day.date)
    const reports = saved.map(session => sessionReport(session, planById.get(session.planId)))
    const completed = saved.filter(session => session.status === 'completed')
    completedWorkouts += completed.length
    for (const session of completed) {
      rows.push(...sheetsRows(session, dayFor(sessionWeekday(session, planById.get(session.planId)))))
    }
    if (reports.some(report => report.completedSets > 0)) trainingDays++
    for (const report of reports) {
      recordedExercises += report.recordedExercises
      completedSets += report.completedSets
      unverifiedSets += report.unverifiedSets
    }
    return [
      heading(2, `${weekdays[day.weekday]}, ${day.date}`),
      ...(!saved.length ? [paragraph(entry ? 'No saved workouts.' : 'No recorded activity.')] : []),
      ...reports.flatMap(report => report.blocks),
      ...planned.flatMap(plannedWorkout),
      ...(entry ? journalReport(entry) : []),
    ]
  })
  if (weekly) {
    blocks.push(heading(2, 'Weekly summary'), ...list([
      `Completed workouts: ${completedWorkouts}`,
      `Training days: ${trainingDays}`,
      `Recorded exercises: ${recordedExercises}`,
      `Completed sets: ${completedSets}`,
    ]), paragraph('Training days and recorded exercises each require at least one verified set.'))
    if (unverifiedSets) {
      blocks.push(paragraph(unverifiedSets === 1
        ? '1 set has unverified completion and is excluded from these totals.'
        : `${unverifiedSets} sets have unverified completion and are excluded from these totals.`))
    }
  }
  blocks.push(...dailyBlocks)
  return {
    title, blocks, markdown: toMarkdown(blocks), sheets: { first, last, rows },
    filename: weekly ? `training-week-${first}-to-${last}.md` : `training-day-${first}.md`,
  }
}
