import { expect, test } from 'vitest'
import { parseRowerData } from './ftms'

function parse(bytes: number[]) {
  // Deliberately embed a slice to exercise the offset and length supplied by GATT.
  return parseRowerData(new DataView(Uint8Array.from([99, ...bytes, 99]).buffer, 1, bytes.length))
}

// GSS §3.213, Tables 3.330–3.331. Bits 1..12 on, bit 0 clear.
// Distinct adjacent values catch a shifted field, especially after uint24 and uint8.
const full = [
  0xfe, 0x1f, 41, 0x34, 0x12, 39, 0x56, 0x34, 0x12,
  122, 0, 135, 0, 0xfe, 0xff, 0x2c, 1, 7,
  12, 0, 0xf4, 1, 8, 145, 67, 0x34, 1, 60, 0,
]

test('little-endian FTMS rower fields, whole seconds per 500 m, signed watts and raw resistance', () => {
  expect(parse(full)).toEqual({ flags: 0x1ffe, values: {
    rateSpm: 20.5, strokes: 0x1234, averageSpm: 19.5, distanceM: 0x123456,
    paceSeconds: 122, averagePaceSeconds: 135, powerW: -2, averagePowerW: 300, resistance: 7,
    energyKcal: 12, energyPerHour: 500, energyPerMinute: 8, heartBpm: 145,
    met: 6.7, elapsedSeconds: 308, remainingSeconds: 60,
  } })
})

test('More Data omits the mandatory pair and energy sentinels mean unavailable, not calories', () => {
  expect(parse([0, 0, 0, 0, 0])).toEqual({ flags: 0, values: { rateSpm: 0, strokes: 0 } })
  expect(parse([5, 0, 0, 1, 2])).toEqual({ flags: 5, values: { distanceM: 0x20100 } })
  expect(parse([1, 3, 255, 255, 255, 255, 255, 80])).toEqual({
    flags: 769, values: { energyKcal: null, energyPerHour: null, energyPerMinute: null, heartBpm: 80 },
  })
  expect(parse([0, 0, 45, 255, 255])).toEqual({ flags: 0, values: { rateSpm: 22.5, strokes: 65535 } })
})

test('rejects every truncated prefix, trailing bytes, empty fragments and reserved bits', () => {
  for (let length = 0; length < full.length; length++) {
    expect(parse(full.slice(0, length))).toEqual({ error: 'truncated' })
  }
  expect(parse([...full, 0])).toEqual({ error: 'unexpected length' })
  expect(parse([1, 0])).toEqual({ error: 'empty fragment' })
  for (const bit of [32, 64, 128]) expect(parse([0, bit, 0, 0, 0])).toEqual({ error: 'reserved flags' })
})

test('all nonempty layouts have one exact length, including split fragments', () => {
  const sizes = [3, 1, 3, 2, 2, 2, 2, 1, 5, 1, 1, 2, 2]
  for (let flags = 0; flags <= 0x1fff; flags++) {
    if (flags === 1) continue
    const size = sizes.reduce((n, size, bit) => n + (((flags ^ 1) & (1 << bit)) ? size : 0), 0)
    const bytes = [flags & 255, flags >> 8, ...Array(size).fill(0)]
    const result = parse(bytes)
    if ('error' in result || 'values' in parse(bytes.slice(0, -1)) || 'values' in parse([...bytes, 0])) {
      throw new Error('Bad layout for flags ' + flags)
    }
  }
})
