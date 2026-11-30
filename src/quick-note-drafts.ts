import { useEffect, useState } from 'react'

const storageKey = 'workout-quick-note-drafts'

export function useQuickNoteDrafts() {
  const [drafts, setDrafts] = useState<Record<string, string>>(() => {
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? '{}')
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        return Object.fromEntries(Object.entries(saved).filter(([, value]) => typeof value === 'string'))
      }
    } catch { /* In-memory drafts still work when tab storage is unavailable. */ }
    return {}
  })
  useEffect(() => {
    try {
      if (Object.keys(drafts).length) sessionStorage.setItem(storageKey, JSON.stringify(drafts))
      else sessionStorage.removeItem(storageKey)
    } catch { /* Keep drafts in memory for navigation within the app. */ }
  }, [drafts])

  function update(personId: string, date: string, text: string) {
    const key = personId + ':' + date
    setDrafts(current => {
      const next = { ...current }
      if (text) next[key] = text
      else delete next[key]
      return next
    })
  }
  return { get: (personId: string, date: string) => drafts[personId + ':' + date] ?? '', update }
}
