import { useEffect, useRef, useState } from 'react'
import { hasObservations, localPersonId, type JournalEntry, type Observations } from './journal'
import type { JournalStore } from './journal-store'
import { formatDay } from './weekly-planning'

const ratings = [
  { key: 'energy', label: 'Energy', levels: ['Very low', 'Low', 'Moderate', 'High', 'Very high'] },
  { key: 'sleepQuality', label: 'Sleep quality', levels: ['Very poor', 'Poor', 'Fair', 'Good', 'Very good'] },
  { key: 'soreness', label: 'Soreness', levels: ['None', 'Mild', 'Moderate', 'High', 'Severe'] },
  { key: 'mobility', label: 'Mobility', levels: ['Very limited', 'Limited', 'Moderate', 'Good', 'Excellent'] },
] as const

export interface JournalContext {
  personId: string
  personName: string
  date: string
  entry?: JournalEntry
}

export function DailyJournal({ store, personId, date, disabled, onPerson, onOpen }: {
  store: JournalStore; personId: string; date: string; disabled: boolean
  onPerson: (id: string) => void; onOpen: (context: JournalContext) => void
}) {
  const [day, setDay] = useState<Awaited<ReturnType<JournalStore['day']>> & { personId: string; date: string }>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    let latestRead = 0
    const refresh = async () => {
      const read = ++latestRead
      try {
        const result = await store.day(personId, date)
        if (active && read === latestRead) { setDay({ ...result, personId, date }); setError('') }
      } catch (failure) {
        if (active && read === latestRead) { setDay(undefined); setError((failure as Error).message) }
      }
    }
    void refresh()
    window.addEventListener('workout-storage', refresh)
    const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('workout-storage')
    if (channel) channel.onmessage = refresh
    return () => { active = false; channel?.close(); window.removeEventListener('workout-storage', refresh) }
  }, [store, personId, date, retry])

  const ready = day?.personId === personId && day.date === date
  const entry = ready ? day.entry : undefined
  const people = [{ id: localPersonId, name: 'Local profile' }, ...(day?.people ?? []).map(person => ({
    id: person.id, name: person.displayName + (person.archived ? ' (archived)' : ''),
  }))]
  const personName = people.find(person => person.id === personId)?.name ?? personId
  return <section className="daily-journal" aria-labelledby="daily-journal-title">
    <h2 id="daily-journal-title">Daily journal</h2>
    <time dateTime={date}>{formatDay(date, 'short')}</time>
    <label>Journal person<select value={personId} disabled={disabled || !day} onChange={event => onPerson(event.target.value)}>
      {people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
      {!people.some(person => person.id === personId) && <option value={personId}>{personName}</option>}
    </select></label>
    {error ? <><p role="alert">{error}</p><button onClick={() => setRetry(value => value + 1)}>Retry journal</button></>
      : !ready ? <p>Loading journal…</p>
      : <>
        {entry ? <>
          {entry.notes && <p className="journal-notes">{entry.notes}</p>}
          <dl className="journal-summary">{ratings.map(({ key, label, levels }) => {
            const value = entry[key]
            return value && <div key={key}><dt>{label}</dt><dd>{value} · {levels[value - 1]}</dd></div>
          })}</dl>
        </> : <p>No entry for this day.</p>}
        <button disabled={disabled} onClick={() => onOpen({ personId, personName, date, entry })}>{entry ? 'Edit entry' : 'Add entry'}</button>
      </>}
  </section>
}

export function JournalEditor({ context, busy, error, onChange, onSave, onDelete, onCancel }: {
  context: JournalContext; busy: boolean; error: string; onChange: () => void
  onSave: (fields: Observations) => void; onDelete: () => void; onCancel: () => void
}) {
  const { entry, personName, date } = context
  const [notes, setNotes] = useState(entry?.notes ?? '')
  const [values, setValues] = useState<Omit<Observations, 'notes'>>({
    energy: entry?.energy, sleepQuality: entry?.sleepQuality, soreness: entry?.soreness, mobility: entry?.mobility,
  })
  const fields = notes.trim() ? { ...values, notes } : values
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => { title.current?.focus() }, [])
  return <form className="journal-editor dated-editor" onSubmit={event => { event.preventDefault(); if (hasObservations(fields)) onSave(fields) }}>
    <h2 ref={title} tabIndex={-1}>Daily journal</h2>
    <p className="journal-byline"><strong>{personName}</strong> · <time dateTime={date}>{formatDay(date)}</time></p>
    <p>Record a note or any ratings. Entries stay on this device.</p>
    <fieldset disabled={busy}>
      <label>Journal notes<textarea rows={3} value={notes} onChange={event => { setNotes(event.target.value); onChange() }} /></label>
      <div className="journal-ratings">{ratings.map(({ key, label, levels }) => <label key={key}>{label}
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
}
