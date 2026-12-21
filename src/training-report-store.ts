import { request, transaction } from './database'
import { journalSchema, localPersonId } from './journal'
import type { Person } from './sync'
import type { Meta } from './sync-store'
import { reportDays, trainingReport, type ReportPeriod } from './training-report'
import { validateSession, type Plan, type Session } from './workouts'

export async function readTrainingReport(open: () => Promise<IDBDatabase>, period: ReportPeriod, date: string, personId: string) {
  const days = reportDays(period, date)
  const first = days[0].date
  const last = days[days.length - 1].date
  // Read workout data, labels and the selected person's journal in one local snapshot.
  return transaction(open, ['plans', 'sessions', 'syncMeta', 'syncPeople', 'journals'], 'readonly', async tx => {
    const [plans, allSessions, metadata, person, journalRows]: [Plan[], Session[], Meta[], Person | undefined, unknown[]] = await Promise.all([
      request(tx.objectStore('plans').getAll()),
      request(tx.objectStore('sessions').getAll()),
      request(tx.objectStore('syncMeta').getAll()),
      personId === localPersonId ? undefined : request(tx.objectStore('syncPeople').get(personId)),
      request(tx.objectStore('journals').getAll(IDBKeyRange.bound([personId, first], [personId, last]))),
    ])
    const sessions = allSessions.filter(session => session.date >= first && session.date <= last)
    sessions.forEach(validateSession)
    return trainingReport({
      period, date, personId, person, plans, sessions, journals: journalRows.map(row => journalSchema.parse(row)),
      associations: new Map(metadata.map(row => [row.id, row.people])),
    })
  })
}
