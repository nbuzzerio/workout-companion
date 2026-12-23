import { ApiError, SyncApi } from './sync-api'
import type { Settings } from './sync-store'
import type { Space } from './sync'

export class SpaceChoiceRequired extends Error {
  readonly spaces: Space[]
  constructor(spaces: Space[]) {
    super('Choose which personal space to use for workouts.')
    this.spaces = spaces
  }
}

// Concurrent first devices must request the same ID, including after a lost
// create response. UUIDv8 uses an application-defined SHA-256 namespace here.
async function defaultSpaceId(principalId: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`workout:personal-space:v1:${principalId}`))
  const bytes = new Uint8Array(hash).slice(0, 16)
  bytes[6] = 0x80 | (bytes[6] & 0x0f)
  bytes[8] = 0x80 | (bytes[8] & 0x3f)
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export async function boundSpace(api: SyncApi, id: string) {
  try {
    const space = await api.space(id)
    if (space.id !== id || space.kind !== 'personal' || space.archived) throw new Error('The connected space is inactive. Restore its personal space access to resume sync.')
    return space
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) throw new Error('The connected space is missing. Restore it in the original household to resume sync.', { cause: error })
    throw error
  }
}

export async function discoverSpace(api: SyncApi, state: Settings, principalId: string, selected?: string) {
  if (state.spaceId) return boundSpace(api, state.spaceId)
  const spaces = await api.directory('spaces')
  const personal = spaces.filter(space => space.kind === 'personal' && !space.archived)
  if (selected) {
    const choice = personal.find(space => space.id === selected)
    if (!choice) throw new Error('The selected space is unavailable. Refresh the space list.')
    return choice
  }
  if (personal.length === 1) return personal[0]
  if (!personal.length) {
    if (spaces.some(space => space.kind === 'personal')) throw new Error('All personal spaces are archived. Restore a personal space to resume sync.')
    const id = await defaultSpaceId(principalId)
    const space = await api.createSpace(id, 'My workouts')
    if (space.archived || space.kind !== 'personal') throw new Error('Restore the original personal workout space to resume sync.')
    return space
  }
  // PSS directories span apps. Probe the Workout stream without sending local
  // operations or adopting a probe cursor as the device's download position.
  const established: Space[] = []
  for (const space of personal) {
    const page = await api.exchangeV2({ protocolVersion: 2, reader: 2, writer: 2, appId: 'workout', deviceId: state.deviceId, spaceId: space.id, cursor: null, changes: [], limit: 1 })
    if (page.changes.length) established.push(space)
  }
  if (established.length === 1) return established[0]
  throw new SpaceChoiceRequired(personal)
}
