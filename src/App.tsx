import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react'
import { SessionStore } from './storage'
import { assertDate, createPlan, demoPlan, formatSet, plannedSets, sessionWeekday, validateSession, type PlanExercise, type Session, type Plan } from './workouts'
import { draftKey, getGuide, guidedActualEntry, guideSteps, readActual, recordSet, recoverLegacyDraft, startGuidedWorkout, type ResultCorrection, type WorkoutDraft } from './guided-workout'
import { GuidedWorkout } from './GuidedWorkout'
import { DayWorkoutEditor, WorkoutPlanEditor } from './DayWorkoutEditor'
import { ExerciseInstructions } from './ExerciseInstructions'
import { DailyJournal, JournalEditor, type JournalContext } from './DailyJournal'
import { localPersonId } from './journal'
import { JournalStore } from './journal-store'
import { useQuickNoteDrafts } from './quick-note-drafts'
import { ExerciseProgression } from './ExerciseProgression'
import { earlierWorkouts } from './exercise-progression'
import { GoogleSheetsImport } from './GoogleSheetsImport'
import { CopySessionForSheets } from './GoogleSheetsExport'
import { recognizePlanTargets, type SheetsExercise } from './sheets-import'
import { importedPlan, type SheetsOccurrence } from './sheets-week-import'
import { RecordedResultsEditor } from './RecordedResultsEditor'
import { PwaStatus } from './PwaStatus'
import { SyncPanel } from './SyncPanel'
import { AppearanceSetting } from './AppearanceSetting'
import { ConfirmationDialog, type RequestConfirmation } from './ConfirmationDialog'
import { exceedsSyncRecordByteLimit, syncRecordBytes, syncRecordByteLimit, SyncStore } from './sync-store'
import { same } from './sync'
import { WeeklyPlanner } from './WeeklyPlanner'
import { WeekReusePreview } from './WeekReusePreview'
import { PlanMovePreview } from './PlanMovePreview'
import { canMovePlan, type PlanMoveReview } from './plan-move'
import { MuscleHeatmap } from './MuscleHeatmap'
import { buildWeek, calendarWeekday, dayFor, formatDay, formatWeekRange, hasTargets, matchesWorkout, moveDate, recurringOn, selectDayPlan, weekdays, workoutStatus, type WeekReuseReview } from './weekly-planning'
import { Rowing } from './rowing/Rowing'
import './App.css'

const defaultStore = new SessionStore()
const journalPersonKey = 'workout-journal-person'
const weekOrder = [1, 2, 3, 4, 5, 6, 0] as const

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
type ImportDestination = { date: string; weekday: Plan['weekday']; previous?: Plan; source?: Plan }
type PlanEditor = { kind: 'plan'; plan: Plan; converted?: Plan }
type Editor = PlanEditor | { kind: 'schedule'; plan: Plan; template?: Plan } | { kind: 'results'; session: Session }
  | ({ kind: 'journal' } & JournalContext)
  | { kind: 'move'; source: Plan; sourceDate: string }
  | ({ kind: 'sheets' } & ImportDestination) | { kind: 'import'; plan: Plan; previous?: Plan }
  | { kind: 'import-week'; workouts: { plan: Plan; destination: SheetsOccurrence }[] } | { kind: 'reuse'; initialDate: string }
type Selection = { date: string; planId?: string; weekday?: Plan['weekday'] }

function readRecovery(): { draft?: WorkoutDraft; error: string } {
  try {
    const raw = localStorage.getItem(draftKey)
    if (!raw) return { error: '' }
    const data = JSON.parse(raw)
    const legacy = !('session' in data)
    const draft: WorkoutDraft = legacy ? { session: data } : data
    validateSession(draft.session)
    if (legacy) draft.session = recoverLegacyDraft(draft.session)
    const guide = getGuide(draft.session)
    const count = guideSteps(guide).length
    const validFields = (fields: unknown) => fields && typeof fields === 'object' && !Array.isArray(fields)
      && Object.values(fields).every(value => typeof value === 'string')
    if (draft.suggestDatedActuals !== undefined && draft.suggestDatedActuals !== true) throw new Error('Invalid entry defaults.')
    if (draft.fields !== undefined && (!validFields(draft.fields) || guide.cursor >= count)) throw new Error('Invalid set editor.')
    const parked = draft.parkedFields
    if (parked !== undefined && (!parked || typeof parked !== 'object' || Array.isArray(parked)
      || Object.entries(parked).some(([cursor, fields]) => !/^[1-9]\d*$/.test(cursor)
        || Number(cursor) <= guide.cursor || Number(cursor) >= count || !validFields(fields)))) throw new Error('Invalid set editor.')
    return { draft, error: '' }
  } catch {
    return { error: 'Draft recovery unavailable. Existing draft data was retained.' }
  }
}

function committedDraft(draft: WorkoutDraft, rows: Session[]) {
  // A save may commit immediately before a reload or a failed draft cleanup.
  return rows.find(saved => saved.id === draft.session.id && !draft.fields
    && saved.revision === draft.session.revision + 1
    && same(saved, { ...draft.session, status: saved.status, revision: saved.revision }))
}

function App({ store = defaultStore }: { store?: SessionStore }) {
  const syncStore = useMemo(() => new SyncStore(store.open), [store])
  const journalStore = useMemo(() => new JournalStore(store.open), [store])
  const quickNotes = useQuickNoteDrafts()
  const [journalPerson, setJournalPerson] = useState(() => {
    try { return sessionStorage.getItem(journalPersonKey) || localPersonId } catch { return localPersonId }
  })
  const [initialRecovery] = useState(readRecovery)
  const [recoveryError, setRecoveryError] = useState(initialRecovery.error)
  const [selection, setSelection] = useState<Selection>(() => ({
    date: initialRecovery.draft?.session.date ?? today(), planId: initialRecovery.draft?.session.planId,
  }))
  const [previewWeekday, setPreviewWeekday] = useState<Plan['weekday']>()
  const [records, setRecords] = useState<Session[]>([])
  const [plans, setPlans] = useState<Plan[]>([demoPlan])
  const [draft, setDraft] = useState<WorkoutDraft | undefined>(initialRecovery.draft)
  const [message, setMessage] = useState(initialRecovery.draft ? 'Recovered draft on this device.' : '')
  const [error, setError] = useState(initialRecovery.error)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [dirty, setDirty] = useState(Boolean(initialRecovery.draft))
  const [activeEditor, setEditor] = useState<Editor>()
  // The journal can open over a set with partially entered performance or skip fields.
  const journalEditor = activeEditor?.kind === 'journal' ? activeEditor : undefined
  const editor = activeEditor?.kind === 'journal' ? undefined : activeEditor
  const [journalError, setJournalError] = useState('')
  const [editorDirty, setEditorDirty] = useState(false)
  const [confirmation, setConfirmation] = useState<{ message: string; onConfirm: () => void }>()
  const [rowingOpen, setRowingOpen] = useState(false)
  const rowingButton = useRef<HTMLButtonElement>(null)
  const restoreRowingFocus = useRef(false)
  const saving = useRef(false)
  const historyId = useId()
  const session = draft?.session
  const { date } = selection
  const rowingBlocked = Boolean(loading || busy || draft || dirty || recoveryError || activeEditor || editorDirty || confirmation)

  useEffect(() => {
    if (!rowingOpen && restoreRowingFocus.current) {
      restoreRowingFocus.current = false
      rowingButton.current?.focus()
    }
  }, [rowingOpen])

  const requestConfirmation: RequestConfirmation = (message, onConfirm) => setConfirmation({ message, onConfirm })

  function restore(draft: WorkoutDraft, saved: Session | undefined, saveMessage?: string) {
    const next = saved ? { ...draft, session: saved } : draft
    const hasEdits = Boolean(next.fields || next.parkedFields)
    setDraft(next)
    setDirty(!saved || hasEdits)
    if (!saveMessage) {
      setSelection({ date: next.session.date, planId: next.session.planId })
      setPreviewWeekday(undefined)
    }
    setMessage(saveMessage ?? (saved ? 'Reopened saved workout.' : 'Recovered draft on this device.'))
    if (!saved) return
    // Only the session was saved. Edits parked on other sets still need local recovery.
    try {
      if (hasEdits) localStorage.setItem(draftKey, JSON.stringify(next))
      else localStorage.removeItem(draftKey)
    } catch {
      setError(hasEdits ? 'History saved. Keep this page open to retain your remaining edits.'
        : 'History saved. The recovery draft could not be cleared.')
    }
  }

  const refreshOpenSession = useEffectEvent((rows: Session[]) => {
    if (!dirty && !busy) setDraft(current => {
      if (!current) return
      const saved = rows.find(row => row.id === current.session.id)
      if (!saved) return
      // A storage notification updates the open workout. Only an explicit reopen
      // should reset its local entry defaults while the session is still active.
      return saved.status === 'active' && current.session.status === 'active'
        ? { ...current, session: saved } : { session: saved }
    })
  })

  useEffect(() => {
    let active = true
    const refreshSaved = () => { void Promise.all([store.list(), store.plans()]).then(([rows, savedPlans]) => {
      if (!active) return
      setRecords(rows)
      setPlans(savedPlans)
      refreshOpenSession(rows)
    }).catch(() => {}) }
    window.addEventListener('workout-storage', refreshSaved)
    const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('workout-storage')
    if (channel) channel.onmessage = refreshSaved
    return () => { active = false; channel?.close(); window.removeEventListener('workout-storage', refreshSaved) }
  }, [store])

  useEffect(() => {
    if (!dirty && !editorDirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, editorDirty])

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        await store.ensurePlan(demoPlan)
        const [rows, savedPlans] = await Promise.all([store.list(), store.plans()])
        if (active) {
          setRecords(rows)
          setPlans(savedPlans)
          const recovered = initialRecovery.draft
          if (recovered) restore(recovered, committedDraft(recovered, rows))
        }
      } catch (error) {
        if (active) setError(`Storage unavailable: ${(error as Error).message} Retry when ready.`)
      } finally { if (active) setLoading(false) }
    })()
    return () => { active = false }
  }, [store, initialRecovery])

  function keepDraft(next: WorkoutDraft) {
    setDraft(next)
    setDirty(true)
    setError('')
    try {
      localStorage.setItem(draftKey, JSON.stringify(next))
      setMessage('Progress kept on this device as a draft.')
    } catch {
      setMessage('Unsaved changes')
      setError('Draft storage failed. Keep this page open and save before leaving.')
    }
  }

  async function refresh() {
    setBusy(true)
    try {
      await store.ensurePlan(demoPlan)
      const [rows, savedPlans] = await Promise.all([store.list(), store.plans()])
      setRecords(rows)
      setPlans(savedPlans)
      const next = readRecovery()
      setRecoveryError(next.error)
      setError(next.error)
      if (next.draft && !session) restore(next.draft, committedDraft(next.draft, rows))
    } catch (error) {
      setError(`Storage unavailable: ${(error as Error).message} Your current edits remain on screen.`)
    } finally { setBusy(false) }
  }

  function persist(complete: boolean) {
    if (!draft || saving.current) return
    let prepared = draft
    let saveQuestion = 'Save this session on this device?'
    try {
      if (draft.fields) {
        const guide = getGuide(draft.session)
        const current = guideSteps(guide)[guide.cursor]
        if (current.outcome?.status !== 'skipped') {
          const { performance, initiallyEmpty, suggested } = guidedActualEntry(draft, current)
          const actual = readActual(performance, draft.fields, initiallyEmpty)
          // Saving an edited set already confirms it. Make that explicit when
          // the user may have left part of a new dated suggestion unchanged.
          if (suggested && draft.suggestDatedActuals) saveQuestion = `Record ${formatSet(actual)} for this set and save this session on this device?`
          prepared = { ...draft, fields: undefined, session: recordSet(draft.session, actual, false) }
        }
      }
    } catch (error) { setError((error as Error).message); return }
    const bytes = syncRecordBytes({ ...prepared.session, status: complete ? 'completed' : 'active', revision: prepared.session.revision + 1 })
    const question = bytes > syncRecordByteLimit
      ? `This workout is ${bytes - syncRecordByteLimit} bytes over the 65,536-byte sync limit. Cancel to keep the draft and shorten notes, or confirm to ${complete ? 'finish and ' : ''}save everything on this device only. It cannot sync until corrected.`
      : complete ? 'Finish and save this workout?' : saveQuestion
    requestConfirmation(question, () => {
      if (saving.current) return
      if (prepared !== draft) keepDraft(prepared)
      void saveSession(prepared, complete, bytes > syncRecordByteLimit)
    })
  }

  async function saveSession(prepared: WorkoutDraft, complete: boolean, allowOversizedLocalSave: boolean) {
    saving.current = true
    setBusy(true)
    setError('')
    setMessage('Saving…')
    try {
      const saved = await (complete ? store.complete(prepared.session, allowOversizedLocalSave) : store.save(prepared.session, allowOversizedLocalSave))
      restore(prepared, saved, complete ? 'Saved and completed on this device.' : 'Saved on this device.')
      setRecords(rows => [saved, ...rows.filter(row => row.id !== saved.id)].sort((a, b) => b.date.localeCompare(a.date)))
    } catch (error) {
      setMessage('Save failed. Your progress is still open.')
      setError(`Save failed: ${(error as Error).message}`)
    } finally { saving.current = false; setBusy(false) }
  }

  function reopen(saved: Session) {
    setDraft({ session: saved })
    setSelection({
      date: saved.date, planId: saved.planId,
      weekday: saved.date === date && saved.planId === plan?.id ? selection.weekday : undefined,
    })
    setPreviewWeekday(undefined)
    setMessage('Reopened saved session.')
    setError('')
  }

  function discard() {
    try {
      localStorage.removeItem(draftKey)
      setDraft(undefined)
      setDirty(false)
      setMessage('Unsaved changes discarded.')
      setError('')
    } catch { setError('Could not clear the recovery draft. Your edits remain here.') }
  }

  function openEditor(next: Editor) {
    // Keep the saved plan as the comparison baseline while the user reviews the preview.
    if (next.kind === 'plan' && !draft && !recoveryError && !records.some(row => row.planId === next.plan.id)) {
      setEditor({ ...next, converted: recognizePlanTargets(next.plan) })
    } else setEditor(next)
    setError('')
    setMessage('')
  }

  function closeEditor() {
    setEditor(undefined)
    setEditorDirty(false)
    if (journalEditor) setJournalError('')
    else setError('')
  }

  async function withSave<T>(write: () => Promise<T>) {
    if (saving.current) throw new Error('A save is in progress.')
    saving.current = true
    setBusy(true)
    try { return await write() }
    finally { saving.current = false; setBusy(false) }
  }

  async function saveEditor(write: () => Promise<void>) {
    if (saving.current) return
    const reportError = journalEditor ? setJournalError : setError
    reportError('')
    try {
      await withSave(write)
      closeEditor()
    } catch (error) { reportError((error as Error).message) }
  }

  function savePlan({ plan, converted }: PlanEditor, exercises: PlanExercise[]) {
    void saveEditor(async () => {
      const saved = await store.savePlan(plan, exercises, { requireUnstarted: Boolean(converted) })
      setPlans(plans => plans.map(plan => plan.id === saved.id ? saved : plan))
      setMessage('Workout plan saved.')
    })
  }

  function scheduleWorkout(template?: Plan) {
    try {
      assertDate(date)
      const plan = createPlan({
        name: template?.name ?? 'Workout',
        weekday, workoutDate: date, demo: template?.demo ?? false, exercises: template?.exercises ?? [],
      })
      openEditor({ kind: 'schedule', plan, template })
    } catch (error) { setError((error as Error).message) }
  }

  function saveScheduledWorkout(plan: Plan, exercises: PlanExercise[], template?: Plan) {
    void saveEditor(async () => {
      const recovery = readRecovery()
      if (recovery.error) throw new Error(recovery.error)
      if (recovery.draft) throw new Error('A workout draft is open. Save or discard it before scheduling.')
      const saved = await store.schedulePlan({ ...plan, exercises }, template)
      setPlans(plans => [...plans.filter(plan => plan.id !== saved.id), saved])
      setSelection({ date: saved.workoutDate!, planId: saved.id })
      setMessage(`Workout plan saved for ${saved.workoutDate}.`)
    })
  }

  function confirmWeekReuse(review: WeekReuseReview) {
    void saveEditor(async () => {
      const recovery = readRecovery()
      if (recovery.error) throw new Error(recovery.error)
      if (recovery.draft) throw new Error('A workout draft is open. Save or discard it before copying plans.')
      const copies = await store.reuseWeek(review)
      setPlans(plans => [...plans.filter(plan => !copies.some(copy => copy.id === plan.id)), ...copies])
      const first = copies.find(hasTargets) ?? copies[0]
      setSelection({ date: first.workoutDate!, planId: first.id })
      setMessage(`Copied ${copies.length} ${copies.length === 1 ? 'plan' : 'plans'} to ${formatWeekRange(review.destinationStart, review.destinationEnd)}.`)
    })
  }

  function confirmPlanMove(review: PlanMoveReview) {
    void saveEditor(async () => {
      const result = await store.movePlan(review)
      setPlans(plans => [...plans.filter(plan => !result.plans.some(change => change.id === plan.id)), ...result.plans])
      setSelection({ date: review.destination, planId: result.moved.id })
      setMessage(review.swap ? 'Workout plans swapped on this device.' : 'Workout plan moved on this device.')
    })
  }

  function reviewImport(destination: ImportDestination, exercises: SheetsExercise[]) {
    setEditor({ kind: 'import', plan: importedPlan(destination, exercises), previous: destination.previous })
  }

  function reviewWeekImport(workouts: { destination: SheetsOccurrence; exercises: SheetsExercise[] }[]) {
    setEditor({ kind: 'import-week', workouts: workouts.map(({ destination, exercises }) => ({
      destination, plan: importedPlan({ ...destination, previous: destination.dated[0] }, exercises),
    })) })
  }

  function confirmWeekImport(workouts: { plan: Plan; destination: SheetsOccurrence }[], edits: PlanExercise[][]) {
    void saveEditor(async () => {
      const saved = await store.saveImportedWeek(workouts.map(({ plan, destination }, index) => ({
        plan: { ...plan, exercises: edits[index] }, destination,
      })))
      setPlans(plans => [...plans.filter(plan => !saved.some(row => row.id === plan.id)), ...saved])
      setSelection({ date: saved[0].workoutDate!, planId: saved[0].id })
      setMessage(`Imported ${saved.length} workout plans.`)
    })
  }

  function confirmImport(plan: Plan, exercises: PlanExercise[], previous?: Plan) {
    void saveEditor(async () => {
      const recovery = readRecovery()
      if (recovery.error) throw new Error(recovery.error)
      if (recovery.draft) throw new Error('A workout draft is open. Save or discard it before importing.')
      const saved = await store.saveImportedPlan({ ...plan, exercises }, previous)
      setPlans(plans => [...plans.filter(plan => plan.id !== saved.id), saved])
      setSelection({ date: saved.workoutDate!, planId: saved.id })
      setMessage(`Workout plan imported for ${dayFor(saved.weekday)} · ${saved.workoutDate}.`)
    })
  }

  function saveCorrections(original: Session, corrections: ResultCorrection[]) {
    if (!corrections.length) { closeEditor(); return }
    requestConfirmation('Save corrections to this completed workout?', () => {
      void saveEditor(async () => {
        const saved = await store.correctResults(original, corrections)
        setDraft({ session: saved })
        setRecords(rows => rows.map(row => row.id === saved.id ? saved : row))
        setMessage(exceedsSyncRecordByteLimit(original)
          ? 'Original preserved. Choose Sync, then Review conflicts and Keep local version for the corrected workout.'
          : 'Recorded results corrected.')
      })
    })
  }

  const editorActions = {
    busy, error, onError: setError,
    onChange: () => { setEditorDirty(true); setError('') },
    onCancel: () => { if (editorDirty) requestConfirmation('Discard unsaved editor changes?', closeEditor); else closeEditor() },
  }

  const currentDate = today()
  const weekAnchor = moveDate(date, 0) ? date : currentDate
  const selectedWeek = useMemo(() => buildWeek(weekAnchor, plans, records), [weekAnchor, plans, records])
  const selectedDay = selectedWeek.find(day => day.date === date)
  const dayPlan = selectedDay && selectDayPlan(selectedDay, selection.planId)
  const sessionPlan = session && plans.find(plan => plan.id === session.planId)
  const sessionDay = session && sessionWeekday(session, sessionPlan)
  const weekday = (draft && previewWeekday) ?? selection.weekday ?? dayPlan?.weekday
    ?? selectedDay?.weekday ?? calendarWeekday(currentDate)
  const planId = selection.weekday === undefined ? dayPlan?.id : selection.planId
  const weeklyPlans = plans.filter(plan => !plan.workoutDate)
  const weeklyForDay = weeklyPlans.filter(plan => recurringOn(plan, weekday, date))
  const weeklyPlan = weeklyForDay.find(plan => plan.id === planId) ?? weeklyForDay[0]
  const datePlans = plans.filter(plan => plan.workoutDate === date)
  const datedForDay = datePlans.filter(plan => plan.weekday === weekday)
  const datePlan = datedForDay.find(plan => plan.id === planId) ?? datedForDay[0]
  const plan = datePlan ?? weeklyPlan
  const showSession = Boolean(!editor && draft && (!loading || dirty) && (previewWeekday === undefined || previewWeekday === sessionDay))
  const hasSets = plan && hasTargets(plan)
  const planStatus = plan ? workoutStatus(plan, date, records) : 'Rest day'
  const canMove = !draft && plan && canMovePlan(plan, date, plans, records)
  const planContext = [
    selectedDay && (planStatus === 'Rest day' ? planStatus : `Training day · ${planStatus}`),
    plan && (datePlan ? 'One-time plan' : 'Recurring plan'),
    selectedDay && weekday !== selectedDay.weekday && `Workout weekday — ${weekdays[weekday]}`,
  ].filter(Boolean).join(' · ')
  const activeForDay = records.find(row => row.date === date && row.status === 'active'
    && sessionWeekday(row, plans.find(plan => plan.id === row.planId)) === weekday)
  const active = plan && (records.find(row => row.status === 'active' && matchesWorkout(row, plan, date)) ?? (datePlan && activeForDay))
  const importBlocked = activeForDay ? 'Resume and finish the active workout for this date and day before importing.'
    : draft ? 'Return to the open workout before importing.' : ''
  const importing = editor?.kind === 'sheets' || editor?.kind === 'import' || editor?.kind === 'import-week'
  const historyPlan = editor && 'plan' in editor ? editor.plan : plan
  const historyDate = showSession ? session?.date : historyPlan?.workoutDate ?? date
  const historyDemo = showSession ? session?.demo : historyPlan?.demo
  const history = earlierWorkouts(records, historyDate, historyDemo)
  const savedSessions = records.filter(row => row.date === date)
  const sessionDays = <nav className="week" aria-label="Weekly day selector">{weekOrder.map(value => <button key={value} disabled={busy}
    aria-pressed={(previewWeekday ?? sessionDay) === value} onClick={() => setPreviewWeekday(value)}>{dayFor(value)}<small>{
    datePlans.some(plan => plan.weekday === value) ? 'Dated' : value === sessionDay ? 'Strength' : 'No plan'
  }</small></button>)}</nav>

  function selectWorkout(next: Selection) {
    setSelection(next)
    setDraft(undefined)
    setPreviewWeekday(undefined)
    setMessage('')
    setError('')
  }

  const status = <p role="status" aria-live="polite">{message || 'Confirm a save to add your workout to local history.'}</p>
  const journalDate = showSession && session ? session.date : date
  const note = quickNotes.get(journalPerson, journalDate)
  const journal = selectedDay && <DailyJournal store={journalStore} date={journalDate} personId={journalPerson}
    compact={showSession} disabled={busy || loading} note={note} requestConfirmation={requestConfirmation}
    week={draft ? undefined : { first: selectedWeek[0].date, last: selectedWeek[selectedWeek.length - 1].date,
      onSelect: date => selectWorkout({ date }) }}
    onNote={(text, scope) => quickNotes.update(journalPerson, journalDate, text, scope)}
    onSaveNote={scope => withSave(async () => {
      await journalStore.addNote(journalPerson, journalDate, note?.text ?? '', scope)
      quickNotes.update(journalPerson, journalDate, '')
    })}
    onOpen={context => { setJournalError(''); setEditor({ kind: 'journal', ...context }) }}
    onPerson={id => {
      setJournalPerson(id)
      try { sessionStorage.setItem(journalPersonKey, id) } catch { /* Selection still applies in this tab. */ }
    }} />

  return <><main className={showSession ? 'runner runner-active' : 'runner'} hidden={rowingOpen}>
    <header className="app-header">
      <div><p className="eyebrow">WORKOUT COMPANION / LOCAL TRAINING LOG</p><h1>One set at a time.</h1>{!showSession && <p>Your plan, your last lift, your next set.</p>}</div>
      <AppearanceSetting />
      <SyncPanel store={syncStore} requestConfirmation={requestConfirmation} />
    </header>
    {confirmation && <ConfirmationDialog {...confirmation} onDismiss={() => setConfirmation(undefined)} />}
    {journalEditor && <JournalEditor context={journalEditor} busy={busy} error={journalError}
      onChange={() => { setEditorDirty(true); setJournalError('') }} onCancel={editorActions.onCancel}
      onSave={fields => void saveEditor(async () => {
        await journalStore.save(journalEditor.personId, journalEditor.date, fields, journalEditor.entry, journalEditor.scope)
        if (journalEditor.quickNote) quickNotes.update(journalEditor.personId, journalEditor.date, '')
        setMessage('Journal entry saved on this device.')
      })}
      onDelete={() => {
        const entry = journalEditor.entry
        if (entry) requestConfirmation(`Delete the journal entry for ${journalEditor.personName} on ${formatDay(journalEditor.date)}?`, () => {
          void saveEditor(async () => { await journalStore.remove(entry, journalEditor.scope); setMessage('Journal entry deleted.') })
        })
      }} />}
    <PwaStatus canReload={!rowingOpen && !dirty && !editorDirty && !busy && !loading && !recoveryError} />
    {!showSession && !importing && editor?.kind !== 'reuse' && editor?.kind !== 'move' && (session?.demo ?? plan?.demo) && <aside className="demo"><strong>DEMO workspace</strong><span>Practice sessions use sample data. To practice on another date, set Workout weekday to Monday.</span></aside>}
    {!editor && !draft && <WeeklyPlanner week={selectedWeek} selectedDate={date} today={currentDate}
      selectedWorkout={plan && { plan, status: planStatus }}
      journalPerson={journalPerson} openDatabase={store.open}
      disabled={busy || loading} onSelect={date => selectWorkout({ date })}
      onReuse={() => openEditor({ kind: 'reuse', initialDate: weekAnchor })} />}
    {!showSession && !editor && draft && sessionDays}
    <div className="workspace">
      <section className={!editor && !showSession && datePlan ? 'dated-plan' : undefined}
        aria-label={editor?.kind === 'sheets' ? 'Google Sheets import' : editor ? 'Workout editor' : showSession ? 'Current session' : 'Workout plan'}>
        {editor?.kind === 'sheets' ? <GoogleSheetsImport date={editor.date} weekday={weekdays[editor.weekday]} replacing={Boolean(editor.previous)}
          existingExercises={editor.source?.exercises ?? []} plans={plans} sessions={records}
          onChange={editorActions.onChange} onCancel={editorActions.onCancel} onReview={workout => reviewImport(editor, workout)} onReviewWeek={reviewWeekImport} />
          : editor?.kind === 'reuse' ? <WeekReusePreview initialDate={editor.initialDate} plans={plans} sessions={records}
            busy={busy} error={error} onCancel={closeEditor} onChange={() => setError('')} onConfirm={confirmWeekReuse} />
          : editor?.kind === 'move' ? <PlanMovePreview source={editor.source} sourceDate={editor.sourceDate} plans={plans} sessions={records}
            busy={busy} error={error} onCancel={closeEditor} onChange={() => setError('')} onConfirm={confirmPlanMove} />
          : editor?.kind === 'import' ? <DayWorkoutEditor {...editorActions} plan={editor.plan} weekday={dayFor(editor.plan.weekday)} history={history}
            importing replacing={Boolean(editor.previous)} onSave={exercises => confirmImport(editor.plan, exercises, editor.previous)} />
          : editor?.kind === 'import-week' ? <WorkoutPlanEditor {...editorActions} plans={editor.workouts.map(({ plan }) => plan)} history={history}
            heading="Review imported week" confirm="Confirm week import" context="Confirm to save all the reviewed workouts together."
            onSave={exercises => confirmWeekImport(editor.workouts, exercises)} />
          : editor?.kind === 'plan' ? <DayWorkoutEditor {...editorActions} plan={editor.converted ?? editor.plan}
            converted={Boolean(editor.converted)} weekday={dayFor(editor.plan.weekday)} history={history}
            onSave={exercises => savePlan(editor, exercises)} />
          : editor?.kind === 'schedule' ? <DayWorkoutEditor {...editorActions} plan={editor.plan} weekday={dayFor(editor.plan.weekday)} history={history}
            scheduling={editor.template ? 'override' : 'new'} onSave={exercises => saveScheduledWorkout(editor.plan, exercises, editor.template)} />
          : editor?.kind === 'results' ? <RecordedResultsEditor {...editorActions} session={editor.session}
            onSave={corrections => saveCorrections(editor.session, corrections)} />
          : showSession && draft && sessionDay !== undefined ? <>
          {exceedsSyncRecordByteLimit(draft.session) && <p className="import-notice" role="alert">
            This workout exceeds the 65,536-byte sync limit and stays on this device. Download a local backup in Advanced sync settings.
            {draft.session.status === 'active' ? ' Shorten long feedback or finish locally and correct the workout.'
              : ' Use Correct recorded results to shorten instructions or notes. Then choose Sync, Review conflicts and Keep local version.'}
          </p>}
          <GuidedWorkout key={draft.session.id} draft={draft} day={dayFor(sessionDay)} history={history} busy={busy || loading} error={error}
            journal={journal} onChange={keepDraft} onError={setError} onFinish={() => persist(true)} />
          <div className="actions session-actions">
            {draft.session.status === 'active' && <button disabled={busy || loading} onClick={() => persist(false)}>Save session</button>}
            {draft.session.status === 'completed' && <button disabled={busy || dirty || loading} onClick={() => openEditor({ kind: 'results', session: draft.session })}>Correct recorded results</button>}
            {dirty ? <button disabled={busy || loading} onClick={() => requestConfirmation('Discard unsaved changes? Saved history will be retained.', discard)}>Discard unsaved changes</button>
              : <button disabled={busy} onClick={() => { setDraft(undefined); setMessage(''); setError('') }}>Back to plan</button>}
          </div>
          <div className="session-status">{status}</div>
        </> : <>
          <div className="plan-heading">
            <div className="plan-selection" aria-live="polite" aria-atomic="true">
              <p className="plan-selected-date">{selectedDay
                ? <>Selected date <time dateTime={date}>{formatDay(date)}</time></>
                : 'Choose a workout date'}</p>
              <h2>{plan?.name ?? 'No workout planned'}</h2>
              {planContext && <p className="plan-progress">{planContext}</p>}
            </div>
            <div className="plan-date-controls">
              <label>Workout date<input type="date" value={date} disabled={dirty || busy} onChange={e => {
                selectWorkout({ date: e.target.value })
              }} /></label>
              {!draft && <label>Workout weekday<select value={weekday} disabled={busy} onChange={e => {
                selectWorkout({ date, weekday: Number(e.target.value) as Plan['weekday'] })
              }}>{weekOrder.map(value => <option key={value} value={value}>{weekdays[value]}</option>)}</select></label>}
            </div>
          </div>
          {datedForDay.length > 1 && <label className="plan-picker">Dated workout<select value={datePlan?.id} disabled={dirty || busy} onChange={e => {
            selectWorkout({ date, planId: e.target.value })
          }}>{datedForDay.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
          {!datePlan && weeklyPlans.length > 1 && <label className="plan-picker">Saved plan<select value={weeklyPlan?.id ?? ''} disabled={dirty || busy} onChange={e => {
            const selected = weeklyPlans.find(p => p.id === e.target.value)
            const occurrence = selectedWeek.find(day => day.weekday === selected?.weekday)
            if (selected && occurrence) {
              const override = occurrence.workouts.find(({ plan }) => plan.workoutDate && plan.weekday === selected.weekday)
              selectWorkout({ date: occurrence.date, planId: override?.plan.id ?? selected.id })
            }
          }}>{!weeklyPlan && <option value="" disabled>Choose a recurring workout</option>}
            {weeklyPlans.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
          <div className="actions plan-actions">
            {!draft && plan && (active || hasSets) && <button className="primary" disabled={!date || busy || loading || Boolean(recoveryError)} onClick={() => {
              if (active) reopen(active)
              else {
                try {
                  const next = startGuidedWorkout(plan, date)
                  validateSession(next)
                  setSelection({ ...selection, planId: plan.id })
                  setPreviewWeekday(undefined)
                  keepDraft({ session: next, ...(next.actualsStartEmpty && { suggestDatedActuals: true }) })
                } catch (error) { setError((error as Error).message) }
              }
            }}>{active ? 'Resume Workout' : 'Start Workout'}</button>}
            {!draft && <button ref={rowingButton} type="button" disabled={rowingBlocked} onClick={() => {
              if (!rowingBlocked && !saving.current) setRowingOpen(true)
            }}>Rowing</button>}
            {!draft && <button className={!hasSets && !active ? 'primary' : undefined}
              disabled={!date || busy || loading || (!datePlan && Boolean(activeForDay || recoveryError))}
              onClick={() => datePlan ? openEditor({ kind: 'plan', plan: datePlan }) : scheduleWorkout(weeklyPlan)}>
              {plan && (datePlan || hasSets) ? 'Edit this date' : 'Schedule workout'}
            </button>}
            {!draft && weeklyPlan && !datePlan && <button disabled={busy || loading} onClick={() => openEditor({ kind: 'plan', plan: weeklyPlan })}>Edit recurring workout</button>}
            {canMove && <button disabled={busy || loading || Boolean(recoveryError)}
              onClick={() => openEditor({ kind: 'move', source: plan, sourceDate: date })}>Move or swap workout</button>}
            <button disabled={!date || busy || loading || Boolean(importBlocked || recoveryError)}
              aria-describedby={importBlocked ? 'import-blocked' : undefined} onClick={() => {
                try {
                  assertDate(date)
                  openEditor({ kind: 'sheets', date, weekday, previous: datePlan, source: plan })
                } catch (error) { setError((error as Error).message) }
              }}>Import from Google Sheets</button>
          </div>
          {importBlocked && <p className="editor-context" id="import-blocked">{importBlocked}</p>}
          {selectedDay && !draft && !hasSets && <p className="editor-context">
            {plan && (datePlan ? 'This plan has no sets. Use Edit this date to add training targets.'
              : 'This recurring plan has no sets. Use Schedule workout to add training for this date.')}
            {!plan && 'Use Schedule workout or Import from Google Sheets to add training for this date.'}
          </p>}
          {journal}
          {plan && plan.exercises.length > 0 && (datePlan || hasSets) && <ul className="plan-preview">{plan.exercises.map((exercise, index) => {
            const targets = plannedSets(exercise)
            if (!datePlan && !targets.length) return null
            return <li key={exercise.id}>
              <strong>{exercise.name}</strong>
              {targets.length > 0 && <small className="progression-caption">Planned targets</small>}
              <span>{targets.map(formatSet).join(' · ') || 'No targets'}</span>
              <ExerciseInstructions instructions={exercise.instructions} name={exercise.name} />
              {!loading && <ExerciseProgression history={history} exercises={plan.exercises} exerciseIndex={index} />}
            </li>
          })}</ul>}
        </>}
      </section>
      {editor?.kind !== 'reuse' && <div className="day-sidebar">
        <aside className="history" aria-label="Saved sessions">
          <h2>On this device</h2><p>Saved workouts · {date}</p>
          {savedSessions.length === 0 && <p>No saved sessions for this date.</p>}
          {savedSessions.map((row, index) => {
            const openId = `${historyId}-${index}`
            const showCopy = !editor && row.status === 'completed' && !(showSession && session?.id === row.id)
            return <div key={row.id} className="history-session" role="group" aria-labelledby={openId}>
              <button type="button" id={openId} disabled={busy || dirty || loading || Boolean(editor) || (row.status === 'active' && Boolean(recoveryError))} onClick={() => reopen(row)}>
                {row.demo ? 'DEMO ' : ''}{row.date} · {row.status}<small>Open saved workout · {row.id.slice(0, 8)}</small>
                {exceedsSyncRecordByteLimit(row) && <small>Too large to sync · Open to correct</small>}
              </button>
              {showCopy && <CopySessionForSheets session={row} describedBy={openId}
                day={dayFor(sessionWeekday(row, plans.find(plan => plan.id === row.planId)))} />}
            </div>
          })}
          {dirty && <p>Save your draft before opening another workout.</p>}
          <button disabled={busy || loading || Boolean(editor)} onClick={() => void refresh()}>Retry storage / refresh history</button>
        </aside>
      </div>}
    </div>
    {showSession && sessionDays}
    {!showSession && !editor && <footer className="save-status">{status}{error && <p role="alert">{error}</p>}</footer>}
    {!showSession && !editor && <MuscleHeatmap key={plan?.id} exercises={plan?.exercises} />}
  </main>{rowingOpen && <Rowing onBack={() => { restoreRowingFocus.current = true; setRowingOpen(false) }} />}</>
}
export default App
