import { z } from 'zod'
import { journalCollection } from './journal.ts'
import { knownSnapshotSchema, same, snapshotFields, type Mutation, type Snapshot } from './sync.ts'

const positive = z.number().int().positive().safe()
const collectionSchema = z.object({ kind: z.string(), identity: z.string(), maxBytes: positive, resurrection: z.boolean() })
const policySchema = z.object({
  appId: z.literal('workout').optional(), name: z.string().min(1).optional(), revision: z.number().int().nonnegative().safe().optional(),
  space: z.enum(['either', 'personal']).optional(),
  minReader: positive, minWriter: positive, collections: z.array(collectionSchema).optional(),
}).refine(policy => !policy.collections || new Set(policy.collections.map(item => item.kind)).size === policy.collections.length)
const flatPolicySchema = z.object({ ...policySchema.shape, minReader: positive.optional(), minWriter: positive.optional() })
export const capabilitiesSchema = flatPolicySchema.extend({
  protocols: z.array(positive), genericWrites: z.boolean(), policy: policySchema.optional(),
}).transform(({ protocols, genericWrites, policy, ...flat }, ctx) => {
  if (policy && Object.entries(policy).some(([key, value]) => value !== undefined && Reflect.get(flat, key) !== undefined && !same(value, Reflect.get(flat, key)))) {
    ctx.addIssue({ code: 'custom', message: 'The service advertised contradictory sync policies.' })
    return z.NEVER
  }
  const parsed = policySchema.safeParse({ ...flat, ...policy })
  if (!parsed.success) {
    ctx.addIssue({ code: 'custom', message: 'The service did not advertise a supported sync policy.' })
    return z.NEVER
  }
  return { protocols, genericWrites, policy: parsed.data }
})
export type Capabilities = z.infer<typeof capabilitiesSchema>
export type ObservedPolicy = Capabilities['policy'] & { principalId: string; spaceId: string }

export function journalEnrolled(policy: Capabilities['policy'] | undefined) {
  return Boolean(policy?.collections?.some(collection => same(collection, journalCollection)))
}

export function syncMode(capabilities: Capabilities) {
  const { protocols, genericWrites, policy } = capabilities
  if (!protocols.includes(2) || policy.minReader > 2) throw new Error('This version of Workout cannot read this Space. Update Workout to sync your saved changes.')
  if (policy.minReader === 1 && policy.minWriter === 1 && protocols.includes(1)) return { writer: 1 } as const
  if (policy.minReader === 2 && policy.minWriter === 2 && genericWrites) return { writer: 2 } as const
  if (policy.minWriter > 2) return { writer: null, notice: 'This version of Workout cannot upload to this Space. Saved changes stay on this device.' } as const
  return { writer: null, notice: 'Sync downloads only. Saved changes are waiting on this device.' } as const
}

export const remoteSnapshotSchema = z.object({ ...snapshotFields, kind: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), schemaVersion: positive }).loose()
export type RemoteSnapshot = z.infer<typeof remoteSnapshotSchema>
export function supportedSnapshot(snapshot: RemoteSnapshot, allowJournal: boolean): Snapshot | undefined {
  if (snapshot.kind === 'journal' && !allowJournal) return
  if (knownSnapshotSchema.safeParse(snapshot).success) return snapshot as Snapshot
}

const accepted = z.object({ operationId: z.uuid(), status: z.literal('accepted'), serverVersion: snapshotFields.serverVersion }).loose()
const rejected = z.object({ operationId: z.uuid().nullable(), status: z.literal('rejected'), code: z.string() }).loose()
const conflict = z.object({ operationId: z.uuid(), status: z.literal('conflict'), code: z.literal('VERSION_CONFLICT'), current: remoteSnapshotSchema.nullable(), serverVersion: snapshotFields.serverVersion.nullable() }).loose()
const outcome = z.discriminatedUnion('status', [
  accepted, rejected, conflict,
])
export type Outcome = z.infer<typeof outcome>
export const v2ExchangeSchema = z.object({
  protocolVersion: z.literal(2), results: z.array(outcome).max(32), changes: z.array(remoteSnapshotSchema).max(50), cursor: z.string().min(1).max(2048), hasMore: z.boolean(),
  acceptedOperationIds: z.array(z.uuid()).max(32).optional(), rejected: z.array(rejected).max(32).optional(), conflicts: z.array(conflict).max(32).optional(),
}).loose()
export type DownloadPage = { protocolVersion?: 1 | 2; results: Outcome[]; changes: RemoteSnapshot[]; cursor: string; hasMore: boolean; acceptedOperationIds?: string[]; rejected?: Outcome[]; conflicts?: Outcome[] }
type V2Put = Omit<Extract<Mutation, { type: 'put' }>, 'resurrect'> & { resurrect?: true }
export type V2Mutation = V2Put | (Extract<Mutation, { type: 'delete' }> & { schemaVersion: 1; baseServerVersion: string })
export type V2Request = { protocolVersion: 2; reader: 2; writer: 2; appId: 'workout'; deviceId: string; spaceId: string; cursor: string | null; limit: number; changes: V2Mutation[] }

export function v2Mutation(operation: Mutation): V2Mutation {
  if (operation.type === 'put') {
    const { resurrect, ...put } = operation
    return resurrect ? { ...put, resurrect: true } : put
  }
  if (operation.baseServerVersion === null) throw new Error('A V2 deletion requires the last saved server version.')
  return { ...operation, baseServerVersion: operation.baseServerVersion, schemaVersion: 1 }
}

export function compatibilityError(code: string) {
  return ['READER_UPDATE_REQUIRED', 'WRITER_UPDATE_REQUIRED', 'GENERIC_NOT_ACTIVATED', 'GENERIC_DISABLED', 'CAPABILITIES_UNAVAILABLE', 'SYNC_COMPATIBILITY_CHANGED'].includes(code)
}
