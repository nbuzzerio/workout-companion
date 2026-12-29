import { createSession, isStandardPerformance, performanceSchema, plannedSets, type ExerciseFeedback, type Guidance, type Performance, type Plan, type Session } from './workouts.ts'
import { same } from './sync.ts'

export function startGuidedWorkout(plan: Plan, date: string): Session {
  const session = createSession(plan, date)
  const sets = session.exercises.map(exercise => plannedSets(exercise).map(target => ({ target })))
  for (const exercise of session.exercises) delete exercise.prescription
  return applyGuide({ ...session, planWeekday: plan.weekday, ...(plan.workoutDate && { actualsStartEmpty: true }) }, {
    cursor: 0, source: 'plan', sets,
  })
}

// Size a private example using the same snapshot and recorded-set projection as the runner.
// Nothing here is persisted or used to initialize the user's actuals.
export function completionAtTargets(plan: Plan): Session {
  const session = startGuidedWorkout(plan, plan.workoutDate ?? '2000-01-01')
  const guide = getGuide(session)
  for (const slot of guide.sets.flat()) {
    slot.outcome = { status: 'recorded', actual: slot.target }
    guide.cursor++
  }
  return { ...applyGuide(session, guide), status: 'completed', revision: 1 }
}

export function recoverLegacyDraft(session: Session) {
  if (session.guidance || session.revision > 0 || session.status !== 'active') return session
  // An unsaved legacy snapshot has editable defaults but no recorded-set
  // markers. Keep those values as prefills and require each set to be logged.
  const sets = session.exercises.map(exercise => exercise.sets.map(target => ({ target, prefillSource: 'draft' as const })))
  return applyGuide(session, { cursor: 0, sets })
}

// A legacy snapshot supplies editor prefills. Only a completed legacy session
// establishes that its saved sets were recorded.
export function getGuide(session: Session): Guidance {
  const completed = session.status === 'completed'
  return session.guidance ? legacyPrefills(session, session.guidance) : {
    cursor: completed ? session.exercises.reduce((sum, exercise) => sum + exercise.sets.length, 0) : 0,
    sets: session.exercises.map(exercise => exercise.sets.map(value => ({
      target: value, prefillSource: 'saved-set',
      ...(completed && { outcome: { status: 'recorded' as const, actual: value } }),
    }))),
  }
}

function legacyPrefills(session: Session, guide: Guidance): Guidance {
  const steps = guide.sets.flat()
  if (guide.source || session.actualsStartEmpty || !steps.length
    || steps.some(step => step.prefillSource || !isStandardPerformance(step.target))) return guide

  // Old saved-session resumes populated every slot with a copied outcome.
  // Old draft recovery left untouched outcomes empty and never set a weekday.
  const copied = steps.every(step => step.outcome)
  // Keep the origin when recording or skipping the last open slot removes that evidence.
  if (!copied && session.planWeekday !== undefined) return { ...guide, source: 'plan' }
  return { ...guide, sets: guide.sets.map(sets => sets.map(step => ({
    ...step,
    prefillSource: !copied ? 'draft' : step.outcome?.status === 'recorded' && same(step.target, step.outcome.actual)
      ? 'copied' : 'saved-set',
  }))) }
}

export function guideSteps(guide: Guidance) {
  return guide.sets.flatMap((sets, exerciseIndex) => sets.map((set, setIndex) => ({ ...set, exerciseIndex, setIndex })))
}

export function setActual(step: Guidance['sets'][number][number]) {
  return step.prefillSource !== 'copied' && step.outcome?.status === 'recorded' ? step.outcome.actual : undefined
}

export function guidedActualEntry(draft: WorkoutDraft, step: Guidance['sets'][number][number]) {
  const recorded = setActual(step)
  const target = step.target
  const eligible = draft.session.guidance?.source === 'plan' && !step.prefillSource && !step.outcome
    && (target.kind === 'weight' || target.kind === 'machine') && performanceSchema.safeParse(target).success
  const suggested = eligible && (!draft.session.actualsStartEmpty || draft.suggestDatedActuals === true)
  return {
    performance: recorded ?? target,
    initiallyEmpty: !recorded && Boolean(draft.session.actualsStartEmpty) && !suggested,
    recorded: Boolean(recorded),
    suggested,
  }
}

export function navigateDraft(draft: WorkoutDraft, session: Session): WorkoutDraft {
  const from = getGuide(draft.session).cursor
  const to = getGuide(session).cursor
  const parkedFields = { ...draft.parkedFields }
  if (to < from && draft.fields) parkedFields[from] = draft.fields
  // Advancing consumes the confirmed or skipped edits, including a whole skipped exercise.
  for (let cursor = from; cursor < to; cursor++) delete parkedFields[cursor]
  const fields = parkedFields[to]
  delete parkedFields[to]
  return {
    session,
    ...(draft.suggestDatedActuals && { suggestDatedActuals: true }),
    ...(fields && { fields }),
    ...(Object.keys(parkedFields).length > 0 && { parkedFields }),
  }
}

export function upcomingExercises(guide: Guidance, current: { exerciseIndex: number; setIndex: number }) {
  let exerciseNumber = 0
  return guide.sets.flatMap((sets, exerciseIndex) => {
    if (!sets.length) return []
    exerciseNumber++
    if (exerciseIndex < current.exerciseIndex) return []

    const firstSet = exerciseIndex === current.exerciseIndex ? current.setIndex + 1 : 0
    const remaining = sets.slice(firstSet).flatMap((set, offset) =>
      set.outcome?.status === 'skipped' || setActual(set) ? [] : [{ number: firstSet + offset + 1, target: set.target }])
    return remaining.length ? [{ exerciseIndex, exerciseNumber, sets: remaining }] : []
  })
}

function applyGuide(session: Session, guidance: Guidance): Session {
  if (session.status === 'completed') throw new Error('Completed history is read-only.')
  // Project only recorded, server-compatible measurements into the version 1
  // sets field. The guided slots keep targets, legacy prefills, actuals and skips.
  const exercises = session.exercises.map((exercise, index) => ({
    ...exercise,
    sets: recordedStandardSets(guidance.sets[index]),
  }))
  return { ...session, exercises, guidance }
}

function recordedStandardSets(sets: Guidance['sets'][number]) {
  return sets.map(setActual).filter(actual => actual !== undefined && isStandardPerformance(actual))
}

export function recordFeedback(session: Session, exerciseIndex: number, feedback: ExerciseFeedback): Session {
  if (session.status !== 'active') throw new Error('Open recorded results to correct a completed workout.')
  return { ...session, exercises: session.exercises.map((exercise, index) =>
    index === exerciseIndex ? { ...exercise, feedback } : exercise) }
}

export type ResultCorrection = { exerciseIndex: number } & (
  { setIndex: number; actual: Performance } | { feedback: ExerciseFeedback } | { instructions: string }
)

export function correctCompletedResults(session: Session, corrections: ResultCorrection[]): Session {
  if (session.status !== 'completed') throw new Error('Resume the active workout to edit its results.')
  const corrected = structuredClone(session)
  let guide: Guidance | undefined
  for (const correction of corrections) {
    const { exerciseIndex } = correction
    const exercise = corrected.exercises[exerciseIndex]
    if (!exercise) throw new Error('Recorded exercise not found.')
    if ('instructions' in correction) {
      if (correction.instructions.trim()) exercise.instructions = correction.instructions
      else delete exercise.instructions
    } else if ('feedback' in correction) {
      exercise.feedback = correction.feedback
    } else if (corrected.guidance) {
      // Retain the original classification before a correction can match its prefill.
      guide ??= getGuide(corrected)
      const sets = guide.sets[exerciseIndex]
      const set = sets[correction.setIndex]
      if (!set || !setActual(set)) throw new Error('Recorded set not found.')
      set.outcome = { status: 'recorded', actual: correction.actual }
      exercise.sets = recordedStandardSets(sets)
    } else {
      if (!exercise.sets[correction.setIndex] || !isStandardPerformance(correction.actual)) throw new Error('Recorded set not found.')
      exercise.sets[correction.setIndex] = correction.actual
    }
  }
  if (guide) corrected.guidance = guide
  return corrected
}

export function movePrevious(session: Session) {
  const guide = getGuide(session)
  return applyGuide(session, { ...guide, cursor: Math.max(0, guide.cursor - 1) })
}

export function movePastSkipped(session: Session) {
  const guide = getGuide(session)
  if (guideSteps(guide)[guide.cursor]?.outcome?.status !== 'skipped') throw new Error('Set must be recorded or skipped.')
  return applyGuide(session, { ...guide, cursor: guide.cursor + 1 })
}

export function recordSet(session: Session, actual: Performance, advance: boolean) {
  const guide = structuredClone(getGuide(session))
  const step = guideSteps(guide)[guide.cursor]
  if (!step) throw new Error('Set not found.')
  const set = guide.sets[step.exerciseIndex][step.setIndex]
  if (set.prefillSource === 'copied') set.prefillSource = 'saved-set'
  set.outcome = { status: 'recorded', actual }
  if (advance) guide.cursor++
  return applyGuide(session, guide)
}

export function skipSets(session: Session, scope: 'set' | 'exercise', explanation: string) {
  const guide = structuredClone(getGuide(session))
  const step = guideSteps(guide)[guide.cursor]
  if (!step) throw new Error('Set not found.')
  const reason = explanation.trim()
  const outcome = { status: 'skipped' as const, ...(reason ? { reason } : {}) }
  const exercise = guide.sets[step.exerciseIndex]
  if (scope === 'set') {
    const set = exercise[step.setIndex]
    if (set.prefillSource === 'copied') set.prefillSource = 'saved-set'
    set.outcome = outcome
    guide.cursor++
  } else {
    for (const set of exercise) {
      if (!set.outcome || set.prefillSource === 'copied') {
        if (set.prefillSource === 'copied') set.prefillSource = 'saved-set'
        set.outcome = outcome
      }
    }
    guide.cursor += exercise.length - step.setIndex
  }
  return applyGuide(session, guide)
}

type Field = {
  name: 'pounds' | 'position' | 'resistance' | 'reps' | 'seconds' | 'value'
  label: string
  value: string
  inputMode: 'text' | 'decimal' | 'numeric'
}

export function actualFields(set: Performance): Field[] {
  if (set.kind === 'freeform') return [{ name: 'value', label: 'Performance', value: set.value, inputMode: 'text' }]
  const side = set.perSide ? ' per side' : ''
  if (set.kind === 'hold') return [{ name: 'seconds', label: `Duration${side} (seconds)`, value: String(set.seconds), inputMode: 'decimal' }]
  const fields: Field[] = []
  if (set.kind === 'weight') fields.push({ name: 'pounds', label: 'Dumbbell weight (lb)', value: String(set.pounds), inputMode: 'decimal' })
  if (set.kind === 'machine') fields.push({ name: 'position', label: 'Machine position', value: set.position, inputMode: 'text' })
  if (set.kind === 'band') fields.push({ name: 'resistance', label: 'Band resistance', value: set.resistance, inputMode: 'text' })
  fields.push({ name: 'reps', label: `Repetitions${side}`, value: String(set.reps), inputMode: 'numeric' })
  return fields
}

export function readActual(base: Performance, edited?: Record<string, string>, requireEntered = false): Performance {
  if (!edited && !requireEntered) return base
  const actual = { ...base }
  for (const { name, value, inputMode } of actualFields(base)) {
    const text = edited?.[name] ?? (requireEntered ? '' : value)
    if (name === 'value') actual[name] = text
    else if (name === 'position') actual[name] = text.trim().toUpperCase()
    else if (inputMode === 'text') actual[name] = text.trim()
    else actual[name] = /^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(text.trim()) ? Number(text.replace(',', '.')) : NaN
  }
  const result = performanceSchema.safeParse(actual)
  if (result.success) return result.data
  if (actual.kind === 'machine' && !/^P\d+$/.test(actual.position)) throw new Error('Enter a machine position such as P9.')
  if (actual.kind === 'band' && !actual.resistance) throw new Error('Enter the band resistance.')
  if (actual.kind === 'freeform') throw new Error('Enter your performance.')
  throw new Error('Enter nonnegative measurements and whole repetitions.')
}

export const draftKey = 'workout-companion-draft-v1'
export interface WorkoutDraft {
  session: Session
  fields?: Record<string, string>
  parkedFields?: Record<number, Record<string, string>>
  // Local to a newly started workout. An existing saved session still uses its entry defaults.
  suggestDatedActuals?: true
}
