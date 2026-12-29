import { useEffect, useRef, useState } from 'react'
import { ExerciseFeedbackFields } from './ExerciseFeedback'
import { PerformanceFields } from './PerformanceFields'
import { getGuide, readActual, setActual, type ResultCorrection } from './guided-workout'
import { formatSet, type ExerciseFeedback, type Session } from './workouts'
import { exceedsSyncRecordByteLimit } from './sync-store'

interface Props {
  session: Session
  busy: boolean
  error: string
  onChange: () => void
  onError: (message: string) => void
  onSave: (corrections: ResultCorrection[]) => void
  onCancel: () => void
}

export function RecordedResultsEditor({ session, busy, error, onChange, onError, onSave, onCancel }: Props) {
  const [setEdits, setSetEdits] = useState<Record<string, Record<string, string>>>({})
  const [feedbackEdits, setFeedbackEdits] = useState<Record<number, ExerciseFeedback>>({})
  const [instructionEdits, setInstructionEdits] = useState<Record<number, string>>({})
  const oversized = exceedsSyncRecordByteLimit(session)
  const guide = getGuide(session)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])

  function corrections() {
    return session.exercises.flatMap((exercise, exerciseIndex): ResultCorrection[] => {
      const changes: ResultCorrection[] = []
      const instructions = instructionEdits[exerciseIndex]
      if (instructions !== undefined) changes.push({ exerciseIndex, instructions })
      const feedback = feedbackEdits[exerciseIndex]
      if (feedback) changes.push({ exerciseIndex, feedback })
      guide.sets[exerciseIndex].forEach((set, setIndex) => {
        const actual = setActual(set)
        const fields = setEdits[`${exerciseIndex}:${setIndex}`]
        if (!actual || !fields) return
        try { changes.push({ exerciseIndex, setIndex, actual: readActual(actual, fields) }) }
        catch (error) { throw new Error(`${exercise.name}, set ${setIndex + 1}. ${(error as Error).message}`, { cause: error }) }
      })
      return changes
    })
  }

  return <form className="day-editor" onSubmit={event => {
    event.preventDefault()
    try { onSave(corrections()) }
    catch (error) { onError((error as Error).message) }
  }}>
    <h2 ref={heading} tabIndex={-1}>Correct recorded results</h2>
    {oversized && <p className="import-notice">Shorten long instructions or feedback to fit the 65,536-byte sync limit.
      Saving preserves the original under Advanced sync settings → Show preserved copies. The plan stays unchanged.</p>}
    <p className="editor-context">{session.demo ? 'Demo workout' : 'Workout'} · {session.date}. Save corrections to this completed workout.</p>
    <fieldset disabled={busy}>
      {session.exercises.map((exercise, exerciseIndex) => <section className="exercise" key={exerciseIndex} aria-label={exercise.name}>
        <h3>{exercise.name}</h3>
        {oversized && exercise.instructions && <label>Exercise Instructions for {exercise.name}
          <textarea rows={4} value={instructionEdits[exerciseIndex] ?? exercise.instructions} onChange={event => {
            setInstructionEdits({ ...instructionEdits, [exerciseIndex]: event.target.value })
            onChange()
          }} />
        </label>}
        {guide.sets[exerciseIndex].map((set, setIndex) => {
          const actual = setActual(set)
          const key = `${exerciseIndex}:${setIndex}`
          return <div className="editor-set" key={key}>
            <div className="editor-set-heading"><strong>Set {setIndex + 1}</strong>{session.guidance && !set.prefillSource && <span>Planned {formatSet(set.target)}</span>}</div>
            {actual ? <PerformanceFields performance={actual} label={`${exercise.name} recorded set ${setIndex + 1}`} fields={setEdits[key]}
              onChange={fields => { setSetEdits(edits => ({ ...edits, [key]: fields })); onChange() }} />
              : set.outcome?.status === 'skipped' ? <p>Skipped{set.outcome.reason && <span className="skip-reason">{set.outcome.reason}</span>}</p>
              : <p>Completion unverified · {formatSet(set.target)}</p>}
          </div>
        })}
        <ExerciseFeedbackFields feedback={feedbackEdits[exerciseIndex] ?? exercise.feedback} disabled={busy}
          onChange={feedback => { setFeedbackEdits(edits => ({ ...edits, [exerciseIndex]: feedback })); onChange() }} />
      </section>)}
      {error && <p role="alert">{error}</p>}
      <div className="actions editor-actions">
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary">Save corrections</button>
      </div>
    </fieldset>
  </form>
}
