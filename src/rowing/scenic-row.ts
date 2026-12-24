import { createRowingMotion, type MotionSettings } from './motion'
import { createSimulator } from './simulator'
import type { RowingSourceSnapshot } from './rowing-source'

const sampleStrokeSeconds = [0, 3, 6, 9, 11, 13, 15, 17, 19]
const suspensionGapMs = 1000

export function createScenicRow(nowMs: () => number = () => performance.now()) {
  let timeMs = 0
  let lastFrameMs = nowMs()
  let sampleIndex: number | undefined
  let resumeAfterPreview = false
  let initialStrokes = 1
  let machine: RowingSourceSnapshot | undefined
  let sessionSource: string | undefined
  const simulator = createSimulator(() => timeMs)
  const motion = createRowingMotion(simulator, () => timeMs)

  function read() {
    const snapshot = simulator.getSnapshot()
    const scenery = motion.update()
    return {
      ...snapshot,
      initialStrokes,
      ...(machine && { source: machine.source, connection: machine.connection, cadence: machine.cadence }),
      machineInput: !!machine,
      motion: snapshot.phase === 'paused' ? { ...scenery, speed: 0, cadenceSpm: null } : scenery,
      settings: motion.settings(),
      sampleActive: sampleIndex !== undefined,
    }
  }

  function suspend() {
    resumeAfterPreview = false
    sampleIndex = undefined
    simulator.pause()
    motion.pause()
  }

  function resume() {
    lastFrameMs = nowMs()
    simulator.resume()
  }

  function tick() {
    const now = nowMs()
    const elapsed = now - lastFrameMs
    lastFrameMs = now
    if (simulator.getSnapshot().phase !== 'rowing') return
    // A suspended page can skip visibility events. Discard its gap before scheduling strokes.
    if (elapsed > suspensionGapMs) {
      suspend()
      return
    }

    const endMs = timeMs + elapsed
    if (sampleIndex !== undefined && sampleIndex < sampleStrokeSeconds.length) {
      const strokeMs = sampleStrokeSeconds[sampleIndex] * 1000
      if (strokeMs <= endMs) {
        timeMs = strokeMs
        simulator.stroke()
        motion.update()
        sampleIndex++
      }
    }
    timeMs = endMs
    simulator.tick()
    if (motion.update().phase === 'stopped' && sampleIndex === sampleStrokeSeconds.length) sampleIndex = undefined
  }

  function reset() {
    resumeAfterPreview = false
    sampleIndex = undefined
    initialStrokes = 1
    timeMs = 0
    lastFrameMs = nowMs()
    simulator.reset()
    motion.reset()
  }

  return {
    read, tick, suspend, reset, resume,
    beginPreview() {
      tick()
      // Only a pause introduced here may be undone on exit. Suspension
      // (including a lost machine link) revokes that permission even if
      // the machine reconnects before preview ends.
      if (simulator.getSnapshot().phase !== 'rowing') return
      suspend()
      resumeAfterPreview = true
    },
    endPreview() {
      if (resumeAfterPreview) resume()
      resumeAfterPreview = false
    },
    // Translate cumulative source deltas to the active session clock. The
    // simulator supplies the same local clock and stroke accumulator for both
    // inputs. Never replay paused, preview or disconnected time.
    receive(next: RowingSourceSnapshot, ignore = false) {
      if (!machine && next.connection !== 'connected') return
      const prior = machine
      machine = next
      if (next.connection !== 'connected') {
        if (prior?.connection === 'connected') suspend()
        return
      }
      if (sessionSource !== next.source.id) {
        sessionSource = next.source.id
        reset()
      }
      if (prior?.connection !== 'connected' || ignore || !next.latestStroke) return
      const delta = next.latestStroke.sequence - (prior.latestStroke?.sequence ?? 0)
      if (delta <= 0 || simulator.getSnapshot().phase === 'paused') return
      if (simulator.getSnapshot().phase === 'ready') initialStrokes = delta
      tick()
      simulator.stroke(delta)
      motion.update(next.cadence.status === 'available' ? next.cadence.value : 0)
    },
    simulate() {
      if (machine) reset()
      machine = undefined
      sessionSource = undefined
    },
    stroke() {
      if (machine) return
      sampleIndex = undefined
      tick()
      simulator.stroke()
      motion.update()
    },
    pause(keepMotion = false) {
      sampleIndex = undefined
      tick()
      if (keepMotion) simulator.pause()
      else suspend()
    },
    playSample() {
      if (machine) return
      reset()
      simulator.stroke()
      motion.update()
      sampleIndex = 1
    },
    configure(settings: MotionSettings) {
      tick()
      motion.configure(settings)
    },
  }
}
