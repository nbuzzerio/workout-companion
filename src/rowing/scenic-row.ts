import { createRowingMotion, type MotionSettings } from './motion'
import { createSimulator } from './simulator'

const sampleStrokeSeconds = [0, 3, 6, 9, 11, 13, 15, 17, 19]
const suspensionGapMs = 1000

export function createScenicRow(nowMs: () => number = () => performance.now()) {
  let timeMs = 0
  let lastFrameMs = nowMs()
  let sampleIndex: number | undefined
  const simulator = createSimulator(() => timeMs)
  const motion = createRowingMotion(simulator, () => timeMs)

  function read() {
    const snapshot = simulator.getSnapshot()
    const scenery = motion.update()
    return {
      ...snapshot,
      motion: snapshot.phase === 'paused' ? { ...scenery, speed: 0, cadenceSpm: null } : scenery,
      settings: motion.settings(),
      sampleActive: sampleIndex !== undefined,
    }
  }

  function suspend() {
    sampleIndex = undefined
    simulator.pause()
    motion.pause()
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
    sampleIndex = undefined
    timeMs = 0
    lastFrameMs = nowMs()
    simulator.reset()
    motion.reset()
  }

  return {
    read, tick, suspend, reset,
    stroke() {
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
    resume() {
      lastFrameMs = nowMs()
      simulator.resume()
    },
    playSample() {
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
