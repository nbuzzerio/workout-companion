import { useCallback, useRef } from 'react'
import { journalRatings, weeklyAverages } from './journal'
import type { JournalStore } from './journal-store'
import { useJournalRead } from './use-journal-read'
import { formatDay, formatWeekRange } from './weekly-planning'

export interface JournalWeek {
  first: string
  last: string
  onSelect: (date: string) => void
}

const ratingFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })

export function JournalHistory({ store, week, personId, personName, date, disabled, onOpenDay }: {
  store: JournalStore; week: JournalWeek; personId: string; personName: string; date: string
  disabled: boolean; onOpenDay: (date: string) => void
}) {
  const { first, last, onSelect } = week
  const read = useCallback(() => store.week(personId, first, last), [store, personId, first, last])
  const { data, error, retry } = useJournalRead(read)
  const heading = useRef<HTMLHeadingElement>(null)
  const entries = data?.entries ?? []
  const averages = weeklyAverages(entries)
  const previousEntry = entries.length ? undefined : data?.earlier
  const visibleEntries = previousEntry ? [previousEntry] : entries
  function openWeek(anchor?: string) {
    if (!anchor) return
    onSelect(anchor)
    heading.current?.focus()
  }
  return <section className="journal-history" aria-labelledby="journal-history-heading">
    <header>
      <div>
        <h2 id="journal-history-heading" ref={heading} tabIndex={-1}>Journal history</h2>
        <p>{personName} · {formatWeekRange(first, last)}</p>
      </div>
      {(data?.earlier || data?.later) && <nav className="actions" aria-label="Weeks with journal entries">
        <button disabled={disabled || !data.earlier} onClick={() => openWeek(data.earlier?.date)}>Earlier week</button>
        <button disabled={disabled || !data.later} onClick={() => openWeek(data.later)}>Later week</button>
      </nav>}
    </header>
    {error && <><p role="alert">{error}</p><button onClick={retry}>Retry history</button></>}
    {!error && !data && <p>Loading journal history…</p>}
    {data && entries.length === 0 && <>
      <p>{data.earlier || data.later ? 'No entries this week.' : 'No journal entries yet.'}</p>
      {previousEntry && <h3>Last entry before this week</h3>}
    </>}
    {entries.length > 0 && <>
      <h3>Weekly averages</h3>
      {averages.length ? <dl className="weekly-ratings">{averages.map(({ key, label, average, count }) =>
        <div key={key}>
          <dt>{label}</dt>
          <dd><strong>{ratingFormat.format(average)} / 5</strong>{' '}<span>{count} {count === 1 ? 'rating' : 'ratings'}</span></dd>
        </div>
      )}</dl> : <p>No ratings recorded this week.</p>}
    </>}
    {visibleEntries.length > 0 && <ol className="journal-entries" aria-label="Journal entries, newest first">{visibleEntries.map(entry =>
      <li key={entry.date}>
        <button type="button" aria-label={`Open journal for ${formatDay(entry.date)}`}
          aria-describedby={`observation-${entry.date}`} aria-current={entry.date === date ? 'date' : undefined}
          disabled={disabled} onClick={() => onOpenDay(entry.date)}>
          <time dateTime={entry.date}>{formatDay(entry.date, previousEntry ? 'full' : 'short')}</time>
          <span id={`observation-${entry.date}`}>{entry.notes?.trim() || journalRatings.filter(({ key }) => entry[key] !== undefined)
            .map(({ key, label }) => `${label} ${entry[key]}`).join(' · ')}</span>
        </button>
      </li>
    )}</ol>}
  </section>
}
