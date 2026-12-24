import { fieldNames, fields, parseRowerData, type Field, type Packet } from './ftms'
import type { CadenceReading, RowingSourceSnapshot } from './rowing-source'

export const staleMs = 6000
export const captureSeconds = 30
export const packetLimit = 120
const byteLimit = 64

interface Sample {
  at: string
  offsetMs: number
  length: number
  hex: string
  packet: Packet
}

type Readings = Partial<Record<Field, { value: number | null; at: number }>>

// Timestamps are receipt times. Only a plausible forward change in the machine's
// cumulative counter is stroke evidence. Never turn a rate into timed strokes.
export function createTelemetry(now: () => number) {
  let readings: Readings = {}
  let lastValid: number | undefined
  let lastPacket: number | undefined
  let lastError: string | undefined
  let latestStroke: RowingSourceSnapshot['latestStroke']
  let previous: { count: number; changed: number; at: number } | undefined
  let notifications = 0
  let rejected = 0
  let baselines = 0
  let started: number | undefined
  let samples: Sample[] = []

  function captureTime(at: number) {
    if (started === undefined) return 0
    const left = captureSeconds * 1000 - (at - started)
    if (left <= 0) started = undefined
    return Math.max(0, Math.ceil(left / 1000))
  }

  function track(count: number, at: number) {
    const prior = previous
    previous = { count, at, changed: at }
    if (!prior || at - prior.at >= staleMs) {
      baselines++
      return
    }
    if (prior.count === count) {
      previous.changed = prior.changed
      return
    }
    // Allow a small batch across 65535 -> 0, but rebase restarts and jumps.
    const delta = (count - prior.count + 65536) % 65536
    if (delta > Math.min(12, 1 + Math.floor((at - prior.changed) / 450))) {
      baselines++
      return
    }
    latestStroke = { sequence: (latestStroke?.sequence ?? 0) + delta, timestampMs: at }
  }

  function receive(view: DataView) {
    const at = now()
    notifications++
    lastPacket = at
    const packet = parseRowerData(view)
    if (captureTime(at) && started !== undefined) {
      const bytes = new Uint8Array(view.buffer, view.byteOffset, Math.min(view.byteLength, byteLimit))
      samples.push({
        at: new Date().toISOString(), offsetMs: Math.round(at - started), length: view.byteLength,
        hex: Array.from(bytes, value => value.toString(16).padStart(2, '0')).join(' '), packet,
      })
      if (samples.length >= packetLimit) started = undefined
    }
    if ('error' in packet) {
      rejected++
      lastError = packet.error
      return
    }
    for (const key of fieldNames) {
      const value = packet.values[key]
      if (value === undefined) continue
      readings[key] = { value, at }
      if (value !== null) lastValid = at
    }
    if (packet.values.strokes != null) track(packet.values.strokes, at)
  }

  function snapshot(connected: boolean, features?: number) {
    const at = now()
    function metric(key: Field) {
      const reading = readings[key]
      const bit = fields[key][2]
      if (!reading || reading.value === null) {
        return { status: !reading && bit !== null && features !== undefined && !(features & (1 << bit))
          ? 'unsupported' as const : 'missing' as const }
      }
      if (!connected || at - reading.at >= staleMs) return { status: 'stale' as const }
      return { status: 'available' as const, value: reading.value, timestampMs: reading.at }
    }
    // Freeze the metric lookup at snapshot time, including optional fragments.
    const metrics = Object.fromEntries(fieldNames.map(key => [key, metric(key)])) as Record<Field, ReturnType<typeof metric>>
    const rate = metrics.rateSpm
    const cadence: CadenceReading = rate.status === 'available'
      ? { ...rate, unit: 'strokes/min', provenance: 'device-reported' } : rate
    const age = (timestamp?: number) => timestamp === undefined ? undefined : Math.round(at - timestamp)
    return {
      metrics, cadence, latestStroke, notifications, rejected, lastError, baselines,
      packetAgeMs: age(lastPacket), measurementAgeMs: age(lastValid),
      captureLeft: captureTime(at), sampleCount: samples.length,
    }
  }

  return {
    receive, snapshot,
    startCapture() { samples = []; started = now() },
    stopCapture() { started = undefined },
    clear() { started = undefined; samples = [] },
    samples: () => samples,
    rebase() { previous = undefined },
    newConnection() {
      previous = undefined
      latestStroke = undefined
      readings = {}
      lastPacket = lastValid = lastError = undefined
      notifications = rejected = baselines = 0
      started = undefined
    },
  }
}
