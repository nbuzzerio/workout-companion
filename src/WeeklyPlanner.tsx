import { weekdays, dayFor, formatWeekRange, matchesWorkout, moveDate, type WeekDay } from './weekly-planning'
import { TrainingReportExport } from './TrainingReportExport'

const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })

interface Props {
  week: WeekDay[]
  selectedDate: string
  selectedWorkout?: WeekDay['workouts'][number]
  today: string
  disabled: boolean
  journalPerson: string
  openDatabase: () => Promise<IDBDatabase>
  onSelect: (date: string) => void
  onReuse: () => void
}

export function WeeklyPlanner({ week, selectedDate, selectedWorkout, today, disabled, journalPerson, openDatabase, onSelect, onReuse }: Props) {
  const first = week[0].date
  const last = week[week.length - 1].date
  const previous = moveDate(first, -1) && (moveDate(selectedDate, -7) ?? moveDate(first, -1))
  const next = moveDate(last, 1) && (moveDate(selectedDate, 7) ?? moveDate(last, 1))
  return <section className="weekly-planner" aria-labelledby="weekly-planner-heading">
    <header className="weekly-heading">
      <div>
        <h2 id="weekly-planner-heading">Weekly plan</h2>
        <p id="weekly-plan-range" aria-live="polite">{formatWeekRange(first, last)}</p>
      </div>
      <div className="actions">
        <button type="button" disabled={disabled || !previous} onClick={() => previous && onSelect(previous)}>Previous week</button>
        <button type="button" disabled={disabled || selectedDate === today} onClick={() => onSelect(today)}>This week</button>
        <button type="button" disabled={disabled || !next} onClick={() => next && onSelect(next)}>Next week</button>
        <button type="button" disabled={disabled} aria-describedby="weekly-plan-range" onClick={onReuse}>Reuse previous week</button>
      </div>
    </header>
    <TrainingReportExport key={`${selectedDate}:${journalPerson}`} date={selectedDate} personId={journalPerson}
      openDatabase={openDatabase} disabled={disabled || !week.some(day => day.date === selectedDate)} weekAvailable={week.length === 7} />
    <nav className="week week-calendar" aria-label="Workout calendar">
      {week.map(day => {
        const training = day.workouts.filter(workout => workout.status !== 'Rest day')
        const selected = selectedDate === day.date
        const selectedInTraining = training.some(({ plan }) => plan.id === selectedWorkout?.plan.id)
        const extraWorkout = selected && !selectedInTraining && selectedWorkout
        const otherSessions = extraWorkout && extraWorkout.status !== 'Rest day'
          ? day.otherSessions.filter(row => !matchesWorkout(row, extraWorkout.plan, day.date))
          : day.otherSessions
        const completed = otherSessions.filter(row => row.status === 'completed').length
        const active = otherSessions.length - completed
        return <button key={day.date} type="button" aria-pressed={selected}
          aria-current={today === day.date ? 'date' : undefined} disabled={disabled} onClick={() => onSelect(day.date)}>
          <span className="calendar-date"><span aria-label={weekdays[day.weekday]}>{dayFor(day.weekday)}</span>
            <time dateTime={day.date}>{shortDate.format(new Date(`${day.date}T12:00:00Z`))}</time>
            {today === day.date && <span className="calendar-marker">Today</span>}
            {selected && <span className="calendar-marker">Selected</span>}
          </span>
          {training.length === 0 && !extraWorkout && <span className="calendar-entry">Rest day</span>}
          {training.map(({ plan, status }) => <span className="calendar-entry" key={plan.id}>
            <strong>{plan.demo && !plan.name.startsWith('DEMO') ? 'Demo ' : ''}{plan.name}</strong>
            <span data-workout-status={status}>{status}</span>
            {selected && training.length > 1 && plan.id === selectedWorkout?.plan.id && <span>Selected workout</span>}
          </span>)}
          {extraWorkout && <span className="calendar-entry">
            <strong>{extraWorkout.plan.name}</strong>
            <span data-workout-status={extraWorkout.status}>{extraWorkout.status}</span>
            <span>Selected workout</span>
          </span>}
          {selected && !selectedWorkout && training.length > 0 && <span className="calendar-entry">Rest day (selected weekday)</span>}
          {completed > 0 && <span className="calendar-entry">{completed} other completed</span>}
          {active > 0 && <span className="calendar-entry">{active} other in progress</span>}
        </button>
      })}
    </nav>
  </section>
}
