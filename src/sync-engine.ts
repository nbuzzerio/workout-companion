import { SyncApi, ApiError, syncProblem } from './sync-api'
import { SyncStore } from './sync-store'
import type { StorageNotice } from './database'
import { boundSpace, discoverSpace } from './sync-space'
import { draftKey } from './guided-workout'
import { compatibilityError, syncMode, v2Mutation } from './sync-g1'

const pollInterval = 60_000
export type Coordinator = <T>(work: () => Promise<T>, wait?: boolean) => Promise<T | undefined>
export const browserCoordinator: Coordinator = async (work, wait = false) => {
  if (!navigator.locks) throw new Error('This browser needs Web Locks for safe synchronization. Local workouts still work; use a current browser.')
  const name = 'workout-sync-v1'
  if (!wait) return navigator.locks.request(name, { ifAvailable: true }, lock => lock ? work() : undefined)
  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(new Error('Another tab is still syncing. Your saved changes will retry automatically.')), 20_000)
  try {
    return await navigator.locks.request(name, { signal: controller.signal }, () => {
      clearTimeout(deadline)
      return work()
    })
  } finally { clearTimeout(deadline) }
}
export class SyncEngine {
  private running?: Promise<void>
  private stopped = false
  private timer?: ReturnType<typeof setTimeout>
  private retryAt = 0
  private wakeRequested = false
  private schedule?: (poll?: boolean) => void
  private activity?: (active: boolean) => void
  private onError?: (error: Error) => void
  readonly store: SyncStore; readonly api: SyncApi; private coordinate: Coordinator
  private checkRelease: () => Promise<boolean>
  constructor(store: SyncStore, api = new SyncApi(), coordinate: Coordinator = browserCoordinator, checkRelease = async () => true) {
    this.store = store; this.api = api; this.coordinate = coordinate; this.checkRelease = checkRelease
  }
  async run(force = false, poll = false, selectedSpace?: string): Promise<void> {
    if (this.stopped) return
    if (this.running) {
      await this.running.catch(() => {})
      if (force && !this.stopped) await this.run(true, false, selectedSpace)
      return
    }
    clearTimeout(this.timer)
    this.running = this.exchange(force, poll, selectedSpace)
    try {
      await this.running
    } catch (error) {
      this.onError?.(error instanceof Error ? error : new Error(syncProblem(error), { cause: error }))
      throw error
    } finally {
      this.running = undefined
      this.activity?.(false)
      this.schedule?.(!this.wakeRequested)
      this.wakeRequested = false
    }
  }
  private async exchange(force: boolean, poll: boolean, selectedSpace?: string) {
    if (poll && typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    if (navigator.onLine === false) return
    if (force) this.activity?.(true)
    await this.coordinate(async () => {
      let s = await this.store.settings()
      if (this.stopped || s.signedOut || navigator.onLine === false || !await this.checkRelease()) return
      if (!force && s.nextRetry > Date.now()) {
        this.retryAt = s.nextRetry
        return
      }
      this.retryAt = 0
      // Staggered tab timers share the persisted confirmation time under the lock.
      if (poll && !s.error && s.catchUpPending === false && s.lastSuccess && Date.now() - Date.parse(s.lastSuccess) < pollInterval) return
      if (!force) this.activity?.(true)
      let controlVersion = s.controlVersion ?? 0
      const active = async () => { s = await this.store.settings(); return s.enabled && !this.stopped && (s.controlVersion ?? 0) === controlVersion }
      try {
        const session = await this.api.restore()
        if (this.stopped) return
        if (s.principalId) {
          const authenticated = await this.store.observeSession(session.principalId, controlVersion)
          if (authenticated === undefined) return
          if (!authenticated) {
            this.api.cancel()
            throw new Error('Sign in with the household that owns this device’s connected space. Your changes are saved here.')
          }
        }
        if (s.paused && !selectedSpace) return
        let capabilities = await this.api.syncCapabilities()
        if (!s.enabled) {
          syncMode(capabilities)
          const space = await discoverSpace(this.api, s, session.principalId, selectedSpace)
          if (this.stopped) return
          await this.store.begin(space, session.principalId, controlVersion)
          s = await this.store.settings()
          if (!s.enabled || s.spaceId !== space.id || s.principalId !== session.principalId) return
          controlVersion = s.controlVersion ?? 0
        } else if (s.spaceId) await boundSpace(this.api, s.spaceId)
        const refreshPolicy = async () => {
          if (!await active() || !s.spaceId || this.api.session?.principalId !== session.principalId) return
          await this.store.observePolicy({ ...capabilities.policy, principalId: session.principalId, spaceId: s.spaceId }, controlVersion)
          const mode = syncMode(capabilities)
          await this.store.patch({ compatibilityNotice: 'notice' in mode ? mode.notice : undefined }, controlVersion)
          return mode
        }
        let mode = await refreshPolicy()
        if (!mode) return
        await this.store.prepareV2Stage(controlVersion)
        // Both streams are bounded per pass; continuation is durable across exits.
        let commonPending = true
        for (let i = 0; i < 8; i++) {
          if (!await active()) return
          try { const common = await this.api.common(s.commonCursor); await this.store.common(common, controlVersion); commonPending = common.hasMore; if (!commonPending) break }
          catch (e) { if (!await active()) return; if (e instanceof ApiError && e.code === 'CURSOR_RESET_REQUIRED') { await this.store.patch({ commonCursor: null }, controlVersion); continue } throw e }
        }
        let compatibilityRetried = false
        let caughtUp = false
        for (let i = 0; i < 12; i++) {
          if (!await active() || !s.spaceId) return
          if (s.phase === 'initial' && s.stageComplete) {
            await this.store.reconcile(controlVersion, globalThis.localStorage?.getItem(draftKey))
            continue
          }
          if (s.phase === 'recovery' && s.stageComplete) return
          const staging = s.phase === 'initial' || s.phase === 'recovery'
          let writingV1 = false
          try {
            const v1 = !staging && caughtUp && mode.writer === 1 ? await this.store.batch(1) : []
            if (!await active() || !s.spaceId) return
            if (v1.length) {
              writingV1 = true
              if (!await this.store.markDispatched(v1, 1, controlVersion) || !await active() || !s.spaceId) return
              const response = await this.api.exchange({ protocolVersion: 1, appId: 'workout', deviceId: s.deviceId, spaceId: s.spaceId, cursor: s.cursor, limit: 1, changes: v1 })
              await this.store.apply(response, v1, s.spaceId, controlVersion, commonPending, 1, true)
              const rejected = response.results.find(r => r.status === 'rejected' && compatibilityError(r.code))
              if (rejected?.status === 'rejected') throw new ApiError(409, rejected.code)
              writingV1 = false
            }
            const changes = !staging && caughtUp && mode.writer === 2 ? await this.store.batch(2) : []
            if (!await active() || !s.spaceId) return
            if (changes.length && (!await this.store.markDispatched(changes, 2, controlVersion) || !await active() || !s.spaceId)) return
            const response = await this.api.exchangeV2({ protocolVersion: 2, reader: 2, writer: 2, appId: 'workout', deviceId: s.deviceId, spaceId: s.spaceId,
              cursor: staging ? s.stageCursor ?? null : s.v2Cursor ?? null, limit: 25, changes: changes.map(v2Mutation) })
            if (staging) await this.store.stage(response, controlVersion)
            else await this.store.apply(response, changes, s.spaceId, controlVersion, commonPending, 2)
            const rejected = response.results.find(r => r.status === 'rejected' && compatibilityError(r.code))
            if (rejected?.status === 'rejected') throw new ApiError(409, rejected.code)
            const wasCaughtUp = caughtUp
            caughtUp = !staging && !response.hasMore
            if (caughtUp && mode.writer === 2) await this.store.recoverLegacyAttempts(controlVersion)
            // A second catch-up with no writes closes a page ceiling that may
            // predate acknowledged writes. Never infer download progress from ACKs.
            if (!response.hasMore && (s.phase === 'recovery' || (!staging && (wasCaughtUp || mode.writer === null) && changes.length === 0 && v1.length === 0))) {
              if (commonPending) this.wakeRequested = true
              return
            }
          } catch (e) {
            if (!await active()) return
            if (e instanceof ApiError && e.code === 'CURSOR_RESET_REQUIRED') {
              // A reset on either stream can mean the service was restored.
              if (writingV1) await this.store.patch({ cursor: null }, controlVersion)
              await this.store.startRecovery(controlVersion, 2)
              caughtUp = false
              continue
            }
            if (e instanceof ApiError && !compatibilityRetried && (compatibilityError(e.code) || [409, 412, 426].includes(e.status))) {
              compatibilityRetried = true
              if (writingV1) await this.store.observeLegacyRejection(e.code, controlVersion)
              capabilities = await this.api.syncCapabilities()
              mode = await refreshPolicy()
              if (!mode) return
              caughtUp = false
              continue
            }
            throw e
          }
        }
        this.wakeRequested = true
      } catch (error) {
        // Only an authoritative authentication failure changes the persisted
        // requirement here. An unreachable service can't confirm a sign-in.
        const unauthenticated = error instanceof ApiError && error.status === 401
        if (unauthenticated && !this.stopped && s.principalId) await this.store.observeSession(null, controlVersion)
        if (!s.enabled) {
          if (unauthenticated) return
          throw error
        }
        if (!await active()) return
        const failures = Math.min(s.failures + 1, 10)
        const delay = Math.max(Math.min(300_000, 2000 * 2 ** failures), error instanceof ApiError ? error.retryAfter : 0)
        // A different tab can rotate the cookie. A CSRF rejection clears the
        // in-memory token in SyncApi so the next pass can restore that session.
        const nextRetry = Date.now() + delay
        await this.store.patch({ failures, nextRetry, error: syncProblem(error) }, controlVersion)
        this.retryAt = nextRetry
      }
    }, force)
  }
  start(activity?: (active: boolean) => void, onError?: (error: Error) => void) {
    this.stopped = false
    this.activity = activity
    this.onError = onError
    const schedule = (poll = false) => {
      if (this.stopped) return
      if (this.running) { this.wakeRequested = true; return }
      clearTimeout(this.timer)
      const backoff = this.retryAt - Date.now()
      // Wake when backoff expires, even if the normal poll is farther away.
      const delay = backoff > 0 ? Math.min(backoff, 2_147_483_647) : poll ? pollInterval : 250
      this.timer = setTimeout(() => { void this.run(false, poll).catch(() => { /* reported by run */ }) }, delay)
    }
    this.schedule = schedule
    const notice = (value: StorageNotice | undefined) => {
      if (value?.type === 'local' || (value?.type === 'control' && value.enabled)) schedule()
      else if (value?.type === 'control') { clearTimeout(this.timer); this.timer = undefined; this.wakeRequested = false; this.api.abortSync() }
      // Cursor/ACK/directory/retry writes refresh views only, never wake sync.
    }
    const changed = (event: Event) => notice((event as CustomEvent<StorageNotice>).detail)
    // Opening the phone can race an upload that the PC has just queued. Take
    // one more look after the first foreground pass, then return to idle polling.
    let followUp: ReturnType<typeof setTimeout>
    const onReturn = () => {
      clearTimeout(followUp)
      followUp = setTimeout(() => {
        if (this.api.session && document.visibilityState === 'visible') void this.run().catch(() => {})
      }, 2500)
    }
    const foreground = () => { if (document.visibilityState === 'visible') { schedule(); onReturn() } }
    const wake = () => { void this.run(true).catch(() => {}); onReturn() }
    window.addEventListener('online', wake); window.addEventListener('focus', foreground)
    window.addEventListener('workout-storage', changed); document.addEventListener('visibilitychange', foreground)
    const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('workout-storage'); if (channel) channel.onmessage = event => notice(event.data)
    wake()
    return () => {
      this.stopped = true; this.schedule = undefined; this.activity = undefined; this.onError = undefined; this.wakeRequested = false
      clearTimeout(followUp); clearTimeout(this.timer); this.api.cancel(); channel?.close()
      window.removeEventListener('online', wake); window.removeEventListener('focus', foreground)
      window.removeEventListener('workout-storage', changed); document.removeEventListener('visibilitychange', foreground)
    }
  }
  async signIn(password: string) {
    const { controlVersion = 0 } = await this.store.settings()
    const session = await this.api.login(password)
    try {
      await this.store.setSessionState({ principalId: session.principalId, controlVersion })
    } catch (error) {
      this.api.cancel()
      throw error
    }
  }
  async signOut() {
    await this.store.setSessionState()
    this.api.abortSync()
    try { await this.api.logout() }
    finally { this.api.cancel() }
  }
  refreshDirectory() { return this.directoryAction(() => this.cacheDirectory()) }

  createPerson(name: string) {
    return this.directoryAction(async () => {
      const intent = await this.store.creation('personCreation', name)
      const people = await this.api.directory('people')
      if (!people.some(person => person.id === intent.id)) await this.api.createPerson(intent.id, intent.name)
      await this.cacheDirectory()
      await this.store.finishPersonCreation(intent.id)
    })
  }

  private async cacheDirectory() {
    const people = await this.api.directory('people')
    const spaces = await this.api.directory('spaces')
    await this.store.cacheDirectory(people, spaces)
  }

  private async directoryAction(work: () => Promise<void>) {
    // Keep a concurrent sync pass from restoring over a directory 401.
    await this.coordinate(async () => {
      if (this.stopped) return
      const { principalId, controlVersion = 0, signedOut, signInRequired } = await this.store.settings()
      const session = this.api.session
      if (!session || signedOut || signInRequired) throw new ApiError(401, 'UNAUTHENTICATED')
      if (principalId && principalId !== session.principalId) throw new Error('Sign in as the owner already connected to this browser. Local records and pending edits are retained.')
      try {
        await work()
      } catch (error) {
        if (error instanceof ApiError && error.status === 401 && this.api.authState === 'signed-out' && principalId && !this.stopped) {
          await this.store.observeSession(null, controlVersion)
        }
        throw error
      }
    }, true)
  }

  async pause() { await this.store.patch({ enabled: false, paused: true }); this.api.abortSync() }
}
