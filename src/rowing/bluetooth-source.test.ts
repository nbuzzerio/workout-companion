import { afterEach, expect, test, vi } from 'vitest'
import { browserSupport, createBluetoothSource } from './bluetooth-source'
import { createFixture } from './ftms-fixture'
import { createScenicRow } from './scenic-row'
import { summarize } from './session'
import { captureSeconds, packetLimit, staleMs } from './telemetry'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

function rig() {
  let now = 0
  const fixture = createFixture()
  const machine = createBluetoothSource(fixture.port, () => now)
  const row = createScenicRow(() => now)
  machine.subscribe(() => row.receive(machine.getSnapshot()))
  function advance(ms: number) {
    while (ms > 0) {
      const step = Math.min(ms, 100)
      now += step
      ms -= step
      row.tick()
    }
  }
  const report = (count: number, rate = 20) => fixture.send(0, 0, rate * 2, count & 255, count >> 8)
  return { ...fixture, machine, row, report, advance, state: machine.getSnapshot }
}

test('secure context, browser capability and policy checks do not request permission', () => {
  const { port } = createFixture()
  const request = vi.spyOn(port, 'requestDevice')
  vi.stubGlobal('isSecureContext', false)
  vi.stubGlobal('navigator', { bluetooth: port })
  expect(browserSupport().reason).toContain('HTTPS')
  vi.stubGlobal('isSecureContext', true)
  expect(browserSupport().port).toBe(port)
  vi.stubGlobal('document', { featurePolicy: { features: () => ['bluetooth'], allowsFeature: () => false } })
  expect(browserSupport().reason).toContain('Permissions Policy')
  vi.stubGlobal('navigator', {})
  expect(browserSupport().api).toBe(false)
  expect(request).not.toHaveBeenCalled()
})

test('explicit selection, subscription, feature read and disconnect fence late updates', async () => {
  const r = rig()
  const picker = vi.spyOn(r.port, 'requestDevice')
  const start = vi.spyOn(r.data, 'startNotifications')
  const stop = vi.spyOn(r.data, 'stopNotifications')
  const subscribe = vi.spyOn(r.data, 'addEventListener')
  const remove = vi.spyOn(r.data, 'removeEventListener')
  const release = vi.spyOn(r.device, 'removeEventListener')
  const characteristic = vi.spyOn(r.service, 'getCharacteristic')
  const pending = r.machine.connect()
  expect(r.state().connection).toBe('connecting')
  await r.machine.connect()
  expect(picker).toHaveBeenCalledExactlyOnceWith({ filters: [{ services: [0x1826] }] })
  await pending
  expect(characteristic.mock.calls).toEqual([[0x2ad1], [0x2acc]])
  expect(start).toHaveBeenCalledOnce()
  expect(r.state()).toMatchObject({
    simulated: true, source: { origin: 'simulator' }, subscribed: true, service: 'found', rower: 'found',
    metrics: { rateSpm: { status: 'missing' }, powerW: { status: 'unsupported' }, distanceM: { status: 'missing' } },
  })
  r.report(200)
  r.machine.disconnect()
  r.report(201)
  expect(r.state()).toMatchObject({ notifications: 1, subscribed: false, cadence: { status: 'stale' } })
  expect(remove.mock.calls).toEqual(subscribe.mock.calls)
  expect(release).toHaveBeenCalledOnce()
  expect(stop).toHaveBeenCalledOnce()
  expect(r.gatt.connected).toBe(false)
  await r.machine.connect('reconnect')
  expect(start).toHaveBeenCalledTimes(2)
  expect(picker).toHaveBeenCalledOnce()
  r.report(202)
  expect(r.state().notifications).toBe(1)
  r.machine.dispose()
  expect(stop).toHaveBeenCalledTimes(2)
  expect(r.state().canReconnect).toBe(false)
})

test('cancellation and late connect completion cannot resurrect an unmounted source', async () => {
  const r = rig()
  const server = await r.gatt.connect()
  r.gatt.disconnect()
  let resolve!: (value: typeof server) => void
  const delayed = new Promise<typeof server>(done => { resolve = done })
  vi.spyOn(r.gatt, 'connect').mockReturnValueOnce(delayed)
  const selecting = r.machine.connect()
  await Promise.resolve()
  r.machine.dispose()
  r.gatt.connected = true
  resolve(server)
  await selecting
  expect(r.gatt.connected).toBe(false)
  expect(r.state().connection).toBe('disconnected')
  r.report(1)
  expect(r.state().notifications).toBe(0)
})

test('denied permission, unavailable service, non-rower and unavailable notifications explain recovery', async () => {
  const r = rig()
  vi.spyOn(r.port, 'requestDevice').mockRejectedValueOnce(new DOMException('sensitive', 'SecurityError'))
  await r.machine.connect()
  expect(r.state().issue).toContain('access denied')
  const missing = new DOMException('device name', 'NotFoundError')
  vi.spyOn(r.gatt, 'connect').mockResolvedValueOnce({ getPrimaryService: async () => { throw missing } })
  await r.machine.connect('unlisted')
  expect(r.port.requestDevice).toHaveBeenLastCalledWith({ acceptAllDevices: true, optionalServices: [0x1826] })
  expect(r.state()).toMatchObject({ service: 'missing', connection: 'disconnected' })
  vi.spyOn(r.service, 'getCharacteristic').mockRejectedValueOnce(missing)
  await r.machine.connect()
  expect(r.state()).toMatchObject({ service: 'found', rower: 'missing' })
  vi.spyOn(r.data, 'startNotifications').mockRejectedValueOnce(new Error('private error'))
  await r.machine.connect()
  r.report(2)
  expect(r.state()).toMatchObject({ service: 'found', rower: 'found', notifications: 0 })
  expect(r.state().issue).toContain('notifications unavailable')
  expect(r.machine.diagnostics()).not.toMatch(/sensitive|device name|private error/)
  expect(r.gatt.connected).toBe(false)
  vi.spyOn(r.feature, 'readValue').mockRejectedValueOnce(missing)
  await r.machine.connect()
  expect(r.state()).toMatchObject({ connection: 'connected', metrics: { powerW: { status: 'missing' } } })
})

test('per-field freshness survives fragments, bad packets cannot refresh measurements or cause motion', async () => {
  const r = rig()
  await r.machine.connect()
  r.report(1, 20.5)
  r.advance(3000)
  r.send(5, 0, 20, 1, 0)
  expect(r.state().cadence).toMatchObject({ value: 20.5, provenance: 'device-reported', timestampMs: 0 })
  r.advance(staleMs - 3000)
  r.send(0, 0, 20)
  expect(r.state()).toMatchObject({
    rejected: 1, packetAgeMs: 0, measurementAgeMs: 3000, cadence: { status: 'stale' },
    metrics: { distanceM: { value: 276 }, strokes: { status: 'stale' } },
  })
  r.report(50)
  expect(r.state().latestStroke).toBeUndefined()
  r.advance(3000)
  expect(r.state().metrics.distanceM.status).toBe('stale')
  r.report(51)
  expect(r.state().latestStroke?.sequence).toBe(1)
})

test('bounded opt-in capture includes only the view bytes and sanitized parser outcomes', async () => {
  const r = rig()
  Object.assign(r.device, { name: 'secret-name', id: 'personal-id' })
  await r.machine.connect()
  r.report(1)
  expect(r.state().sampleCount).toBe(0)
  r.machine.startCapture()
  r.data.value = new DataView(Uint8Array.of(99, 0, 0, 40, 1, 0, 99).buffer, 1, 5)
  r.data.dispatchEvent(new Event('characteristicvaluechanged'))
  r.advance(500)
  r.send(0)
  r.send(...Array(300).fill(1))
  const output = r.machine.diagnostics()
  expect(output).not.toMatch(/personal-id|secret-name|cookie|token/i)
  const log = JSON.parse(output)
  expect(log.characteristicId).toBe('0x2AD1')
  expect(log.samples[0]).toMatchObject({ at: expect.stringMatching(/Z$/), hex: '00 00 28 01 00', packet: { values: { rateSpm: 20 } } })
  expect(log.samples[1]).toMatchObject({ offsetMs: 500, packet: { error: 'truncated' } })
  expect(log.samples[2].hex.split(' ')).toHaveLength(64)
  r.advance(captureSeconds * 1000 - 500)
  r.report(5)
  expect(r.state()).toMatchObject({ captureLeft: 0, sampleCount: 3 })
  r.machine.clearCapture()
  expect(r.state().sampleCount).toBe(0)
  r.machine.startCapture()
  for (let n = 0; n < 500; n++) r.report(5)
  expect(r.state()).toMatchObject({ captureLeft: 0, sampleCount: packetLimit })
  r.machine.dispose()
  expect(JSON.parse(r.machine.diagnostics()).samples).toEqual([])
})

test('stationary, duplicates, rollover, restarts, implausible jumps and counter batches', async () => {
  const r = rig()
  await r.machine.connect()
  r.report(65535, 0)
  r.advance(5000)
  r.report(65535)
  r.row.stroke()
  expect(r.row.read()).toMatchObject({ phase: 'ready', motion: { speed: 0 } })
  r.report(0)
  r.advance(3000)
  r.report(2)
  expect(r.row.read().latestStroke?.sequence).toBe(3)
  r.report(2)
  r.report(0)
  r.report(1024)
  r.report(1)
  expect(r.row.read().latestStroke?.sequence).toBe(3)
  r.advance(3000)
  r.report(2)
  expect(r.row.read().latestStroke?.sequence).toBe(4)
  r.row.pause()
  r.report(3)
  r.row.resume()
  r.advance(3000)
  r.report(4)
  expect(r.row.read().latestStroke?.sequence).toBe(5)
})

test.each([12, 20, 30])('reported %i spm drives smooth motion only with fresh count changes', async spm => {
  const r = rig()
  await r.machine.connect()
  for (let n = 0; n <= 6; n++) {
    r.report(n, spm)
    r.advance(60000 / spm)
  }
  expect(r.row.read().motion.speed).toBeCloseTo(spm / 20, 2)
  expect(r.row.read().latestStroke?.sequence).toBe(6)
  for (let n = 0; n < 12; n++) { r.report(6, spm); r.advance(1000) }
  const stopped = r.row.read()
  expect(stopped.motion.speed).toBe(0)
  expect(stopped.latestStroke?.sequence).toBe(6)
  r.report(7, spm)
  expect(r.row.read().motion).toMatchObject({ speed: 0.25, positionSeconds: stopped.motion.positionSeconds })
})

test('rate changes, link loss, resume and manual return never replay disconnected strokes', async () => {
  const r = rig()
  await r.machine.connect()
  r.report(0)
  r.report(1)
  r.advance(3000)
  const before = r.row.read().motion
  r.report(2, 32)
  expect(r.row.read().motion.speed).toBe(before.speed)
  r.advance(1500)
  expect(r.row.read().motion.speed).toBeGreaterThan(before.speed)
  r.machine.startCapture()
  r.send(0x8d, 0, 70, 0, 0, 120, 0, 5)
  expect(summarize(r.row.read(), r.state())).toContain('70 m total (simulated)')
  r.drop()
  r.advance(12000)
  expect(r.state()).toMatchObject({ subscribed: false, connection: 'disconnected', captureLeft: 0, sampleCount: 1 })
  expect(r.row.read()).toMatchObject({ phase: 'paused', motion: { speed: 0 }, activeMs: 4500 })
  r.report(9)
  await r.machine.connect('reconnect')
  r.row.resume()
  r.report(10)
  expect(r.row.read().latestStroke?.sequence).toBe(2)
  r.advance(2000)
  r.report(11)
  expect(r.row.read().latestStroke?.sequence).toBe(3)
  r.machine.disconnect()
  r.row.simulate()
  r.row.stroke()
  expect(r.row.read()).toMatchObject({ machineInput: false, latestStroke: { sequence: 1 } })
})

test('teardown during notification setup removes the listener and ignores delayed success', async () => {
  const r = rig()
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  vi.spyOn(r.data, 'startNotifications').mockReturnValue(pending)
  const stop = vi.spyOn(r.data, 'stopNotifications')
  const connecting = r.machine.connect()
  await vi.waitFor(() => expect(r.data.startNotifications).toHaveBeenCalledOnce())
  r.machine.disconnect()
  finish()
  await connecting
  r.report(21)
  expect(stop).toHaveBeenCalledOnce()
  expect(r.gatt.connected).toBe(false)
  expect(r.state()).toMatchObject({ connection: 'disconnected', subscribed: false, notifications: 0 })
})

test('choosing a different device starts a separate session and clears the old sample', async () => {
  const r = rig()
  await r.machine.connect()
  r.machine.startCapture()
  r.report(9)
  r.report(10)
  r.machine.disconnect()
  const other = createFixture()
  vi.spyOn(r.port, 'requestDevice').mockResolvedValueOnce(other.device)
  await r.machine.connect()
  expect(r.state().sampleCount).toBe(0)
  expect(r.row.read().latestStroke).toBeUndefined()
  expect(r.row.read().phase).toBe('ready')
  other.send(0, 0, 60, 2, 0)
  other.send(0, 0, 60, 3, 0)
  expect(r.row.read().latestStroke?.sequence).toBe(1)
  r.machine.dispose()
})

test('development replay exercises rate changes, rest, staleness, loss and cleanup without a radio', async () => {
  vi.useFakeTimers()
  try {
    const fixture = createFixture(true)
    const machine = createBluetoothSource(fixture.port)
    await machine.connect()
    for (const [second, rate] of [[1, 12], [10, 20], [9, 30], [8, 0]]) {
      vi.advanceTimersByTime(second * 1000)
      expect(machine.getSnapshot().cadence).toMatchObject({ value: rate })
    }
    expect(machine.getSnapshot().latestStroke?.sequence).toBe(9)
    vi.advanceTimersByTime(9000)
    expect(machine.getSnapshot().cadence.status).toBe('stale')
    vi.advanceTimersByTime(2000)
    expect(machine.getSnapshot().connection).toBe('disconnected')
    await machine.connect('reconnect')
    machine.dispose()
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

test('first batched strokes precede the active clock and cannot inflate the calculated average', async () => {
  const r = rig()
  await r.machine.connect()
  r.report(340)
  r.advance(2000)
  r.report(343)
  r.advance(3000)
  expect(summarize(r.row.read(), r.state())).not.toContain('average')
  r.report(344)
  expect(summarize(r.row.read(), r.state())).toBe('Simulated FTMS · 0:03 active · 4 session strokes · 20.0 spm average (calculated)')
  r.row.reset()
  expect(r.row.read().initialStrokes).toBe(1)
})
