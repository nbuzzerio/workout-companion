import { z } from 'zod'

export const localPersonId = 'local'
export const journalRatings = [
  { key: 'energy', label: 'Energy', levels: ['Very low', 'Low', 'Moderate', 'High', 'Very high'] },
  { key: 'sleepQuality', label: 'Sleep quality', levels: ['Very poor', 'Poor', 'Fair', 'Good', 'Very good'] },
  { key: 'soreness', label: 'Soreness', levels: ['None', 'Mild', 'Moderate', 'High', 'Severe'] },
  { key: 'mobility', label: 'Mobility', levels: ['Very limited', 'Limited', 'Moderate', 'Good', 'Excellent'] },
] as const
const rating = z.number().int().min(1).max(5).optional()
const observations = z.object({
  notes: z.string().optional(), energy: rating, sleepQuality: rating, soreness: rating, mobility: rating,
})
export type Observations = z.infer<typeof observations>
export function appendNote(previous: string | undefined, observation: string) {
  return [previous, observation.trim()].filter(Boolean).join('\n')
}
export function hasObservations(fields: Observations) {
  return Boolean(fields.notes?.trim() || fields.energy || fields.sleepQuality || fields.soreness || fields.mobility)
}
export const journalSchema = observations.extend({
  version: z.literal(1), revision: z.uuid(), personId: z.union([z.literal(localPersonId), z.uuid()]), date: z.iso.date(),
}).passthrough().refine(hasObservations, 'Add a note or a rating to save an entry.')
export type JournalEntry = z.infer<typeof journalSchema>

export const journalCollection = { kind: 'journal', identity: 'id', maxBytes: 65536, resurrection: false } as const
export const journalRecordId = (personId: string, date: string) => `${personId}:${date}`
export const journalRecordKey = (recordId: string) => recordId.split(':', 2)
export const journalValueSchema = journalSchema.safeExtend({ id: z.string(), personId: z.uuid() })
  .refine(value => value.id === journalRecordId(value.personId, value.date))
export type JournalValue = z.infer<typeof journalValueSchema>

export function weeklyAverages(entries: JournalEntry[]) {
  return journalRatings.flatMap(({ key, label }) => {
    const values = entries.map(entry => entry[key]).filter(value => value !== undefined)
    if (!values.length) return []
    const average = values.reduce((total, value) => total + value, 0) / values.length
    return [{ key, label, average, count: values.length }]
  })
}
