import { useEffect, useRef, useState } from 'react'
import { ExerciseFeedbackSummary } from './ExerciseFeedback'
import { formatDay, formatWeekRange, hasTargets, reviewWeekReuse, type WeekReuseReview } from './weekly-planning'
import { formatSet, plannedSets, type Plan, type Session } from './workouts'

interface Props {
  initialDate: string
  plans: Plan[]
  sessions: Session[]
  busy: boolean
  error: string
  onConfirm: (review: WeekReuseReview) => void
  onCancel: () => void
  onChange: () => void
}

export function WeekReusePreview({ initialDate, plans, sessions, busy, error, onConfirm, onCancel, onChange }: Props) {
  const [date, setDate] = useState(initialDate)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  const review = reviewWeekReuse(date, plans, sessions)
  const count = review?.days.reduce((total, day) => total + (day.blockedBy ? 0 : day.workouts.length), 0) ?? 0
  const destination = review && formatWeekRange(review.destinationStart, review.destinationEnd)

  return <section className="dated-editor week-reuse" aria-labelledby="week-reuse-heading">
    <h2 id="week-reuse-heading" tabIndex={-1} ref={heading}>Reuse previous week</h2>
    <fieldset disabled={busy}>
      <label>Destination week (pick any day)<input type="date" value={date} onChange={event => {
        setDate(event.target.value)
        onChange()
      }} /></label>
      {review ? <>
        <dl className="import-dates week-reuse-dates" aria-live="polite">
          <div><dt>Copy from</dt><dd>{formatWeekRange(review.sourceStart, review.sourceEnd)}</dd></div>
          <div><dt>Copy to</dt><dd>{destination}</dd></div>
        </dl>
        <p className="editor-context">Copies become one-time plans and take precedence over matching recurring workouts on those dates. Use Edit this date to adjust each copied plan before starting a workout.</p>
        {review.days.length === 0 && <p>The source week has no plans to copy. Choose another destination week or add workouts to the source week.</p>}
        {review.days.length > 0 && count === 0 && <p>All matching dates in the destination week are occupied. Choose another destination week.</p>}
        {review.days.map(day => <section className="week-reuse-day" key={day.destinationDate}>
          <h3><time dateTime={day.sourceDate}>{formatDay(day.sourceDate, 'short')}</time> to <time dateTime={day.destinationDate}>{formatDay(day.destinationDate, 'short')}</time></h3>
          {day.blockedBy ? <p className="import-notice">Skipped because {day.blockedBy} already exists on {day.destinationDate}.</p>
            : day.workouts.map(plan => <div className="week-reuse-workout" key={plan.id}>
              <h4>{plan.demo && !plan.name.startsWith('DEMO') ? 'Demo ' : ''}{plan.name}</h4>
              {!hasTargets(plan) && <p className="editor-context">Rest day</p>}
              {plan.exercises.length > 0 && <ul className="plan-preview">{plan.exercises.map(exercise => <li key={exercise.id}>
                <strong>{exercise.name}</strong><span>{plannedSets(exercise).map(formatSet).join(' · ') || 'No targets'}</span>
                {exercise.coachNotes && <ExerciseFeedbackSummary feedback={{ coachNotes: exercise.coachNotes }} />}
              </li>)}</ul>}
            </div>)}
        </section>)}
      </> : <p>Choose a destination date to see which plans can be copied.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="actions editor-actions">
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="button" className="primary" disabled={!count} onClick={() => review && onConfirm(review)}>
          {count > 0 ? `Copy ${count} ${count === 1 ? 'plan' : 'plans'} to ${destination}` : 'Copy plans'}
        </button>
      </div>
    </fieldset>
  </section>
}
