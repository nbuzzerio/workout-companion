import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { appendNote, hasObservations, journalRatings, localPersonId, type JournalEntry, type Observations } from './journal'
import type { JournalScope, JournalStore } from './journal-store'
import type { QuickNoteDraft } from './quick-note-drafts'
import { JournalHistory, type JournalWeek } from './JournalHistory'
import { useJournalRead } from './use-journal-read'
import { formatDay } from './weekly-planning'
import type { RequestConfirmation } from './ConfirmationDialog'

export interface JournalContext {
  personId: string
  personName: string
  date: string
  entry?: JournalEntry
  quickNote?: string
  scope?: JournalScope
}

export function DailyJournal({ store, personId, date, disabled, compact, week, note, onNote, onSaveNote, onPerson, onOpen, requestConfirmation }: {
  store: JournalStore; personId: string; date: string; disabled: boolean
  compact: boolean; week?: JournalWeek; note?: QuickNoteDraft; onNote: (text: string, scope?: JournalScope) => void
  onSaveNote: (scope?: JournalScope) => Promise<void>
  onPerson: (id: string) => void; onOpen: (context: JournalContext) => void
  requestConfirmation: RequestConfirmation
}) {
  const read = useCallback(() => store.day(personId, date), [store, personId, date])
  const { data: day, error, retry } = useJournalRead(read)
  const heading = useRef<HTMLHeadingElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [notice, setNotice] = useState<{ personId: string; date: string; message: string; failed?: boolean }>()
  const [adoptPerson, setAdoptPerson] = useState('')
  const panelId = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const returnFocus = useRef(false)
  useEffect(() => {
    if (expanded) input.current?.focus()
    else if (returnFocus.current) { toggle.current?.focus(); returnFocus.current = false }
  }, [expanded])
  const ready = Boolean(day)
  const entry = day?.entry
  const people = [{ id: localPersonId, name: 'Local profile' }, ...(day?.people ?? []).map(person => ({
    id: person.id, name: person.displayName + (person.archived ? ' (archived)' : ''),
  }))]
  const personName = people.find(person => person.id === personId)?.name ?? personId
  const feedback = notice?.personId === personId && notice.date === date ? notice : undefined
  const context = { personId, personName, date, entry, scope: day?.scope }
  const readOnly = Boolean(day?.linked && !day.scope)
  const quickText = note?.text ?? ''
  const quickScope = note ? note.scope : day?.scope
  const target = day?.targets.find(person => person.id === (personId === localPersonId ? adoptPerson : personId))
  function adopt() {
    if (!entry || !target || !day?.spaceId) return
    const spaceId = day.spaceId
    const space = day.spaceName ?? spaceId
    requestConfirmation(`Adopt the entry from ${personName} on ${formatDay(date)} as ${target.displayName} (${target.id}) in the personal Space ${space}? Its notes and ratings will sync to signed-in devices.`, () => {
      void store.adopt(entry, target, spaceId).then(() => {
        onPerson(target.id)
        setNotice({ personId: target.id, date, message: 'Entry adopted. It will sync when uploads are available.' })
      }).catch(error => setNotice({ personId, date, message: (error as Error).message, failed: true }))
    })
  }
  async function saveNote() {
    try {
      await onSaveNote(quickScope)
      setNotice({ personId, date, message: 'Quick note saved.' })
      returnFocus.current = true
      setExpanded(false)
    } catch (error) {
      setNotice({ personId, date, message: (error as Error).message, failed: true })
    }
  }
  const trigger = <button ref={toggle} type="button" aria-expanded={expanded} aria-controls={panelId}
    disabled={disabled || day?.deleted} onClick={() => { setNotice(undefined); setExpanded(!expanded) }}>
    {expanded ? 'Hide quick note' : 'Quick note'}
  </button>
  const summary = <>
    <time dateTime={date}>{formatDay(date, 'short')}</time>
    <label>Journal person<select value={personId} disabled={disabled || !day} onChange={event => onPerson(event.target.value)}>
      {people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
      {!people.some(person => person.id === personId) && <option value={personId}>{personName}</option>}
    </select></label>
    {error ? <><p role="alert">{error}</p><button onClick={retry}>Retry journal</button></>
      : !ready ? <p>Loading journal…</p>
      : entry ? <>
        {entry.notes && <p className="journal-notes">{entry.notes}</p>}
        <dl className="journal-summary">{journalRatings.map(({ key, label, levels }) => {
          const value = entry[key]
          return value && <div key={key}><dt>{label}</dt><dd>{value} · {levels[value - 1]}</dd></div>
        })}</dl>
      </> : <p>{day?.deleted ? 'Deleted from the personal Space.' : 'No entry for this day.'}</p>}
    {day?.linked && !day.deleted && <p>{readOnly ? 'Sign in to edit this personal Space entry.' : 'Personal Space journal. Saved changes sync across signed-in devices.'}</p>}
    {day && !day.linked && personId !== localPersonId && <p>Journal saved on this device. Existing entries need adoption to sync.</p>}
  </>
  return <><section className={compact ? 'guided-journal' : 'daily-journal plan-journal'} aria-label="Daily journal">
    {!compact && <><h2 ref={heading} tabIndex={-1}>Daily journal</h2>{summary}</>}
    <div className="actions journal-actions">
      {trigger}
      {!compact && !expanded && ready && !day?.deleted && <button disabled={disabled || readOnly} onClick={() => onOpen(context)}>{entry ? 'Edit entry' : 'Add entry'}</button>}
    </div>
    {!compact && entry && day && !day.linked && day.targets.length > 0 && <div className="actions journal-actions">
      {personId === localPersonId && <label>Adopt as Person<select value={adoptPerson} onChange={event => setAdoptPerson(event.target.value)}>
        <option value="">Choose a Person</option>
        {day.targets.map(person => <option key={person.id} value={person.id}>{person.displayName}</option>)}
      </select></label>}
      <button type="button" disabled={disabled || !target} onClick={adopt}>Adopt local entry</button>
    </div>}
    <div id={panelId} hidden={!expanded} className={compact ? 'daily-journal quick-note-panel' : 'quick-note-panel'}>
      {compact && expanded && <><h3>Daily journal</h3>{summary}</>}
      <form onSubmit={event => { event.preventDefault(); if (ready && !disabled && !readOnly && quickText.trim()) void saveNote() }}>
        <label>Quick observation<textarea ref={input} rows={2} value={quickText} disabled={disabled || !ready || readOnly}
          onChange={event => { onNote(event.target.value, quickScope); setNotice(undefined) }} /></label>
        <div className="actions journal-actions">
          <button className="primary" disabled={disabled || !ready || readOnly || !quickText.trim()}>Save note</button>
          <button type="button" disabled={disabled || !ready || readOnly}
            onClick={() => onOpen({ ...context, scope: quickText.trim() ? quickScope : context.scope, quickNote: quickText.trim() || undefined })}>Full journal</button>
        </div>
      </form>
    </div>
    {feedback?.failed && <p role="alert">{feedback.message}</p>}
    <span className="journal-notice" aria-live="polite">{!feedback?.failed && feedback?.message}</span>
  </section>
    {week && <JournalHistory store={store} week={week} personId={personId} personName={personName} date={date}
      disabled={disabled} onOpenDay={value => { week.onSelect(value); heading.current?.focus() }} />}
  </>
}

export function JournalEditor({ context, busy, error, onChange, onSave, onDelete, onCancel }: {
  context: JournalContext; busy: boolean; error: string; onChange: () => void
  onSave: (fields: Observations) => void; onDelete: () => void; onCancel: () => void
}) {
  const { entry, personName, date } = context
  const [notes, setNotes] = useState(context.quickNote ? appendNote(entry?.notes, context.quickNote) : entry?.notes ?? '')
  const [values, setValues] = useState<Omit<Observations, 'notes'>>({
    energy: entry?.energy, sleepQuality: entry?.sleepQuality, soreness: entry?.soreness, mobility: entry?.mobility,
  })
  const fields = notes.trim() ? { ...values, notes } : values
  const title = useRef<HTMLHeadingElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current!
    const opener = document.activeElement
    element.showModal()
    title.current?.focus()
    return () => {
      element.close()
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])
  return <dialog ref={dialog} className="journal-dialog" aria-label="Daily journal" aria-modal="true"
    onCancel={event => { event.preventDefault(); if (!busy) onCancel() }}>
    <section aria-label="Journal editor">
      <form className="journal-editor" onSubmit={event => { event.preventDefault(); if (hasObservations(fields)) onSave(fields) }}>
        <h2 ref={title} tabIndex={-1}>Daily journal</h2>
        <p className="journal-byline"><strong>{personName}</strong> · <time dateTime={date}>{formatDay(date)}</time></p>
        <p>{context.scope ? 'Saved changes will sync to your personal Space.' : 'Record a note or any ratings. This entry stays on this device.'}</p>
        <fieldset disabled={busy}>
          <label>Journal notes<textarea rows={3} value={notes} onChange={event => { setNotes(event.target.value); onChange() }} /></label>
          <div className="journal-ratings">{journalRatings.map(({ key, label, levels }) => <label key={key}>{label}
            <select value={values[key] ?? ''} onChange={event => {
              const next = { ...values }
              if (event.target.value) next[key] = Number(event.target.value)
              else delete next[key]
              setValues(next)
              onChange()
            }}>
              <option value="">Unrated</option>
              {levels.map((level, index) => <option key={level} value={index + 1}>{index + 1} · {level}</option>)}
            </select>
          </label>)}</div>
          {error && <p role="alert">{error}</p>}
          <div className="actions editor-actions">
            <button className="primary" disabled={!hasObservations(fields)}>Save entry</button>
            <button type="button" onClick={onCancel}>Cancel</button>
            {entry && <button type="button" onClick={onDelete}>Delete entry</button>}
          </div>
        </fieldset>
      </form>
    </section>
  </dialog>
}
