import type { RowingSource, RowingSourceSnapshot } from './rowing-source'

interface SimulationSnapshot extends RowingSourceSnapshot {
  phase: 'ready' | 'rowing' | 'paused'
  activeMs: number
}

interface RowingSimulator extends RowingSource {
  getSnapshot(): SimulationSnapshot
  stroke(count?: number): void
  pause(): void
  resume(): void
  reset(): void
  tick(): void
}

const initialSnapshot: SimulationSnapshot = {
  source: { id: 'local-stroke-simulator', origin: 'simulator' },
  connection: 'connected',
  phase: 'ready',
  activeMs: 0,
  cadence: { status: 'missing' },
}
const cadenceFreshnessMs = 10_000

export function createSimulator(nowMs: () => number = () => performance.now()): RowingSimulator {
  const mountedAtMs = nowMs()
  const timestamp = () => nowMs() - mountedAtMs
  let snapshot = initialSnapshot
  let intervalAnchorMs: number | undefined
  let runningSinceMs = 0
  let priorActiveMs = 0
  const listeners = new Set<() => void>()

  function publish(next: SimulationSnapshot) {
    snapshot = next
    listeners.forEach(listener => listener())
  }

  function sample(atMs: number): SimulationSnapshot {
    const { cadence } = snapshot
    return {
      ...snapshot,
      activeMs: priorActiveMs + (atMs - runningSinceMs),
      cadence: cadence.status === 'available' && atMs - cadence.timestampMs >= cadenceFreshnessMs
        ? { status: 'stale' }
        : cadence,
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(onUpdate) {
      listeners.add(onUpdate)
      return () => { listeners.delete(onUpdate) }
    },
    stroke(count = 1) {
      if (snapshot.phase === 'paused') return
      const atMs = timestamp()
      if (snapshot.phase === 'ready') runningSinceMs = atMs
      const intervalMs = intervalAnchorMs === undefined ? undefined : atMs - intervalAnchorMs
      intervalAnchorMs = atMs
      const current = sample(atMs)
      publish({
        ...current,
        phase: 'rowing',
        latestStroke: { sequence: (snapshot.latestStroke?.sequence ?? 0) + count, timestampMs: atMs },
        cadence: intervalMs === undefined ? { status: 'missing' } : intervalMs > 0
          ? { status: 'available', value: 60_000 / intervalMs, unit: 'strokes/min', provenance: 'estimated', timestampMs: atMs }
          : current.cadence,
      })
    },
    pause() {
      if (snapshot.phase !== 'rowing') return
      const current = sample(timestamp())
      priorActiveMs = current.activeMs
      intervalAnchorMs = undefined
      publish({
        ...current,
        phase: 'paused',
        cadence: current.cadence.status === 'available' ? { status: 'stale' } : current.cadence,
      })
    },
    resume() {
      if (snapshot.phase !== 'paused') return
      runningSinceMs = timestamp()
      publish({ ...snapshot, phase: 'rowing' })
    },
    reset() {
      intervalAnchorMs = undefined
      priorActiveMs = 0
      publish(initialSnapshot)
    },
    tick() {
      if (snapshot.phase === 'rowing') publish(sample(timestamp()))
    },
  }
}
