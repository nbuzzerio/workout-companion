import { expect, test } from 'vitest'
import { createScenicRow } from './scenic-row'

function runSample(frameMs: number) {
  let now = 0
  const row = createScenicRow(() => now)
  row.playSample()
  let sequence = 0
  const timestamps: number[] = []
  const speeds = new Map<number, number>()
  function record() {
    const state = row.read()
    if (state.latestStroke && state.latestStroke.sequence !== sequence) {
      sequence = state.latestStroke.sequence
      timestamps.push(state.latestStroke.timestampMs)
    }
    if (now % 1000 === 0) speeds.set(now, state.motion.speed)
  }
  record()
  for (now = frameMs; now <= 28_000; now += frameMs) {
    row.tick()
    record()
  }
  return { timestamps, speeds, end: row.read() }
}

test('the same nine sample strokes accelerate and coast to zero at different frame rates', () => {
  const fast = runSample(10)
  const slow = runSample(125)
  const uneven = runSample(17)
  expect(fast.timestamps).toEqual([0, 3000, 6000, 9000, 11_000, 13_000, 15_000, 17_000, 19_000])
  expect(slow.timestamps).toEqual(fast.timestamps)
  expect(uneven.timestamps).toEqual(fast.timestamps)
  expect(fast.speeds.get(9000)).toBeCloseTo(1, 2)
  expect(fast.speeds.get(19_000)).toBeCloseTo(1.5, 1)
  expect(fast.speeds.get(24_000)).toBeGreaterThan(0)
  expect(fast.speeds.get(26_000)).toBe(0)
  expect(fast.end).toMatchObject({ sampleActive: false, activeMs: 28_000, motion: { phase: 'stopped', speed: 0, cadenceSpm: null } })
  expect(slow.speeds).toEqual(fast.speeds)
  expect(slow.end.motion).toEqual(fast.end.motion)
  expect(uneven.end.motion).toEqual(fast.end.motion)
})

test('reset and manual takeover cancel future strokes and play sample always starts fresh', () => {
  let now = 500
  const row = createScenicRow(() => now)
  row.stroke()
  now += 100
  row.tick()
  row.playSample()
  expect(row.read()).toMatchObject({ sampleActive: true, activeMs: 0, latestStroke: { sequence: 1, timestampMs: 0 }, motion: { positionSeconds: 0 } })
  // Take over at the same instant as the next scheduled sample stroke.
  now += 1000
  row.tick()
  now += 1000
  row.tick()
  now += 1000
  row.stroke()
  expect(row.read()).toMatchObject({ sampleActive: false, latestStroke: { sequence: 2, timestampMs: 3000 } })
  for (let frame = 1; frame <= 100; frame++) { now += 100; row.tick() }
  expect(row.read().latestStroke?.sequence).toBe(2)

  row.playSample()
  row.reset()
  for (let frame = 1; frame <= 100; frame++) { now += 100; row.tick() }
  expect(row.read()).toMatchObject({ sampleActive: false, phase: 'ready', activeMs: 0, motion: { speed: 0, positionSeconds: 0 } })
  expect(row.read().latestStroke).toBeUndefined()
})

test.each(['pause', 'suspend', 'frame gap'] as const)('%s cancels the sample and freezes both clocks until resume', (mode) => {
  let now = 0
  const row = createScenicRow(() => now)
  row.playSample()
  now = 500
  row.tick()
  const position = row.read().motion.positionSeconds
  if (mode === 'frame gap') {
    now = 10_000
    row.tick()
  } else {
    row[mode]()
  }
  now = 20_000
  row.tick()
  row.stroke()
  expect(row.read()).toMatchObject({ phase: 'paused', sampleActive: false, activeMs: 500,
    latestStroke: { sequence: 1 }, motion: { speed: 0, positionSeconds: position } })
  row.resume()
  now += 1000
  row.tick()
  expect(row.read()).toMatchObject({ activeMs: 1500, motion: { speed: 0, positionSeconds: position } })
  row.stroke()
  expect(row.read()).toMatchObject({ latestStroke: { sequence: 2 }, motion: { speed: 0.25, positionSeconds: position, cadenceSpm: null } })
})

test('only preview of an active row can restart the clock and a suspension overrides it', () => {
  let now = 0
  const row = createScenicRow(() => now)
  row.beginPreview()
  row.endPreview()
  expect(row.read().phase).toBe('ready')
  row.stroke()
  now = 700
  row.beginPreview()
  now += 12000
  row.stroke()
  row.endPreview()
  expect(row.read()).toMatchObject({ phase: 'rowing', activeMs: 700, latestStroke: { sequence: 1 } })
  now += 500
  row.beginPreview()
  row.suspend()
  now += 9000
  row.endPreview()
  expect(row.read()).toMatchObject({ phase: 'paused', activeMs: 1200 })
  row.beginPreview()
  row.endPreview()
  expect(row.read().phase).toBe('paused')
  row.resume()
  now += 500
  row.tick()
  expect(row.read().activeMs).toBe(1700)
  row.beginPreview()
  row.reset()
  row.endPreview()
  expect(row.read()).toMatchObject({ phase: 'ready', activeMs: 0 })
})
