import { useSyncExternalStore } from 'react'
import { appConfig } from '../config/app'

export const runningRelease = import.meta.env.WORKOUT_RELEASE as string
export const runningCommit = import.meta.env.WORKOUT_COMMIT as string
type Status = 'unchecked' | 'current' | 'outdated' | 'unavailable'
let status: Status = 'unchecked'
let checking: Promise<boolean> | undefined
const listeners = new Set<() => void>()
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
export const useReleaseStatus = () => useSyncExternalStore(subscribe, () => status)

async function readDeployedRelease() {
  if (import.meta.env.DEV) return true
  try {
    const response = await fetch(`${appConfig.basePath}release.json`, {
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new Error()
    const manifest = await response.json()
    if (manifest?.formatVersion !== 1 || manifest.appId !== appConfig.id || manifest.basePath !== appConfig.basePath ||
        typeof manifest.release !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(manifest.release)) throw new Error()
    status = manifest.release === runningRelease ? 'current' : 'outdated'
  } catch {
    if (status !== 'outdated') status = 'unavailable'
  }
  for (const listener of listeners) listener()
  return status === 'current'
}

export function checkDeployedRelease() {
  checking ??= readDeployedRelease().finally(() => { checking = undefined })
  return checking
}
