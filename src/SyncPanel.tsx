import { useEffect, useMemo, useRef, useState } from 'react'
import { canonicalWorkoutUrl } from '../config/app'
import { SyncEngine } from './sync-engine'
import { syncProblem } from './sync-api'
import { SpaceChoiceRequired } from './sync-space'
import { checkDeployedRelease, useReleaseStatus } from './release-status'
import { exceedsSyncRecordByteLimit, SyncStore, type Backup, type Conflict } from './sync-store'
import { planSchema, same, sessionSchema, type Association, type Kind, type Person, type Space, type Value } from './sync'
import { formatSet, plannedSets } from './workouts'
import { setActual } from './guided-workout'
import type { RequestConfirmation } from './ConfirmationDialog'
import { journalRatings, journalValueSchema } from './journal'
import { journalEnrolled } from './sync-g1'

function download(value: unknown, name: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function differences(c: Conflict) {
  const a = c.local as unknown as Record<string, unknown> | null; const b = c.current?.value as unknown as Record<string, unknown> | null
  return [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].filter(k => !same(a?.[k], b?.[k])).join(', ') || 'Record presence or People associations'
}
function conflictTitle(c: Conflict) {
  const value = c.local ?? c.current?.value
  if (c.kind === 'journal') return `Journal on ${c.recordId.split(':')[1]}`
  return value && 'date' in value ? `Workout on ${value.date}` : value && 'name' in value ? value.name : `${c.kind} ${c.recordId}`
}
function ConflictCopy({ title, value, kind, labels, people }: { title: string; value: Value | null; kind: Kind; labels: Association[]; people: Person[] }) {
  if (kind === 'journal') {
    const journal = journalValueSchema.safeParse(value)
    return <div><h4>{title}</h4>{journal.success ? <>
      <p>{people.find(person => person.id === journal.data.personId)?.displayName ?? journal.data.personId}</p>
      {journal.data.notes && <p className="journal-notes">{journal.data.notes}</p>}
      {journalRatings.map(({ key, label }) => journal.data[key] && <p key={key}>{label} {journal.data[key]} / 5</p>)}
    </> : <p>No saved entry in this copy.</p>}</div>
  }
  const session = kind === 'session' ? sessionSchema.safeParse(value).data : undefined
  const plan = kind === 'plan' ? planSchema.safeParse(value).data : undefined
  const workout = session ?? plan
  if (value && !workout) {
    return <div><h4>{title}</h4><p>Open the detailed comparison to inspect this record.</p></div>
  }
  return <div><h4>{title}</h4>
    {workout ? <>
      <p>{session ? `${session.date} · ${session.status}` : plan?.name}</p>
      <ul>{workout.exercises.map((exercise, index) => {
        const guided = session?.guidance?.sets[index]
        const sets = guided ? guided.flatMap(step => {
          const actual = setActual(step)
          if (actual) return [formatSet(actual)]
          if (step.outcome?.status === 'skipped') return [step.outcome.reason ? `Skipped (${step.outcome.reason})` : 'Skipped']
          return []
        }) : (kind === 'session' ? exercise.sets : plannedSets(exercise)).map(formatSet)
        return <li key={index}>{exercise.name} · {sets.join(' | ') || 'No sets recorded'}</li>
      })}</ul>
      {labels.map(label => <p key={label.personId + label.role}>{people.find(p => p.id === label.personId)?.displayName ?? 'Unknown person'} · {label.role}</p>)}
    </> : <p>No saved record in this copy.</p>}
  </div>
}
export function SyncPanel({ store, requestConfirmation }: { store: SyncStore; requestConfirmation: RequestConfirmation }) {
  const engine = useMemo(() => new SyncEngine(store, undefined, undefined, checkDeployedRelease), [store])
  const [summary, setSummary] = useState<Awaited<ReturnType<SyncStore['summary']>> & { details?: Awaited<ReturnType<SyncStore['view']>> }>()
  const view = summary?.details
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [auth, setAuth] = useState(engine.api.authState)
  const needsLogin = summary?.settings.signedOut || summary?.settings.signInRequired || auth === 'signed-out'
  const signedIn = auth === 'signed-in' && !needsLogin
  const release = useReleaseStatus()
  const authChannel = useRef<BroadcastChannel | null>(null)
  const [choices, setChoices] = useState<Space[]>([])
  const canonicalUrl = canonicalWorkoutUrl(location.href)
  const alternateHost = Boolean(canonicalUrl)
  const offlineRecovery = Boolean(document.querySelector('meta[name="workout-offline-recovery"]'))
  const [syncing, setSyncing] = useState(false)
  const [online, setOnline] = useState(navigator.onLine)
  const [runnerError, setRunnerError] = useState('')
  const advanced = useRef<HTMLDetailsElement>(null)
  const [spaceId, setSpaceId] = useState('');
  const [selected, setSelected] = useState(''); const [backups, setBackups] = useState<Backup[]>([])
  useEffect(() => {
    let active = true
    let latestRead = 0
    const panel = advanced.current
    const refresh = async () => {
      const read = ++latestRead
      try {
        const state = panel?.open
          ? await store.view().then(details => ({ details, settings: details.settings, pending: details.pending.length, conflicts: details.conflicts.length }))
          : await store.summary()
        if (active && read === latestRead) { setSummary(state); setAuth(engine.api.authState) }
      } catch (e) { if (active && read === latestRead) setRunnerError((e as Error).message) }
    }
    const connectivity = () => setOnline(navigator.onLine)
    void refresh(); const stop = offlineRecovery || alternateHost ? () => {} : engine.start(running => {
      if (running) { setRunnerError(''); setError('') }
      setSyncing(running)
      if (!running) refresh()
    }, e => {
      if (active) { setRunnerError(syncProblem(e)); setChoices(e instanceof SpaceChoiceRequired ? e.spaces : []) }
    })
    window.addEventListener('workout-storage', refresh); window.addEventListener('online', connectivity); window.addEventListener('offline', connectivity)
    panel?.addEventListener('toggle', refresh)
    const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('workout-storage'); if (channel) channel.onmessage = refresh
    return () => { active = false; stop(); panel?.removeEventListener('toggle', refresh); window.removeEventListener('workout-storage', refresh); window.removeEventListener('online', connectivity); window.removeEventListener('offline', connectivity); channel?.close() }
  }, [store, engine, offlineRecovery, alternateHost])
  useEffect(() => {
    if (offlineRecovery || alternateHost || typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel('household-session')
    channel.onmessage = () => { void engine.run(true).catch(() => {}) }
    authChannel.current = channel
    return () => { channel.close(); authChannel.current = null }
  }, [engine, offlineRecovery, alternateHost])
  async function action(work: () => Promise<unknown>) {
    setBusy(true); setError('')
    try { await work() } catch (e) { setError(syncProblem(e)) }
    finally { setBusy(false); setAuth(engine.api.authState) }
  }
  const s = summary?.settings
  const hasConflict = Boolean(summary?.conflicts)
  const needsReview = s?.phase === 'recovery' && s.stageComplete
  const chooseSpace = signedIn && !s?.spaceId && Boolean(choices.length)
  const pending = summary?.pending ?? 0
  const problem = error || runnerError || s?.error
  function headerStatus() {
    if (offlineRecovery) return 'Local recovery copy'
    if (alternateHost) return 'Sync uses www.nickbuzzerio.com'
    if (!online) return 'Offline'
    if (release === 'outdated') return 'Update required to sync'
    if (release === 'unavailable') return 'Release check unavailable. Retry Sync.'
    if (syncing) return 'Syncing'
    if (needsLogin) return 'Sign in required'
    if (chooseSpace) return 'Choose a personal space'
    if (problem) return problem
    if (s?.paused) return 'Sync paused'
    if (hasConflict) return 'Conflicting edits'
    if (needsReview) return 'Review restored server history'
    if (s?.compatibilityNotice) return s.compatibilityNotice
    if (auth === 'unknown') return 'Checking session'
    if (!s?.enabled || s.phase === 'initial') return 'Connecting to your space'
    if (pending || !s.lastConfirmed || s.catchUpPending !== false) return 'Changes pending'
    return 'Synced'
  }
  const status = headerStatus()
  const route = needsReview ? 'Review connection' : hasConflict ? 'Review conflicts' : ''
  const destination = needsReview ? 'sync-review' : 'sync-conflicts'
  const target = view && [...view.plans.map(value => ({ kind: 'plan' as const, value })), ...view.sessions.map(value => ({ kind: 'session' as const, value }))].find(x => `${x.kind}:${x.value.id}` === selected)
  const meta = view?.metadata.find(m => m.id === selected)
  const people = meta?.people ?? []
  function tags(next: Association[]) { if (target) void action(() => store.tag(target.kind, target.value.id, next)) }
  return <><div className="sync-header" aria-label="Synchronization">
    <div className="sync-controls">
      <span className="sync-state" aria-live="polite" data-state={status} data-warning={Boolean(problem || hasConflict || chooseSpace)}>{summary || runnerError ? status : 'Checking sync…'}</span>
      <button type="button" disabled={!online || offlineRecovery || alternateHost || release === 'outdated' || busy || syncing || (release !== 'unavailable' && (needsLogin || s?.paused))}
        onClick={() => void action(() => engine.run(true))}>Sync</button>
    </div>
    {s?.paused && signedIn && <button disabled={!online || busy} onClick={() => void action(() => engine.run(true, false, s.spaceId))}>Resume sync</button>}
    {alternateHost && <span>Workouts saved at this address stay here. Export a local backup in Advanced sync settings. <a href={canonicalUrl}>Open the sync address</a></span>}
    {!online && <span>Edits stay on this device.{pending > 0 && ' Saved changes are waiting.'}</span>}
    {s?.lastConfirmed && <span>Last synced <time dateTime={s.lastConfirmed} title={new Date(s.lastConfirmed).toLocaleString()}>{new Date(s.lastConfirmed).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time></span>}
    {(summary || runnerError) && route && <a href={`#${destination}`} onClick={() => { if (advanced.current) advanced.current.open = true }}>{route}</a>}
    {online && needsLogin && !offlineRecovery && !alternateHost && <form aria-label="Household sign in" onSubmit={event => {
      event.preventDefault()
      const form = event.currentTarget
      const password = String(new FormData(form).get('password'))
      form.reset()
      void action(async () => {
        await engine.signIn(password)
        authChannel.current?.postMessage('changed')
        await engine.run(true)
      })
    }}>
      <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
      <button disabled={busy} type="submit">Sign in</button>
    </form>}
    {chooseSpace && <form onSubmit={event => {
      event.preventDefault()
      void action(() => engine.run(true, false, spaceId))
    }}>
      <label>Personal Space<select aria-label="Personal Space" value={spaceId} onChange={e => setSpaceId(e.target.value)} required>
        <option value="">Choose your workout space</option>{choices.map(space => <option key={space.id} value={space.id}>{space.name}</option>)}
      </select></label>
      <button disabled={busy || !online || !spaceId}>Use this space</button>
    </form>}
    {error && needsLogin && <span className="sync-error" role="alert">{error}</span>}
  </div>
  <details className="sync-panel" ref={advanced}><summary id="sync-settings">Advanced sync settings</summary>
    <div className="sync-content" aria-label="Synchronization settings">
      <p>Confirmed plans and saved workouts sync across devices. Recovery drafts stay on this device. Preserved copies include your local records before reconciliation.</p>
      {s?.observedPolicy && !journalEnrolled(s.observedPolicy) && <p>Journal sync is unavailable for this policy. Unlinked entries stay on this device.</p>}
      <p>{view?.plans.length ?? 0} plans · {view?.sessions.length ?? 0} saved sessions · {view?.conflicts.length ?? 0} conflicts</p>
      <p>Space: {view?.spaces.find(x => x.id === s?.spaceId)?.name ?? s?.spaceId ?? 'Unbound'} · {signedIn ? 'Signed in' : needsLogin ? 'Not signed in' : 'Session unavailable'}</p>
      {!needsLogin && problem && <p className="sync-error" aria-live="polite">{problem}</p>}
      <fieldset disabled={busy || !view}>
        <div className="actions"><button onClick={() => void action(async () => { const b = await store.export(localStorage.getItem('workout-companion-draft-v1')); download(b, `workout-backup-${b.id}.json`) })}>Download local backup</button><button onClick={() => void action(async () => setBackups(await store.backups()))}>Show preserved copies</button></div>
        {backups.map(b => <button key={b.id} onClick={() => download(b, `workout-preserved-${b.id}.json`)}>{b.reason} · {new Date(b.createdAt).toLocaleString()}</button>)}
        {signedIn && <div className="actions">
          <button onClick={() => void action(() => engine.refreshDirectory())}>Refresh People and Spaces</button>
          <button disabled={!online} onClick={() => void action(async () => {
            await engine.signOut()
            authChannel.current?.postMessage('changed')
          })}>Sign out</button>
        </div>}
        {s?.enabled && <div className="actions"><button onClick={() => void action(() => engine.pause())}>Disconnect / pause</button></div>}
        {s?.enabled && s.phase === 'recovery' && <section id="sync-review" tabIndex={-1}><h3>Server restore recovery</h3><p>The server snapshot is downloaded separately. Local history and pending changes remain intact. Reconciliation downloads remote-only records and lists divergent records for individual review. Missing local records are never silently deleted during recovery.</p><p>Downloaded: {view?.staged.filter(x => x.kind === 'plan').length ?? 0} plans, {view?.staged.filter(x => x.kind === 'session').length ?? 0} sessions, including {view?.staged.filter(x => x.deleted).length ?? 0} deletion markers. Compare these with the local counts above before continuing.</p><button disabled={!s.stageComplete} onClick={() => void action(async () => { await store.reconcile(); await engine.run(true) })}>{s.stageComplete ? 'Reconcile downloaded records' : 'Downloading server snapshot…'}</button></section>}
        <div id="sync-conflicts" tabIndex={-1}>{view?.conflicts.map(c => {
          const currentMeta = view.metadata.find(m => m.id === c.id)
          const unsupported = Boolean(currentMeta?.opaque)
          const privateEntry = c.kind === 'journal' && !currentMeta?.journalLinked
          const oversized = Boolean(c.local && exceedsSyncRecordByteLimit(c.local))
          return <section className="sync-conflict" key={c.id}>
          <h3>{conflictTitle(c)}</h3>
          {oversized ? <p className="import-notice">This device’s copy exceeds the 65,536-byte sync limit. Download a local backup.
            {c.kind === 'session' ? ' Open the saved workout. Shorten feedback or use Correct recorded results after completion to shorten instructions.'
              : ' Edit the local record to shorten long text.'} Then return here and choose Keep local version.</p>
            : c.code === 'PAYLOAD_EXCEEDS_SERVER_LIMIT' && <p>An earlier edit was too large to sync. The current local copy fits. Review it before choosing Keep local version.</p>}
          <p>Choose which copy to keep. You can leave this decision for later while other records sync.</p>
          <div className="sync-comparison">
            <ConflictCopy title="This device" kind={c.kind} value={c.local} labels={c.people} people={view.people} />
            <ConflictCopy title="Server" kind={c.kind} value={c.current?.value ?? null} labels={c.current?.people ?? []} people={view.people} />
          </div>
          <details className="sync-comparison-details"><summary>Detailed comparison</summary>
            <p>{c.code} · Changed fields: {differences(c)}</p>
            <pre>{JSON.stringify({ local: { value: c.local, people: c.people }, server: currentMeta?.opaque ?? c.current }, null, 2)}</pre>
          </details>
          <p>The selected copy replaces the other one, including a deletion. Both versions are preserved for download.</p>
          <div className="actions">
            <button disabled={unsupported} onClick={() => requestConfirmation('Replace this local record with the displayed server version? A preserved copy remains exportable.', () => void action(() => store.resolve(c.id, c.generation, 'server')))}>Keep server version</button>
            <button disabled={oversized || unsupported || privateEntry || (c.kind === 'journal' && c.current?.deleted)} onClick={() => requestConfirmation(c.kind === 'journal' ? 'Send this journal copy to the personal Space? A preserved copy remains exportable.' : 'Replace the server record with this local version, including restoring it if deleted? A preserved copy remains exportable.', () => void action(() => store.resolve(c.id, c.generation, 'local')))}>Keep local version</button>
          </div>
          {unsupported && <p>This server record needs a newer app. Its remote data and the local copy are retained.</p>}
          {privateEntry && <p>Adopt the local entry from Daily journal to send it to the personal Space.</p>}
        </section>})}</div>
        <section><h3>People and record labels</h3><p>A Person is a label, not a login. Creating People requires an online signed-in connection. Existing associations, including multiple roles, are retained.</p>
          {signedIn && <form onSubmit={e => {
            e.preventDefault()
            const form = e.currentTarget
            const name = String(new FormData(form).get('person')).trim()
            void action(async () => { await engine.createPerson(name); form.reset() })
          }}><label>Person name<input name="person" required maxLength={100} /></label><button disabled={navigator.onLine === false}>Create Person (online)</button></form>}
          <ul>{view?.people.map(p => <li key={p.id}>{p.displayName}{p.archived ? ' (archived)' : ''}</li>)}</ul>
          <label>Saved record<select aria-label="Saved record" value={selected} onChange={e => setSelected(e.target.value)}><option value="">Choose a plan or saved session</option>{view?.plans.map(p => <option key={`plan:${p.id}`} value={`plan:${p.id}`}>Plan · {'name' in p ? p.name : p.id}</option>)}{view?.sessions.map(p => <option key={`session:${p.id}`} value={`session:${p.id}`}>Session · {'date' in p ? p.date : ''} · {p.id.slice(0, 8)}</option>)}</select></label>
          {target && <><ul>{people.map((p, i) => <li key={`${p.personId}:${p.role}`}>{view?.people.find(x => x.id === p.personId)?.displayName ?? p.personId} · {p.role} <button onClick={() => tags(people.filter((_, index) => index !== i))}>Remove association</button></li>)}</ul><label>Add Person as subject<select aria-label="Add Person as subject" value="" onChange={e => { if (!people.some(p => p.personId === e.target.value && p.role === 'subject')) tags([...people, { personId: e.target.value, role: 'subject' }]) }}><option value="">Choose Person</option>{view?.people.filter(p => !p.archived).map(p => <option value={p.id} key={p.id}>{p.displayName}</option>)}</select></label><button onClick={() => requestConfirmation('Delete this saved record locally and queue its deletion for the connected Space? A preserved copy remains exportable.', () => void action(async () => { await store.delete(target.kind, target.value.id); setSelected('') }))}>Delete selected record…</button></>}
        </section>
        {s && <details className="sync-diagnostics"><summary>Diagnostics</summary>
          <dl><dt>Browser origin</dt><dd>{location.origin}</dd><dt>Device ID</dt><dd>{s.deviceId}</dd><dt>Pending edits</dt><dd>{pending}</dd><dt>Connection phase</dt><dd>{s.phase}</dd>
            {s.observedPolicy && <><dt>Observed sync policy</dt><dd>{s.observedPolicy.revision !== undefined && `Revision ${s.observedPolicy.revision} · `}Reader {s.observedPolicy.minReader} / Writer {s.observedPolicy.minWriter}</dd></>}
            <dt>Last successful exchange</dt><dd>{s.lastSuccess ? new Date(s.lastSuccess).toLocaleString() : 'Never'}</dd>
            <dt>Retry after</dt><dd>{s.nextRetry ? new Date(s.nextRetry).toLocaleString() : 'No delay'}</dd>
          </dl>
        </details>}
      </fieldset>
    </div>
  </details></>
}
