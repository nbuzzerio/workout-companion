import { createPlan, sessionWeekday, validateSession, type PlanExercise, type Plan, type Session } from './workouts'
import { completionAtTargets, correctCompletedResults, draftKey, type ResultCorrection } from './guided-workout'
import { keyOf, planSchema, same } from './sync'
import { allStores, openDatabase, request, transaction } from './database'
import { backup, enqueue, exceedsSyncRecordByteLimit, syncRecordByteLimit, syncRecordBytes, type Meta, type Pending } from './sync-store'
import { reviewPlanMove, type PlanMoveReview } from './plan-move'
import { inspectSheetsOccurrence, type SheetsOccurrence } from './sheets-week-import'
import { hasTargets, reviewWeekReuse, type WeekReuseReview } from './weekly-planning'
export { openDatabase } from './database'

const planSyncLimit = syncRecordByteLimit.toLocaleString('en-US')

function checkPlanSize(plan: Plan, label: string, retry = 'then try again.', checkCompletion = true) {
  if (exceedsSyncRecordByteLimit(plan)) {
    throw new Error(`${label} exceeds the ${planSyncLimit}-byte sync limit. Shorten its exercise instructions or other long text, ${retry}`)
  }
  if (!checkCompletion || !hasTargets(plan)) return
  const completed = completionAtTargets(plan)
  // Allow for a saved revision after each set and a final save. Feedback and different
  // measurements are unrestricted, so the actual record is also checked at save time.
  const bytes = syncRecordBytes({ ...completed, revision: completed.guidance!.cursor + 1 })
  if (bytes > syncRecordByteLimit) {
    throw new Error(`${label} would exceed the ${planSyncLimit}-byte sync limit when completed at the planned targets (${bytes.toLocaleString('en-US')} bytes). Shorten instructions or other long text, ${retry}`)
  }
}

async function checkQueuedPlanSizes(tx: IDBTransaction, affected: ReadonlyMap<string, string>) {
  const pending = await request(tx.objectStore('syncOutbox').getAll()) as Pending[]
  // A valid latest edit still depends on every earlier edit for its record.
  const oversized = pending.find(row => row.kind === 'plan' && affected.has(row.recordId)
    && row.value && exceedsSyncRecordByteLimit(row.value))
  if (oversized) {
    throw new Error(`A pending edit for ${affected.get(oversized.recordId)} exceeds the ${planSyncLimit}-byte sync limit. Save a shortened version of that plan if needed. Reconnect and choose Sync, then use Review conflicts and confirm Keep local version for the shortened plan before trying again.`)
  }
}

export class SessionStore {
  readonly open: () => Promise<IDBDatabase>
  constructor(open: () => Promise<IDBDatabase> = openDatabase) { this.open = open }
  async ensurePlan(plan: Plan) {
    return transaction(this.open, allStores, 'readwrite', async tx => {
      const object = tx.objectStore('plans'); const prior = await request(object.get(plan.id))
      if (prior && prior.version !== 1) throw new Error('Unsupported plan version. Data retained.')
      // A remote tombstone must not be undone by the built-in demo initializer.
      const meta = await request(tx.objectStore('syncMeta').get(`plan:${plan.id}`))
      if (!prior && !meta) { await request(object.add(plan)); await enqueue(tx, 'plan', plan) }
    })
  }
  async list(date?: string): Promise<Session[]> {
    return transaction(this.open, ['sessions'], 'readonly', async tx => {
      const rows = await request(tx.objectStore('sessions').getAll()) as Session[]
      rows.forEach(validateSession)
      return rows.filter(s => !date || s.date === date).sort((a, b) => b.date.localeCompare(a.date))
    })
  }
  async plans(): Promise<Plan[]> {
    return transaction(this.open, ['plans'], 'readonly', async tx => request(tx.objectStore('plans').getAll()) as Promise<Plan[]>)
  }
  async saveImportedPlan(plan: Plan, expected?: Plan): Promise<Plan> {
    return this.saveDatedPlan(plan, 'importing', expected)
  }
  async saveImportedWeek(workouts: { plan: Plan; destination: SheetsOccurrence }[]): Promise<Plan[]> {
    const reviewed = structuredClone(workouts)
    const slots = new Set(reviewed.map(({ destination }) => `${destination.date}:${destination.weekday}`))
    const ids = new Set(reviewed.map(({ plan }) => plan.id))
    if (!reviewed.length || slots.size !== reviewed.length || ids.size !== reviewed.length
      || reviewed.some(({ plan, destination }) => plan.workoutDate !== destination.date || plan.weekday !== destination.weekday
        || !planSchema.safeParse(plan).success)) {
      throw new Error('Check the workout dates, exercise names and planned targets for the week.')
    }
    for (const { plan, destination } of reviewed) {
      checkPlanSize(plan, `The plan for ${destination.date}`, 'then confirm the week again.')
    }
    return transaction(this.open, allStores, 'readwrite', async tx => {
      const object = tx.objectStore('plans')
      const plans = await request(object.getAll()) as Plan[]
      const sessions = await request(tx.objectStore('sessions').getAll()) as Session[]
      if (globalThis.localStorage?.getItem(draftKey)) {
        throw new Error('A workout draft is open. Save or discard it before importing.')
      }
      await checkQueuedPlanSizes(tx, new Map(reviewed.map(({ plan, destination }) => [plan.id, `the plan for ${destination.date}`])))
      for (const { plan, destination } of reviewed) {
        const current = inspectSheetsOccurrence(destination, plans, sessions)
        const prior = plans.find(row => row.id === plan.id)
        if (current.blocked || !same(current, destination) || !same(prior, current.dated[0])) {
          throw new Error(`The destination for ${destination.date} changed or is blocked. Reopen the importer to review the latest plans and workouts.`)
        }
        const key = keyOf('plan', plan.id)
        const meta = await request(tx.objectStore('syncMeta').get(key)) as Meta | undefined
        if (meta?.opaque || meta?.deleted || (!prior && meta) || await request(tx.objectStore('syncConflicts').get(key))) {
          throw new Error(`A sync conflict affects the plan for ${destination.date}. Resolve it before importing.`)
        }
      }
      for (const { plan, destination } of reviewed) {
        const prior = destination.dated[0]
        if (same(prior, plan)) continue
        await request(prior ? object.put(plan) : object.add(plan))
        await enqueue(tx, 'plan', plan)
      }
      return reviewed.map(({ plan }) => plan)
    })
  }
  async schedulePlan(plan: Plan, template?: Plan): Promise<Plan> {
    return this.saveDatedPlan(plan, 'scheduling', undefined, template)
  }
  async movePlan(expected: PlanMoveReview) {
    const reviewed = structuredClone(expected)
    return transaction(this.open, allStores, 'readwrite', async tx => {
      const object = tx.objectStore('plans')
      const plans = await request(object.getAll()) as Plan[]
      const sessions = await request(tx.objectStore('sessions').getAll()) as Session[]
      const current = reviewPlanMove(reviewed.source.plan.id, reviewed.source.date, reviewed.destination, plans, sessions, reviewed.swap?.plan.id)
      if (!('review' in current) || !same(current.review, reviewed)) {
        throw new Error('The plans or saved workouts changed. Review the latest plans before confirming.')
      }
      const { source, swap, destination, exclusions } = current.review
      const originals = [source.plan, ...(swap ? [swap.plan] : []), ...exclusions.map(({ plan }) => plan)]
      await checkQueuedPlanSizes(tx, new Map(originals.map(plan => [plan.id, `“${plan.name}” (${plan.workoutDate ?? 'recurring plan'})`])))
      const metadata = new Map<string, Meta>()
      for (const id of new Set(originals.map(plan => plan.id))) {
        const key = keyOf('plan', id)
        const meta = await request(tx.objectStore('syncMeta').get(key)) as Meta | undefined
        if (meta?.opaque || await request(tx.objectStore('syncConflicts').get(key))) {
          throw new Error('Resolve the sync conflict for these plans before moving them.')
        }
        if (meta) metadata.set(id, meta)
      }
      if (globalThis.localStorage?.getItem(draftKey)) {
        throw new Error('A workout draft is open. Save or discard it before moving plans.')
      }
      const updates = new Map<string, Plan>()
      for (const { plan, date } of exclusions) {
        const previous = updates.get(plan.id) ?? plan
        updates.set(plan.id, { ...plan, excludedDates: [...(previous.excludedDates ?? []), date].sort() })
      }
      function relocate(plan: Plan, workoutDate: string) {
        if (plan.workoutDate) return { plan: { ...plan, workoutDate }, fromSeries: undefined }
        const occurrence = { ...plan, workoutDate }
        delete occurrence.excludedDates
        return { plan: createPlan(occurrence), fromSeries: plan.id }
      }
      const moves = [relocate(source.plan, destination)]
      if (swap) moves.push(relocate(swap.plan, source.date))
      const changes = [...Array.from(updates.values(), plan => ({ plan, fromSeries: undefined })), ...moves]
      // A move can only be saved if both the dated plans and the recurring exclusions can sync.
      for (const { plan } of changes) {
        if (!planSchema.safeParse(plan).success) throw new Error('Check the workout dates and targets before moving these plans.')
        // Exclusion-only updates do not change the workout contents of a legacy series.
        checkPlanSize(plan, `“${plan.name}” (${plan.workoutDate ?? 'recurring plan'})`, 'then try again.', Boolean(plan.workoutDate))
      }
      for (const { plan, fromSeries } of changes) {
        if (fromSeries) await request(object.add(plan))
        else await request(object.put(plan))
        await enqueue(tx, 'plan', plan, plan.id, fromSeries ? metadata.get(fromSeries)?.people : undefined)
      }
      return { moved: moves[0].plan, plans: changes.map(({ plan }) => plan) }
    })
  }
  async reuseWeek(expected: WeekReuseReview): Promise<Plan[]> {
    const reviewed = structuredClone(expected)
    return transaction(this.open, allStores, 'readwrite', async tx => {
      const object = tx.objectStore('plans')
      const plans = await request(object.getAll()) as Plan[]
      const sessions = await request(tx.objectStore('sessions').getAll()) as Session[]
      const current = reviewWeekReuse(reviewed.destinationStart, plans, sessions)
      if (!current || !same(current, reviewed)) throw new Error('The weekly plan or saved workouts changed. Review the updated preview before copying.')

      const copies = current.days.filter(day => !day.blockedBy).flatMap(({ destinationDate, workouts }) =>
        workouts.map(({ name, weekday, demo, exercises }) => createPlan({
          name, weekday, demo, workoutDate: destinationDate,
          exercises: exercises.map(exercise => ({
            ...exercise, id: crypto.randomUUID(), progressionId: exercise.progressionId ?? exercise.id,
          })),
        })))
      if (!copies.length) throw new Error('There are no plans available to copy into this week.')
      if (copies.some(plan => !planSchema.safeParse(plan).success)) throw new Error('Check the exercise names and planned targets in the source week.')
      for (const plan of copies) checkPlanSize(plan, `The plan for ${plan.workoutDate}`)
      for (const plan of copies) {
        await request(object.add(plan))
        await enqueue(tx, 'plan', plan)
      }
      return copies
    })
  }
  private async saveDatedPlan(plan: Plan, action: 'importing' | 'scheduling', expected?: Plan, template?: Plan): Promise<Plan> {
    const saved = structuredClone(plan)
    const original = structuredClone(expected)
    const source = structuredClone(template)
    if (!saved.workoutDate || !planSchema.safeParse(saved).success) throw new Error('Check the workout date, exercise names and planned targets.')
    return transaction(this.open, allStores, 'readwrite', async tx => {
      const object = tx.objectStore('plans')
      const plans = await request(object.getAll()) as Plan[]
      const prior = plans.find(plan => plan.id === saved.id)
      const sameSlot = (plan: Plan) => plan.workoutDate === saved.workoutDate && plan.weekday === saved.weekday
      if (!same(prior, original) || (prior ? !sameSlot(prior) : plans.some(sameSlot))) {
        throw new Error('The plan for this date and day changed. Reopen it to review the latest plan.')
      }
      if (source && !same(plans.find(plan => plan.id === source.id), source)) {
        throw new Error('The recurring plan changed. Reopen it to copy the latest plan.')
      }
      const sessions = await request(tx.objectStore('sessions').getAll()) as Session[]
      if (sessions.some(session => session.status === 'active' && session.date === saved.workoutDate
        && sessionWeekday(session, plans.find(plan => plan.id === session.planId)) === saved.weekday)) {
        throw new Error(`An active workout exists for this date and day. Resume and finish it before ${action}.`)
      }
      if (same(prior, saved)) return saved
      checkPlanSize(saved, `The plan for ${saved.workoutDate}`)
      await request(object.put(saved))
      await enqueue(tx, 'plan', saved)
      return saved
    })
  }
  async savePlan(expected: Plan, exercises: PlanExercise[], { requireUnstarted = false } = {}): Promise<Plan> {
    const original = structuredClone(expected)
    const changes = structuredClone(exercises)
    return transaction(this.open, allStores, 'readwrite', async tx => {
      const object = tx.objectStore('plans')
      const prior = await request(object.get(original.id)) as Plan | undefined
      if (!prior || prior.version !== 1 || !same(prior, original)) throw new Error('Plan changed. Reopen the editor to load the latest plan.')
      if (requireUnstarted) {
        const key = keyOf('plan', prior.id)
        const meta = await request(tx.objectStore('syncMeta').get(key)) as Meta | undefined
        if (meta?.opaque || meta?.deleted || await request(tx.objectStore('syncConflicts').get(key))) {
          throw new Error('Resolve the sync conflict for this plan before converting its targets.')
        }
        // A different tab or a sync download may have started this plan during review.
        const sessions = await request(tx.objectStore('sessions').getAll()) as Session[]
        if (globalThis.localStorage?.getItem(draftKey) || sessions.some(row => row.planId === prior.id)) {
          throw new Error('A draft is open or this plan has already started. Reopen the editor to review the latest workout.')
        }
      }
      const saved = { ...prior, exercises: changes }
      if (!planSchema.safeParse(saved).success) throw new Error('Check the exercise names and planned targets.')
      if (same(prior, saved)) return prior
      checkPlanSize(saved, `“${saved.name}” (${saved.workoutDate ?? 'recurring plan'})`)
      await request(object.put(saved))
      await enqueue(tx, 'plan', saved)
      return saved
    })
  }
  async reopen(id: string) { return (await this.list()).find(s => s.id === id) }
  async save(session: Session, allowOversizedLocalSave = false): Promise<Session> {
    validateSession(session); const snapshot = structuredClone(session)
    const saved = { ...snapshot, revision: snapshot.revision + 1 }
    if (!allowOversizedLocalSave && exceedsSyncRecordByteLimit(saved)) {
      throw new Error(`This workout exceeds the ${planSyncLimit}-byte sync limit. Shorten long text or confirm a local-only save.`)
    }
    return transaction(this.open, allStores, 'readwrite', async tx => {
      const object = tx.objectStore('sessions'); const prior = await request(object.get(snapshot.id)) as Session | undefined
      if ((prior && (prior.version !== 1 || prior.status === 'completed' || prior.revision !== snapshot.revision || prior.date !== snapshot.date || prior.planId !== snapshot.planId)) || (!prior && snapshot.revision !== 0)) throw new Error('Session changed or completed. Reopen the saved session.')
      await request(object.put(saved)); await enqueue(tx, 'session', saved)
      return saved
    })
  }
  async complete(session: Session, allowOversizedLocalSave = false) {
    return this.save({ ...session, status: 'completed' }, allowOversizedLocalSave)
  }
  async correctResults(expected: Session, corrections: ResultCorrection[]): Promise<Session> {
    const original = structuredClone(expected)
    const changes = structuredClone(corrections)
    return transaction(this.open, allStores, 'readwrite', async tx => {
      const object = tx.objectStore('sessions')
      const prior = await request(object.get(original.id)) as Session | undefined
      if (!prior || !same(prior, original)) throw new Error('Workout changed. Reopen the saved workout to load the latest results.')
      const corrected = correctCompletedResults(prior, changes)
      if (same(prior, corrected)) return prior
      const saved = { ...corrected, revision: prior.revision + 1 }
      validateSession(saved)
      if (exceedsSyncRecordByteLimit(saved)) {
        throw new Error(`These corrections exceed the ${planSyncLimit}-byte sync limit by ${syncRecordBytes(saved) - syncRecordByteLimit} bytes. Shorten long text and save again. Your original workout is unchanged.`)
      }
      if (exceedsSyncRecordByteLimit(prior)) await backup(tx, `Before correcting oversized workout on ${prior.date}`)
      await request(object.put(saved))
      await enqueue(tx, 'session', saved)
      return saved
    })
  }
}
