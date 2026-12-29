import { useEffect, useRef, useState } from 'react'
import { reviewPlanMove, type PlanMoveReview } from './plan-move'
import { same } from './sync'
import { formatDay, weekdays } from './weekly-planning'
import type { Plan, Session } from './workouts'

interface Props {
  source: Plan
  sourceDate: string
  plans: Plan[]
  sessions: Session[]
  busy: boolean
  error: string
  onConfirm: (review: PlanMoveReview) => void
  onCancel: () => void
  onChange: () => void
}

export function PlanMovePreview({ source, sourceDate, plans, sessions, busy, error, onConfirm, onCancel, onChange }: Props) {
  const [destination, setDestination] = useState('')
  const [swapId, setSwapId] = useState('')
  const [reviewed, setReviewed] = useState<PlanMoveReview>()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])

  const current = reviewPlanMove(source.id, sourceDate, destination, plans, sessions, swapId)
  const review = 'review' in current ? current.review : undefined
  const choices = 'choices' in current ? current.choices : undefined
  const stale = review && !same(review, reviewed)
  const excludes = reviewed?.exclusions

  return <section className="dated-editor" aria-labelledby="plan-move-heading">
    <h2 id="plan-move-heading" ref={heading} tabIndex={-1}>Move or swap workout</h2>
    <p><strong>{reviewed?.source.plan.name ?? source.name}</strong> on <time dateTime={sourceDate}>{formatDay(sourceDate)}</time></p>
    <fieldset disabled={busy}>
      <label>Destination date<input type="date" value={destination} onChange={event => {
        const date = event.target.value
        const next = reviewPlanMove(source.id, sourceDate, date, plans, sessions)
        setDestination(date)
        setSwapId('')
        setReviewed('review' in next ? next.review : undefined)
        onChange()
      }} /></label>
      {choices && <label>Workout to swap<select value={choices.some(plan => plan.id === swapId) ? swapId : ''} onChange={event => {
        const id = event.target.value
        const next = reviewPlanMove(source.id, sourceDate, destination, plans, sessions, id)
        setSwapId(id)
        setReviewed('review' in next ? next.review : undefined)
        onChange()
      }}>
        <option value="">Choose a workout</option>
        {choices.map(plan => <option key={plan.id} value={plan.id}>{plan.name} ({weekdays[plan.weekday]})</option>)}
      </select></label>}
      <div aria-live="polite">
        {'blocked' in current ? <p className={destination ? 'import-notice' : 'editor-context'}>{current.blocked}</p>
          : stale ? <p className="import-notice">The plans changed. Review the latest plans to continue.</p>
          : reviewed && <>
            <ul>
              <li>{reviewed.source.plan.name} moves to {formatDay(destination)}.</li>
              {reviewed.swap && <li>{reviewed.swap.plan.name} moves to {formatDay(sourceDate)}.</li>}
            </ul>
            {!!excludes?.length && <>
              <p>Only the listed recurring dates are skipped. The series continue on their usual dates.</p>
              <ul>{excludes.map(({ plan, date }) => <li key={`${plan.id}:${date}`}>{plan.name} on {formatDay(date)}</li>)}</ul>
            </>}
          </>}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="actions editor-actions">
        <button type="button" onClick={onCancel}>Cancel</button>
        {stale ? <button type="button" onClick={() => { setReviewed(review); onChange() }}>Review latest plans</button>
          : <button className="primary" type="button" disabled={!review || !reviewed} onClick={() => reviewed && onConfirm(reviewed)}>
            {reviewed?.swap || choices ? (excludes?.length ? 'Swap these occurrences' : 'Confirm swap')
              : excludes?.length ? 'Move this occurrence' : 'Confirm move'}
          </button>}
      </div>
    </fieldset>
  </section>
}
