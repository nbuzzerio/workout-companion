import { calendarWeekday, hasTargets, moveDate, recurringOn, scheduledPlans } from './weekly-planning'
import { sessionWeekday, type Plan, type Session } from './workouts'

type Occurrence = { plan: Plan; date: string }
export type PlanMoveReview = {
  source: Occurrence
  destination: string
  swap?: Occurrence
  exclusions: Occurrence[]
}

export function canMovePlan(plan: Plan, date: string, plans: Plan[], sessions: Session[]) {
  return moveDate(date, 0) === date && hasTargets(plan) && scheduledPlans(date, plans).some(row => row.id === plan.id)
    && !sessions.some(row => row.date === date && (row.planId === plan.id
      || sessionWeekday(row, plans.find(plan => plan.id === row.planId)) === plan.weekday))
}

export function reviewPlanMove(sourceId: string, sourceDate: string, destination: string, plans: Plan[], sessions: Session[], swapId?: string):
  { review: PlanMoveReview; choices?: Plan[] } | { choices: Plan[] } | { blocked: string } {
  if (moveDate(destination, 0) !== destination) return { blocked: 'Choose a destination date.' }
  if (sourceDate === destination) return { blocked: 'Choose a different destination date.' }
  const plan = plans.find(plan => plan.id === sourceId)
  if (!plan || !canMovePlan(plan, sourceDate, plans, sessions)) {
    return { blocked: 'The original workout is no longer available to move. Started and completed workouts stay on their dates.' }
  }
  if (sessions.some(row => row.date === destination)) {
    return { blocked: 'A started or completed workout is saved on the destination date. Choose another date.' }
  }
  const destinationPlans = scheduledPlans(destination, plans).filter(plan => plan.workoutDate || hasTargets(plan))
  const candidates = destinationPlans.filter(hasTargets)
  if (destinationPlans.length && !candidates.length) {
    return { blocked: 'A one-time rest plan is saved on the destination date. Choose another date.' }
  }
  const keptAtSource = scheduledPlans(sourceDate, plans).filter(row => row.id !== plan.id && (row.workoutDate || hasTargets(row)))
  const savedAtSource = sessions.filter(row => row.date === sourceDate).map(row => sessionWeekday(row, plans.find(plan => plan.id === row.planId)))
  const eligible = candidates.filter(target =>
    !keptAtSource.some(row => row.weekday === target.weekday) && !savedAtSource.includes(target.weekday)
    && !destinationPlans.some(row => row.id !== target.id && row.weekday === plan.weekday))
  if (candidates.length && !eligible.length) return { blocked: 'Swapping would overlap another workout. Choose another date.' }
  const choices = eligible.length > 1 ? eligible : undefined
  const target = choices ? choices.find(plan => plan.id === swapId) : eligible[0]
  if (choices && !target) return { choices }

  const source = { plan, date: sourceDate }
  const swap = target && { plan: target, date: destination }
  // A departing one-time override must also leave its previously covered occurrence off the calendar.
  const exclusions = (swap ? [source, swap] : [source]).flatMap(({ plan, date }) =>
    (plan.workoutDate ? plans.filter(row => calendarWeekday(date) === plan.weekday && recurringOn(row, plan.weekday, date)) : [plan])
      .map(plan => ({ plan, date })))
  return { review: { source, destination, swap, exclusions }, choices }
}
