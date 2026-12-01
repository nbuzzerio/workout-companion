import { useEffect, useState } from 'react'

export function useJournalRead<T>(read: () => Promise<T>) {
  const [result, setResult] = useState<{ read: typeof read; data?: T; error?: string }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    let latest = 0
    async function refresh() {
      const sequence = ++latest
      try {
        const data = await read()
        if (active && sequence === latest) setResult({ read, data })
      } catch (error) {
        if (active && sequence === latest) setResult({ read, error: (error as Error).message })
      }
    }
    void refresh()
    window.addEventListener('workout-storage', refresh)
    const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('workout-storage')
    if (channel) channel.onmessage = refresh
    return () => { active = false; channel?.close(); window.removeEventListener('workout-storage', refresh) }
  }, [read, attempt])
  const current = result?.read === read ? result : undefined
  return { data: current?.data, error: current?.error, retry: () => setAttempt(value => value + 1) }
}
