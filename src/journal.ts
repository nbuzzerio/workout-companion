import { z } from 'zod'

export const localPersonId = 'local'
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
}).strict().refine(hasObservations, 'Add a note or a rating to save an entry.')
export type JournalEntry = z.infer<typeof journalSchema>
