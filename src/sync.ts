import { z } from 'zod'
import { exerciseFeedbackSchema, guidanceSchema, performanceSchema, standardPerformanceSchema, validGuidanceProgress, weekdaySchema, type Plan, type Session } from './workouts.ts'
import { journalRecordId, journalValueSchema, type JournalValue } from './journal.ts'

export type WorkoutKind = 'plan' | 'session'
export type WorkoutValue = Plan | Session
export type Kind = WorkoutKind | 'journal'
export type Value = WorkoutValue | JournalValue
export type Association = { personId: string; role: string }
type OperationFor<K, V> = { operationId: string; kind: K; recordId: string; baseServerVersion: string | null } & (
  { type: 'put'; schemaVersion: 1; value: V; people: Association[]; resurrect: boolean } | { type: 'delete' })
export type Operation = OperationFor<WorkoutKind, WorkoutValue>
export type Mutation = Operation | OperationFor<'journal', JournalValue>
export const serverVersionSchema = z.string().regex(/^[1-9][0-9]{0,14}$/)
const version = serverVersionSchema
export const recordIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/)
const id = recordIdSchema
const numeric = z.number().finite().nonnegative()
const exercise = z.object({
  id, progressionId: id.optional(), name: z.string().min(1), sets: z.array(standardPerformanceSchema).max(100),
  prescription: z.array(performanceSchema).max(100).optional(), musclesSource: z.string().optional(), instructions: z.string().optional(),
}).passthrough()
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => { const d = new Date(`${v}T12:00:00Z`); return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v })
export const planSchema = z.object({ version: z.literal(1), id, name: z.string().min(1), weekday: weekdaySchema, demo: z.boolean(),
  exercises: z.array(exercise.extend({ coachNotes: z.string().optional() })).max(200), workoutDate: date.optional(),
  excludedDates: z.array(date).optional(),
}).passthrough()
export const sessionSchema = z.object({ version: z.literal(1), id, planId: id, planWeekday: weekdaySchema.optional(), actualsStartEmpty: z.literal(true).optional(), date, demo: z.boolean(), revision: numeric.int().safe(), status: z.enum(['active', 'completed']), exercises: z.array(exercise.extend({ feedback: exerciseFeedbackSchema.optional() })).max(200), guidance: guidanceSchema.optional() }).passthrough().refine(validGuidanceProgress)
export const associationsSchema = z.array(z.object({ personId: z.uuid(), role: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/) }).strict()).max(64)
export const snapshotFields = { recordId: id, value: z.unknown(), people: associationsSchema, deleted: z.boolean(), serverVersion: version, createdAt: z.string(), updatedAt: z.string(), updatedBy: z.uuid(), deviceId: z.uuid() }
function validWorkoutSnapshot(s: { kind: WorkoutKind; deleted: boolean; value: unknown; recordId: string }) {
  return s.deleted ? s.value === null : (s.kind === 'plan' ? planSchema : sessionSchema).safeParse(s.value).success && (s.value as WorkoutValue).id === s.recordId
}
export const snapshotSchema = z.object({ ...snapshotFields, kind: z.enum(['plan', 'session']), schemaVersion: z.literal(1) }).strict()
  .refine(validWorkoutSnapshot, 'Unsupported downloaded record; local data retained.')
const knownWorkoutSnapshot = snapshotSchema.loose().refine(validWorkoutSnapshot)
const journalSnapshot = z.object({ ...snapshotFields, kind: z.literal('journal'), schemaVersion: z.literal(1) }).loose().refine(s => {
  const [personId, day] = s.recordId.split(':')
  const subject = s.people.filter(p => p.role === 'subject')
  return z.uuid().safeParse(personId).success && z.iso.date().safeParse(day).success && s.recordId === journalRecordId(personId, day) &&
    (s.deleted ? s.value === null : subject.length === 1 && subject[0].personId === personId && journalValueSchema.safeParse(s.value).success && (s.value as JournalValue).id === s.recordId)
})
export const knownSnapshotSchema = z.union([knownWorkoutSnapshot, journalSnapshot])
export type Snapshot = Omit<z.infer<typeof snapshotSchema>, 'value' | 'kind'> & { kind: Kind; value: Value | null }
export const v1ResultSchema = z.discriminatedUnion('status', [
  z.object({ operationId: z.uuid(), status: z.literal('accepted'), serverVersion: version }).strict(),
  z.object({ operationId: z.uuid().nullable(), status: z.literal('rejected'), code: z.string() }).strict(),
  z.object({ operationId: z.uuid(), status: z.literal('conflict'), code: z.literal('VERSION_CONFLICT'), current: snapshotSchema.nullable(), serverVersion: version.nullable() }).strict(),
])
export const exchangeSchema = z.object({ protocolVersion: z.literal(1), results: z.array(v1ResultSchema), acceptedOperationIds: z.array(z.uuid()), rejected: z.array(v1ResultSchema), conflicts: z.array(v1ResultSchema), changes: z.array(snapshotSchema), cursor: z.string().min(1), hasMore: z.boolean() }).strict()
export type ExchangeResponse = z.infer<typeof exchangeSchema>
export type ExchangeRequest = { protocolVersion: 1; appId: 'workout'; deviceId: string; spaceId: string; cursor: string | null; limit: number; changes: Operation[] }
export interface Person { id: string; displayName: string; archived: boolean; serverVersion: string }
export interface Space { id: string; name: string; kind: 'personal' | 'shared'; archived: boolean; serverVersion: string }
export const personSchema = z.object({ id: z.uuid(), displayName: z.string(), archived: z.boolean(), serverVersion: version }).passthrough()
export const spaceSchema = z.object({ id: z.uuid(), name: z.string(), kind: z.enum(['personal', 'shared']), archived: z.boolean(), serverVersion: version }).passthrough()
export const commonSchema = z.object({ protocolVersion: z.literal(1), cursor: z.string().min(1), hasMore: z.boolean(), changes: z.array(z.discriminatedUnion('entityType', [z.object({ entityType: z.literal('person'), value: personSchema }), z.object({ entityType: z.literal('space'), value: spaceSchema }), z.object({ entityType: z.literal('membership'), value: z.object({ spaceId: z.uuid(), personId: z.uuid() }).passthrough() })])) })
export function keyOf(kind: string, id: string) { return `${kind}:${id}` }
export function same(a: unknown, b: unknown): boolean {
  const canonical = (v: unknown): string => Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v !== null && typeof v === 'object' ? `{${Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(',')}}` : JSON.stringify(v) ?? 'null'
  return canonical(a) === canonical(b)
}
