// Bluetooth SIG GATT Specification Supplement §3.213, Tables 3.330–3.331, and FTMS 1.0.1 §4.8.
// Numeric aliases avoid relying on a particular browser's UUID name registry.
export const fitnessMachine = 0x1826
export const fitnessFeature = 0x2acc
export const rowerData = 0x2ad1

// The third column is the optional Fitness Machine Feature bit, not the packet flag.
export const fields = {
  rateSpm: ['Stroke rate', 'spm', null],
  strokes: ['Machine strokes', '', null],
  averageSpm: ['Average rate', 'spm', 1],
  distanceM: ['Total distance', 'm', 2],
  paceSeconds: ['Pace', 's/500 m', 5],
  averagePaceSeconds: ['Average pace', 's/500 m', 5],
  powerW: ['Power', 'W', 14],
  averagePowerW: ['Average power', 'W', 14],
  resistance: ['Resistance', 'raw level', 7],
  energyKcal: ['Total energy', 'kcal', 9],
  energyPerHour: ['Energy per hour', 'kcal/h', 9],
  energyPerMinute: ['Energy per minute', 'kcal/min', 9],
  heartBpm: ['Heart rate', 'bpm', 10],
  met: ['Metabolic equivalent', 'MET', 11],
  elapsedSeconds: ['Device time', 's', 12],
  remainingSeconds: ['Remaining', 's', 13],
} as const
export type Field = keyof typeof fields
export const fieldNames = Object.keys(fields) as Field[]
type Values = Partial<Record<Field, number | null>>

export type Packet =
  | { flags: number; values: Values }
  | { error: 'truncated' | 'reserved flags' | 'unexpected length' | 'empty fragment' }

// Each notification has its own flags. More Data omits both mandatory fields.
// Never borrow bytes from adjacent notifications or publish a partial parse.
export function parseRowerData(view: DataView): Packet {
  let offset = 0
  const byte = () => view.getUint8(offset++)
  function word(signed = false) {
    const value = signed ? view.getInt16(offset, true) : view.getUint16(offset, true)
    offset += 2
    return value
  }
  const available = (value: number, sentinel: number) => value === sentinel ? null : value
  try {
    const flags = word()
    if (flags & 0xe000) return { error: 'reserved flags' }
    if (flags === 1) return { error: 'empty fragment' }
    const values: Values = {}
    if (!(flags & 1)) {
      values.rateSpm = byte() / 2
      values.strokes = word()
    }
    if (flags & 2) values.averageSpm = byte() / 2
    if (flags & 4) values.distanceM = word() + byte() * 65536
    if (flags & 8) values.paceSeconds = word()
    if (flags & 16) values.averagePaceSeconds = word()
    if (flags & 32) values.powerW = word(true)
    if (flags & 64) values.averagePowerW = word(true)
    // GSS Table 3.330 specifies uint8. Preserve the raw level.
    if (flags & 128) values.resistance = byte()
    if (flags & 256) {
      values.energyKcal = available(word(), 0xffff)
      values.energyPerHour = available(word(), 0xffff)
      values.energyPerMinute = available(byte(), 0xff)
    }
    if (flags & 512) values.heartBpm = byte()
    if (flags & 1024) values.met = byte() / 10
    if (flags & 2048) values.elapsedSeconds = word()
    if (flags & 4096) values.remainingSeconds = word()
    return offset === view.byteLength ? { flags, values } : { error: 'unexpected length' }
  } catch (error) {
    if (error instanceof RangeError) return { error: 'truncated' }
    throw error
  }
}
