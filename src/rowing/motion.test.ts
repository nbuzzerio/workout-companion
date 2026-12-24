import { expect, test } from 'vitest'
import { createRowingMotion } from './motion'
import { createSimulator } from './simulator'

function rig() {
  let ms = 0
  const simulator = createSimulator(() => ms)
  const motion = createRowingMotion(simulator, () => ms)
  return {
    motion,
    at(seconds: number) { ms = seconds * 1000; return motion.update() },
    stroke(seconds: number) { ms = seconds * 1000; simulator.stroke(); return motion.update() },
    reset() { simulator.reset(); motion.reset() },
  }
}

test('the first stroke moves immediately and accelerates smoothly without cadence', () => {
  const row = rig()
  expect(row.at(1)).toEqual({ phase: 'stopped', speed: 0, positionSeconds: 0, cadenceSpm: null })
  const first = row.stroke(2)
  expect(first).toMatchObject({ speed: 0.25, positionSeconds: 0, cadenceSpm: null })
  const early = row.at(2.05)
  expect(early.positionSeconds).toBeGreaterThan(0)
  expect(early.speed - first.speed).toBeLessThan(0.04)
  expect(row.at(2.7).speed).toBeGreaterThan(early.speed)
  expect(row.at(6).speed).toBeCloseTo(0.67, 2)
})

test.each([[15, 0.75], [20, 1], [30, 1.5]])('%i spm settles to %f× without pumping between strokes', (spm, speed) => {
  const row = rig()
  const interval = 60 / spm
  row.stroke(0)
  let previous = 0.25
  for (let frame = 1; frame <= interval * 8 * 20; frame++) {
    const at = frame / 20
    const state = frame % (interval * 20) === 0 ? row.stroke(at) : row.at(at)
    expect(state.phase).toBe('moving')
    expect(state.speed).toBeGreaterThanOrEqual(previous - 1e-10)
    expect(state.speed).toBeLessThanOrEqual(speed + 1e-10)
    if (at >= interval * 4) expect(Math.abs(state.speed - speed)).toBeLessThan(0.05)
    previous = state.speed
  }
})

test('smooths jitter, rejects a rapid outlier and lets slower strokes ease toward their target', () => {
  const row = rig()
  for (const seconds of [0, 3, 6.2, 9, 12, 15]) row.stroke(seconds)
  const before = row.at(15.15)
  expect(before.speed).toBeCloseTo(1, 1)
  expect(row.stroke(15.15)).toEqual(before)
  expect(row.stroke(18).cadenceSpm).toBeCloseTo(20, 0)

  const slower = row.stroke(22)
  expect(slower.speed).toBeCloseTo(1, 1)
  expect(row.at(22.5).speed).toBeLessThan(slower.speed)
  row.stroke(26)
  row.stroke(30)
  expect(row.at(33.9).speed).toBeCloseTo(0.75, 1)
})

test('coasts once after a missed stroke, retains position and clears cadence for restart', () => {
  const row = rig()
  row.stroke(0)
  row.stroke(3)
  const beforeCoast = row.at(7.3)
  expect(beforeCoast.phase).toBe('moving')
  const middle = row.at(8.8)
  expect(middle.phase).toBe('coasting')
  expect(middle.speed).toBeCloseTo(beforeCoast.speed / 2, 3)
  const stop = row.at(10.301)
  expect(stop).toMatchObject({ phase: 'stopped', speed: 0, cadenceSpm: null })
  expect(row.at(40)).toEqual(stop)
  const restart = row.stroke(40)
  expect(restart).toMatchObject({ positionSeconds: stop.positionSeconds, speed: 0.25, cadenceSpm: null })
  expect(row.stroke(42).cadenceSpm).toBe(30)
})

test('session settings bound speed, shorten or extend the coast, and can be restored', () => {
  for (const coastSeconds of [1.5, 6]) {
    const row = rig()
    row.motion.configure({ cadenceAtOne: 16, coastSeconds })
    row.stroke(0)
    for (let stroke = 1; stroke <= 8; stroke++) row.stroke(stroke)
    expect(row.at(9.5).speed).toBeCloseTo(1.85, 3)
    const deadline = 8 + 1.35 + 0.25 + coastSeconds
    expect(row.at(deadline - 0.25).speed).toBeGreaterThan(0)
    expect(row.at(deadline + 0.001).speed).toBe(0)
  }

  const row = rig()
  row.stroke(0)
  row.stroke(3)
  const halfway = row.at(8.8)
  row.motion.configure({ cadenceAtOne: 32, coastSeconds: 6 })
  expect(row.at(8.8)).toEqual(halfway)
  expect(row.at(11.79).phase).toBe('coasting')
  expect(row.at(11.801).phase).toBe('stopped')
  row.motion.configure({ cadenceAtOne: 20, coastSeconds: 3 })
  expect(row.motion.settings()).toEqual({ cadenceAtOne: 20, coastSeconds: 3 })
})

test('pause freezes immediately and reset restores the beginning', () => {
  const row = rig()
  row.stroke(0)
  row.stroke(3)
  const beforePause = row.at(4)
  row.motion.pause()
  expect(row.at(20)).toEqual({ phase: 'stopped', speed: 0, positionSeconds: beforePause.positionSeconds, cadenceSpm: null })
  expect(row.stroke(20)).toMatchObject({ phase: 'moving', speed: 0.25, cadenceSpm: null })
  row.reset()
  expect(row.at(21)).toEqual({ phase: 'stopped', speed: 0, positionSeconds: 0, cadenceSpm: null })
  expect(row.stroke(21)).toMatchObject({ phase: 'moving', speed: 0.25, cadenceSpm: null })
})
