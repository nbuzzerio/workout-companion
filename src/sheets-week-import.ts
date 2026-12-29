import type { SheetsExercise, SheetsWeekRow, SheetsWorkout } from './sheets-import'
import { calendarWeekday, dayFor, moveDate, recurringOn, scheduledPlans, weekStart } from './weekly-planning'
import { isStandardPerformance, type Plan, type Session } from './workouts'

type Slot = { date: string; weekday: Plan['weekday'] }

export function importedPlan({ date, weekday, previous }: Slot & { previous?: Plan }, exercises: SheetsExercise[]): Plan {
  return {
    ...previous,
    version: 1,
    id: previous?.id ?? crypto.randomUUID(),
    name: `Imported workout · ${dayFor(weekday)} · ${date}`,
    workoutDate: date,
    weekday,
    demo: false,
    exercises: exercises.map(({ targets, ...exercise }) => ({
      ...exercise, id: crypto.randomUUID(), sets: targets.filter(isStandardPerformance), prescription: targets,
    })),
  }
}

export function inspectSheetsOccurrence({ date, weekday }: Slot, plans: Plan[], sessions: Session[]) {
  const byId = (a: Plan, b: Plan) => a.id.localeCompare(b.id)
  const dated = plans.filter(plan => plan.workoutDate === date && plan.weekday === weekday).sort(byId)
  const recurring = !dated.length && calendarWeekday(date) === weekday
    ? plans.filter(plan => recurringOn(plan, weekday, date)).sort(byId) : []
  const preserved = scheduledPlans(date, plans).filter(plan => plan.weekday !== weekday).sort(byId)
  const saved = sessions.filter(row => row.date === date)
  const blocked = saved.some(row => row.status === 'active') ? 'An active workout is saved on this date.'
    : saved.length ? 'A completed workout is saved on this date.'
      : dated.length > 1 ? 'More than one one-time plan exists for this date and day.' : undefined
  return { date, weekday, dated, recurring, preserved, saved, blocked }
}

export type SheetsOccurrence = ReturnType<typeof inspectSheetsOccurrence>

type Workout = SheetsWorkout & { destination: SheetsOccurrence; sourceDated: boolean; sourceUndated: boolean }

export function reviewSheetsWeek(rows: SheetsWeekRow[], anchor: string, plans: Plan[], sessions: Session[]) {
  const start = weekStart(anchor)
  const end = start && moveDate(start, 6)
  if (!start || !end) return undefined
  const workouts = new Map<string, Workout>()

  for (const { day, date, weekday, exercise } of rows) {
    const destinationDate = date ?? moveDate(start, (weekday + 6) % 7)!
    const key = `${destinationDate}:${weekday}`
    let workout = workouts.get(key)
    if (!workout) {
      workout = { day, destination: inspectSheetsOccurrence({ date: destinationDate, weekday }, plans, sessions),
        exercises: [], sourceDated: false, sourceUndated: false }
      workouts.set(key, workout)
    }
    if (date) workout.sourceDated = true
    else workout.sourceUndated = true
    workout.exercises.push(exercise)
  }
  return { start, end, workouts: [...workouts.values()].sort((a, b) =>
    a.destination.date.localeCompare(b.destination.date) || a.destination.weekday - b.destination.weekday) }
}
