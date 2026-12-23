import { useEffect, useState } from 'react'
import { z } from 'zod'
import type { JournalScope } from './journal-store'

const storageKey = 'workout-quick-note-drafts'
const draftSchema = z.object({
  text: z.string(),
  scope: z.object({ personId: z.string(), spaceId: z.string(), principalId: z.string() }).optional(),
})
export type QuickNoteDraft = z.infer<typeof draftSchema>

export function useQuickNoteDrafts() {
  const [drafts, setDrafts] = useState<Record<string, QuickNoteDraft>>(() => {
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? '{}')
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        return Object.fromEntries(Object.entries(saved).flatMap(([key, value]) => {
          const parsed = draftSchema.safeParse(typeof value === 'string' ? { text: value } : value)
          return parsed.success ? [[key, parsed.data]] : []
        }))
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

  function update(personId: string, date: string, text: string, scope?: JournalScope) {
    const key = personId + ':' + date
    setDrafts(current => {
      const next = { ...current }
      if (text) next[key] = { text, scope }
      else delete next[key]
      return next
    })
  }
  return { get: (personId: string, date: string) => drafts[personId + ':' + date], update }
}
