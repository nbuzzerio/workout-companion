import type { RowingSource } from './rowing-source'

export const defaultMotionSettings = { cadenceAtOne: 20, coastSeconds: 3 }
export const motionLimits = { cadenceAtOne: [16, 32], coastSeconds: [1.5, 6] } as const

export interface MotionSettings {
  cadenceAtOne: number
  coastSeconds: number
}

export interface RowingMotionSnapshot {
  phase: 'stopped' | 'moving' | 'coasting'
  speed: number
  positionSeconds: number
  cadenceSpm: number | null
}

const minMovingSpeed = 0.25
const maxMovingSpeed = 1.85
const firstTarget = 0.67
const firstStrokeHold = 4.8
const shortestInterval = 0.9
const longestInterval = 6

const clamp = (value: number, bounds: readonly [number, number]) => Math.min(bounds[1], Math.max(bounds[0], value))

// All motion is evaluated from the latest change in target, independent of frame size.
// Source timestamps and the injected clock share the same monotonic milliseconds.
export function createRowingMotion(source: RowingSource, nowMs: () => number) {
  let settings = { ...defaultMotionSettings }
  let phase: RowingMotionSnapshot['phase'] = 'stopped'
  let segment = { at: nowMs() / 1000, speed: 0, position: 0 }
  let target = 0
  let coastDuration = 0
  let holdUntil = 0
  let lastStrokeAt: number | undefined
  let interval: number | undefined
  let seenStroke = source.getSnapshot().latestStroke

  function atTime(at: number) {
    const dt = Math.max(0, at - segment.at)
    if (phase === 'moving') {
      const tau = target >= segment.speed ? 0.7 : 1.1
      const difference = segment.speed - target
      const decay = Math.exp(-dt / tau)
      return {
        at, speed: target + difference * decay,
        position: segment.position + target * dt + difference * tau * (1 - decay),
      }
    }
    if (phase === 'coasting') {
      const t = Math.min(1, dt / coastDuration)
      // Smoothstep and its integral reach zero speed at the configured deadline.
      return {
        at, speed: segment.speed * (1 - t * t * (3 - 2 * t)),
        position: segment.position + segment.speed * coastDuration * (t - t ** 3 + t ** 4 / 2),
      }
    }
    return { ...segment, at }
  }

  function stop(at: number) {
    segment = { ...atTime(at), speed: 0 }
    phase = 'stopped'
    lastStrokeAt = undefined
    interval = undefined
  }

  function advance(at: number) {
    if (phase === 'moving' && at > holdUntil) {
      segment = atTime(holdUntil)
      coastDuration = settings.coastSeconds
      phase = 'coasting'
    }
    if (phase === 'coasting' && at >= segment.at + coastDuration) stop(at)
  }

  function cadenceTarget() {
    return interval === undefined ? firstTarget : clamp(60 / interval / settings.cadenceAtOne, [minMovingSpeed, maxMovingSpeed])
  }

  function stroke(at: number, reportedSpm?: number) {
    advance(at)
    const gap = lastStrokeAt === undefined ? undefined : at - lastStrokeAt
    // An FTMS update can cover several strokes or arrive in a burst. Prefer
    // the reported rate over timing the notifications. Smooth the *target*
    // only, so this estimate never changes the displayed machine reading.
    if (reportedSpm && reportedSpm > 0) {
      const period = clamp(60 / reportedSpm, [shortestInterval, longestInterval])
      interval = interval === undefined || phase === 'coasting' ? period : 0.62 * period + 0.38 * interval
    } else if (gap !== undefined && gap < shortestInterval) return
    else if (gap === undefined || gap > longestInterval || (interval !== undefined && phase === 'coasting')) {
      interval = undefined
    } else {
      interval = interval === undefined ? gap : 0.62 * gap + 0.38 * interval
    }
    lastStrokeAt = at
    const hold = interval === undefined ? firstStrokeHold : Math.max(interval, gap ?? 0) * 1.35 + 0.25
    holdUntil = at + (reportedSpm !== undefined ? Math.min(hold, longestInterval) : hold)
    segment = atTime(at)
    if (phase === 'stopped') segment.speed = minMovingSpeed
    phase = 'moving'
    target = cadenceTarget()
  }

  function update(reportedSpm?: number): RowingMotionSnapshot {
    const at = nowMs() / 1000
    const latest = source.getSnapshot().latestStroke
    if (latest && (latest.sequence !== seenStroke?.sequence || latest.timestampMs !== seenStroke.timestampMs)) {
      seenStroke = latest
      stroke(Math.max(segment.at, Math.min(at, latest.timestampMs / 1000)), reportedSpm)
    }
    advance(at)
    const { speed, position } = atTime(at)
    return { phase, speed, positionSeconds: position, cadenceSpm: interval === undefined ? null : 60 / interval }
  }

  return {
    update,
    settings: () => ({ ...settings }),
    configure(next: MotionSettings) {
      update()
      const at = nowMs() / 1000
      const current = atTime(at)
      const coastSeconds = clamp(next.coastSeconds, motionLimits.coastSeconds)
      if (phase === 'coasting' && coastSeconds !== settings.coastSeconds) {
        coastDuration = coastSeconds * (1 - (at - segment.at) / coastDuration)
        segment = current
      }
      settings = { cadenceAtOne: clamp(next.cadenceAtOne, motionLimits.cadenceAtOne), coastSeconds }
      if (phase === 'moving') {
        segment = current
        target = cadenceTarget()
      }
    },
    pause() {
      update()
      stop(nowMs() / 1000)
    },
    reset() {
      seenStroke = source.getSnapshot().latestStroke
      segment = { at: nowMs() / 1000, speed: 0, position: 0 }
      phase = 'stopped'
      lastStrokeAt = undefined
      interval = undefined
    },
  }
}
