import { expect, test, vi } from 'vitest'
import { createSimulator } from './simulator'

test('publishes timestamped strokes and only estimates cadence from a positive interval', () => {
  let now = 5200
  const simulator = createSimulator(() => now)
  const listener = vi.fn()
  const unsubscribe = simulator.subscribe(listener)
  expect(simulator.getSnapshot()).toMatchObject({
    source: { id: 'local-stroke-simulator', origin: 'simulator' }, connection: 'connected',
    phase: 'ready', activeMs: 0, cadence: { status: 'missing' },
  })
  expect(simulator.getSnapshot().latestStroke).toBeUndefined()

  now += 1000
  simulator.stroke()
  expect(simulator.getSnapshot()).toMatchObject({
    phase: 'rowing', activeMs: 0, latestStroke: { sequence: 1, timestampMs: 1000 }, cadence: { status: 'missing' },
  })
  simulator.stroke()
  expect(simulator.getSnapshot().latestStroke?.sequence).toBe(2)
  expect(simulator.getSnapshot().cadence).toEqual({ status: 'missing' })

  now += 2000
  simulator.stroke()
  expect(simulator.getSnapshot()).toMatchObject({
    activeMs: 2000, latestStroke: { sequence: 3, timestampMs: 3000 },
    cadence: { status: 'available', timestampMs: 3000, value: 30, unit: 'strokes/min', provenance: 'estimated' },
  })
  unsubscribe()
  now += 9999
  simulator.tick()
  expect(simulator.getSnapshot().cadence.status).toBe('available')
  now += 1
  simulator.tick()
  expect(simulator.getSnapshot().cadence).toEqual({ status: 'stale' })
  expect(listener).toHaveBeenCalledTimes(3)
})

test('pause excludes paused time and scripted strokes, resume needs a fresh interval, and reset clears the row', () => {
  let now = 0
  const simulator = createSimulator(() => now)
  simulator.stroke()
  now = 2000
  simulator.stroke()
  now = 3000
  simulator.pause()
  const paused = simulator.getSnapshot()
  expect(paused).toMatchObject({ phase: 'paused', activeMs: 3000, cadence: { status: 'stale' } })

  now = 30_000
  simulator.stroke()
  simulator.tick()
  expect(simulator.getSnapshot()).toBe(paused)
  simulator.resume()
  simulator.stroke()
  expect(simulator.getSnapshot()).toMatchObject({
    phase: 'rowing', activeMs: 3000, latestStroke: { sequence: 3, timestampMs: 30_000 }, cadence: { status: 'missing' },
  })
  now = 33_000
  simulator.stroke()
  expect(simulator.getSnapshot()).toMatchObject({ activeMs: 6000, cadence: { status: 'available', value: 20 } })

  simulator.pause()
  simulator.reset()
  now = 60_000
  simulator.tick()
  expect(simulator.getSnapshot()).toMatchObject({ phase: 'ready', activeMs: 0, cadence: { status: 'missing' } })
  expect(simulator.getSnapshot().latestStroke).toBeUndefined()
  simulator.stroke()
  expect(simulator.getSnapshot()).toMatchObject({
    phase: 'rowing', activeMs: 0, latestStroke: { sequence: 1, timestampMs: 60_000 }, cadence: { status: 'missing' },
  })
})
