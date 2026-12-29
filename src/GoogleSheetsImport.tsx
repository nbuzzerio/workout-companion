import { useEffect, useRef, useState } from 'react'
import { ExerciseFeedbackSummary } from './ExerciseFeedback'
import { ExerciseInstructions } from './ExerciseInstructions'
import { SheetsImportReference } from './SheetsImportReference'
import { carrySavedExerciseDetails, looksLikeWeight, parseSheetsSelection, type SheetsExercise, type SheetsWorkout } from './sheets-import'
import { reviewSheetsWeek, type SheetsOccurrence } from './sheets-week-import'
import { formatMuscleTargets, readSavedMuscleTargets } from './muscle-targets'
import { muscleIntensityLevels } from './muscle-diagram'
import { same } from './sync'
import { buildWeek, calendarWeekday, dayFor } from './weekly-planning'
import { formatSet, type Plan, type PlanExercise, type Session } from './workouts'

interface Props {
  date: string
  weekday: string
  replacing: boolean
  existingExercises: readonly PlanExercise[]
  plans: Plan[]
  sessions: Session[]
  onChange: () => void
  onCancel: () => void
  onReview: (exercises: SheetsExercise[]) => void
  onReviewWeek: (workouts: { destination: SheetsOccurrence; exercises: SheetsExercise[] }[]) => void
}

export function GoogleSheetsImport({ date, weekday, replacing, existingExercises, plans, sessions, onChange, onCancel, onReview, onReviewWeek }: Props) {
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<ReturnType<typeof parseSheetsSelection>>()
  const [anchor, setAnchor] = useState(date)
  const [approved, setApproved] = useState<Plan[]>()
  const [error, setError] = useState('')
  const [source, setSource] = useState<'targets' | 'actuals'>('targets')
  const [carryNotes, setCarryNotes] = useState(false)
  const [referenceOpen, setReferenceOpen] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const previewHeading = useRef<HTMLHeadingElement>(null)
  const referenceButton = useRef<HTMLButtonElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  useEffect(() => { if (preview) previewHeading.current?.focus() }, [preview])
  const day = weekday.slice(0, 3)
  const single = preview?.single
  const week = preview?.week && reviewSheetsWeek(preview.week, anchor, plans, sessions)
  const dateDiffers = single?.date && single.date !== date
  const dayDiffers = single && ![day.toLowerCase(), weekday.toLowerCase()].includes(single.day.trim().toLowerCase())
  function selectExercises(workout: SheetsWorkout, existing: readonly PlanExercise[]): SheetsExercise[] {
    return carrySavedExerciseDetails(workout, existing).exercises.map(({ coachNotes, actuals, ...exercise }) => ({
      ...exercise, targets: source === 'actuals' ? actuals : exercise.targets, ...(carryNotes && coachNotes && { coachNotes }),
    }))
  }
  const exercises = single && selectExercises(single, existingExercises)
  const workouts = week?.workouts.map(workout => ({ ...workout,
    exercises: selectExercises(workout, (workout.destination.dated.length === 1 ? workout.destination.dated[0]
      : workout.destination.recurring.length === 1 ? workout.destination.recurring[0] : undefined)?.exercises ?? []),
  }))
  const replacements = workouts?.flatMap(workout => workout.destination.dated) ?? []
  const allowReplacements = same(approved, replacements)
  const untouched = week && buildWeek(week.start, plans, sessions)
    .filter(day => !workouts?.some(workout => workout.destination.date === day.date))
  const blocked = week && workouts?.some(({ destination, exercises }) => destination.blocked
    || exercises.length > 200 || destination.date < week.start || destination.date > week.end)
  const allExercises = exercises ?? workouts?.flatMap(workout => workout.exercises) ?? []
  const tooManySets = allExercises.find(exercise => exercise.targets.length > 100)

  return <><form className="sheets-import" onSubmit={event => {
    event.preventDefault()
    try {
      const selection = parseSheetsSelection(text)
      if (selection.single && selection.single.exercises.length > 200) throw new Error('Copy at most 200 exercises for one workout.')
      setPreview(selection)
      setApproved(undefined)
      setError('')
    } catch (error) {
      setPreview(undefined)
      setError((error as Error).message)
    }
  }}>
    <h2 ref={heading} tabIndex={-1}>Import from Google Sheets</h2>
    {!preview && <p className="editor-context">Selected date · {day} · {date}</p>}
    {replacing && !preview?.week && <p className="import-notice">Single workout · Confirming will replace the one-time plan for {day} · {date}.</p>}
    <div id="sheets-import-help">
      <p>Copy one workout or a Monday–Sunday week, from CURRENT WEEK through Coach Notes. A single workout uses the selected date and weekday. For a week, leave Date blank to place each Day in the week you choose.</p>
      <p>Optional columns are Muscle Targets and Exercise Instructions, in that order. Use muscle pairs such as <code>chest:high, arms:low</code> with intensities {muscleIntensityLevels.join(', ')}.</p>
    </div>
    <label>Paste Google Sheets cells<textarea rows={5} value={text} spellCheck={false} autoCapitalize="off" autoCorrect="off"
      aria-describedby="sheets-import-help" aria-invalid={Boolean(error)} onChange={event => {
        setText(event.target.value)
        setPreview(undefined)
        setError('')
        onChange()
      }} /></label>
    {error && <p role="alert">{error}</p>}
    <div className="actions editor-actions import-paste-actions">
      <button type="button" onClick={onCancel}>Cancel</button>
      <button type="submit" className="primary">Preview import</button>
      <button ref={referenceButton} type="button" className="import-reference-button" aria-label="Workout import reference"
        aria-haspopup="dialog" title="Workout import reference" onClick={() => setReferenceOpen(true)}>
        <span aria-hidden="true">i</span>
      </button>
    </div>
    {preview && <section className="import-preview" aria-labelledby="import-preview-heading">
      <h3 id="import-preview-heading" ref={previewHeading} tabIndex={-1}>Exercises and targets</h3>
      {single && <dl className="import-dates">
        <div><dt>Spreadsheet workout</dt><dd>{single.day} · {single.date ?? 'Date omitted'}</dd></div>
        <div><dt>Selected destination</dt><dd>{day} · {date}</dd></div>
      </dl>}
      {(dateDiffers || dayDiffers) && <p className="import-notice">
        {dateDiffers && dayDiffers ? 'The spreadsheet date and day differ' : dateDiffers ? 'The spreadsheet date differs' : 'The spreadsheet day differs'} from the selected workout. The import will use {day} · {date}.
      </p>}
      {preview.week && <>
        <label>Week containing<input type="date" value={anchor} onChange={event => {
          setAnchor(event.target.value)
          setApproved(undefined)
          onChange()
        }} /></label>
        {week ? <p className="import-range">Selected week · {week.start} through {week.end}</p> : <p role="alert">Choose a date in the destination week.</p>}
      </>}
      <fieldset className="import-options">
        <legend>Prescription source</legend>
        <label><input type="radio" name="prescription-source" checked={source === 'targets'}
          onChange={() => setSource('targets')} />Use Target values</label>
        <label><input type="radio" name="prescription-source" checked={source === 'actuals'}
          onChange={() => setSource('actuals')} />Use Actual values</label>
      </fieldset>
      {source === 'actuals' && <p>Blank Actual cells and skipped sets add no targets.</p>}
      <label className="import-note-option"><input type="checkbox" checked={carryNotes}
        onChange={event => setCarryNotes(event.target.checked)} />Carry forward Coach Notes</label>
      <p>{carryNotes ? 'Coach Notes will carry forward. RIR, Mobility, and Pain/Notes will start blank.' : 'Exercise feedback will start blank.'}</p>
      {exercises && <>
        {!exercises.some(exercise => exercise.targets.length) && <p className="import-notice">Add at least one target during review to start this workout.</p>}
        <p role="status">{exercises.length} {exercises.length === 1 ? 'exercise' : 'exercises'} ready to review.</p>
        <FreeformNotice exercises={exercises} />
        <ExercisePreview exercises={exercises} />
      </>}
      {week && workouts && <>
        <p role="status">{workouts.length} plans · {allExercises.length} rows · {allExercises.reduce((count, row) => count + row.targets.length, 0)} sets</p>
        {workouts.map(({ day, destination, exercises, sourceDated, sourceUndated }) => {
          const { date, weekday, dated, recurring, blocked, saved, preserved } = destination
          const calendarDay = dayFor(calendarWeekday(date))
          const sets = exercises.reduce((count, row) => count + row.targets.length, 0)
          return <section key={`${date}:${weekday}`} className="import-workout">
            <div className="import-day"><h4>{dayFor(weekday)} · {date}</h4>
              <strong>{sets ? `${sets} ${sets === 1 ? 'set' : 'sets'}` : 'Rest day · No sets'}</strong></div>
            {sourceDated && <p>Sheet rows · {day} · {date}{sourceUndated && ' and undated rows'}</p>}
            {sourceDated && calendarWeekday(date) !== weekday && <p className="import-notice">Date mismatch. {date} falls on {calendarDay}. The plan will keep its {dayFor(weekday)} workout day.</p>}
            {sourceDated && (date < week.start || date > week.end) && <p className="import-notice">This date is outside the selected week. Choose the week containing {date} or clear that Date cell in Sheets and paste again.</p>}
            {dated.length > 0 && <p className="import-notice">One-time {dated.length === 1 ? 'plan' : 'plans'} at this destination · {dated.map(plan => plan.name).join(', ')}</p>}
            {recurring.length > 0 && <p>A one-time plan will cover this occurrence of {recurring.map(plan => plan.name).join(', ')}. The series continues.</p>}
            {preserved.length > 0 && <p>Also scheduled · {preserved.map(plan => plan.name).join(', ')}</p>}
            {!dated.length && !recurring.length && !blocked && <p>New one-time plan</p>}
            {blocked && <p className="import-notice">{blocked}</p>}
            {saved.map(row => <p key={row.id}>{row.status === 'active' ? 'Active' : 'Completed'} · {plans.find(plan => plan.id === row.planId)?.name ?? row.exercises.map(exercise => exercise.name).join(', ')}</p>)}
            {exercises.length > 200 && <p className="import-notice">Copy at most 200 exercises for one workout.</p>}
            <FreeformNotice exercises={exercises} />
            <details><summary>{exercises.map(row => row.name).join(' · ')}</summary><ExercisePreview exercises={exercises} /></details>
          </section>
        })}
        {untouched && untouched.length > 0 && <p>Unchanged · {untouched.map(day =>
          `${dayFor(day.weekday)} ${day.date}${day.workouts.length || day.otherSessions.length ? ' (existing schedule kept)' : ' (rest)'}`).join(', ')}</p>}
        {blocked ? <p role="alert">Resolve the blocked destinations or update the pasted rows before importing. The week is saved together.</p>
          : replacements.length > 0 && <label className="import-note-option"><input type="checkbox" checked={allowReplacements}
            onChange={event => setApproved(event.target.checked ? replacements : undefined)} />Replace the listed one-time plans</label>}
      </>}
      {tooManySets && <p role="alert">{tooManySets.name} has more than 100 targets. Reduce its targets in Sheets and copy the rows again.</p>}
      <div className="actions editor-actions"><button type="button" className="primary"
        disabled={Boolean(tooManySets || (!exercises && (!workouts || blocked || (replacements.length && !allowReplacements))))}
        onClick={() => { if (exercises) onReview(exercises); else if (workouts) onReviewWeek(workouts) }}>Review and edit exercises</button></div>
    </section>}
  </form>
    {referenceOpen && <SheetsImportReference onDismiss={() => {
      setReferenceOpen(false)
      referenceButton.current?.focus()
    }} />}
  </>
}

function FreeformNotice({ exercises }: { exercises: SheetsExercise[] }) {
  const textSets = exercises.flatMap(({ name, targets }) => targets.flatMap((target, index) =>
    target.kind === 'freeform' ? [{ name, number: index + 1, value: target.value }] : []))
  if (!textSets.length) return null
  const suspect = textSets.find(set => looksLikeWeight(set.value))
  return <p className={suspect ? 'import-notice' : 'editor-context'}>
    {textSets.length === 1 ? '1 set uses a single text box.' : `${textSets.length} sets use a single text box each.`}
    {suspect && <> Check {suspect.name}, set {suspect.number}. For separate weight and reps, use <code>21 lb x 10</code>.</>}
  </p>
}

function ExercisePreview({ exercises }: { exercises: SheetsExercise[] }) {
  return <ul className="plan-preview">{exercises.map(({ name, targets, coachNotes, musclesSource, instructions }, index) => {
    const muscleTargets = formatMuscleTargets(readSavedMuscleTargets(musclesSource))
    return <li key={index}>
      <strong>{name}</strong>
      {targets.length ? <ol>{targets.map((target, index) => <li key={index}>{formatSet(target)}
        {target.kind === 'freeform' && <span>Freeform · one text box</span>}</li>)}</ol> : <span>No targets</span>}
      {muscleTargets && <span>Muscle targets: {muscleTargets}</span>}
      <ExerciseInstructions instructions={instructions} name={name} />
      {coachNotes && <ExerciseFeedbackSummary feedback={{ coachNotes }} />}
    </li>
  })}</ul>
}
