import 'fake-indexeddb/auto'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { openDatabase, request, transaction } from './database'
import { recordSet, startGuidedWorkout } from './guided-workout'
import { sheetsHeaders } from './sheets-export'
import { TrainingReportExport } from './TrainingReportExport'
import type { Plan } from './workouts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

test('reads the selected date and journal person and offers the same Markdown when copying is denied', async () => {
  const open = () => openDatabase('report-export-test')
  const date = '2027-01-03'
  await transaction(open, ['journals'], 'readwrite', async tx => {
    await request(tx.objectStore('journals').add({
      date, personId: 'local', version: 1, revision: crypto.randomUUID(), notes: 'Went for a walk.', energy: 4,
    }))
  })
  const writeText = vi.fn().mockRejectedValue(new Error('Clipboard blocked'))
  vi.stubGlobal('navigator', { clipboard: { writeText } })

  render(<TrainingReportExport date={date} personId="local" openDatabase={open} disabled={false} weekAvailable />)
  fireEvent.click(screen.getByRole('button', { name: 'Export Day' }))
  const dialog = screen.getByRole('dialog', { name: 'Daily report preview' })
  await within(dialog).findByText('Observations: Went for a walk.')
  expect(within(dialog).getByRole('heading', { name: 'Sunday, 2027-01-03' })).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Copy Report' }))
  const manual = await within(dialog).findByRole<HTMLTextAreaElement>('textbox', { name: 'Markdown to copy manually' })
  expect(writeText).toHaveBeenCalledWith(manual.value)
  expect(manual.value).toContain('# Daily training report')
  expect(manual.value).toContain('- Energy: 4/5 · High')
  expect(document.activeElement).toBe(manual)
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))

  fireEvent.click(screen.getByRole('button', { name: 'Export Week' }))
  const weekly = screen.getByRole('dialog', { name: 'Weekly report preview' })
  await within(weekly).findByText('Completed sets: 0')
  expect(within(weekly).getAllByRole('heading', { name: /, 20\d\d-\d\d-\d\d$/ })).toHaveLength(7)
})

test('copies a partial Monday–Sunday week from a Sunday selection and provides selected TSV on clipboard failure', async () => {
  const open = () => openDatabase('sheets-period-export-test')
  const sunday = '2027-01-03'
  const monday = '2026-12-28'
  const target = { kind: 'machine', position: 'P9', reps: 12 } as const
  const plan: Plan = { version: 1, id: 'period-qa', name: 'Sample plan', weekday: 1, demo: false, exercises: [
    { id: 'row', name: '=Cable Row', sets: [target], instructions: '\t=cue\nHold "steady".' },
  ] }
  const record = (date: string, name: string, completed = true) => {
    const session = recordSet(startGuidedWorkout({ ...plan, exercises: [{ ...plan.exercises[0], name }] }, date),
      { ...target, reps: 9 }, true)
    return { ...session, status: completed ? 'completed' : 'active' }
  }
  const otherPerson = record(sunday, 'Other person’s row')
  await transaction(open, ['sessions', 'syncMeta', 'journals'], 'readwrite', async tx => {
    for (const session of [record(sunday, '=Cable Row'), record('2027-01-04', 'Following week'),
      record('2026-12-30', 'Active workout', false), otherPerson, record(monday, 'Early workout')]) {
      await request(tx.objectStore('sessions').add(session))
    }
    await request(tx.objectStore('syncMeta').add({ id: `session:${otherPerson.id}`, people: [{ personId: 'synthetic-other', role: 'subject' }] }))
    await request(tx.objectStore('journals').add({ date: sunday, personId: 'local', version: 1, revision: crypto.randomUUID(), notes: 'Private synthetic observation.' }))
  })
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Clipboard blocked')).mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })

  const row = (date: string, name: string) => ['CURRENT WEEK', date, 'Mon', name, 'P9×12', 'P9×9', '', '', '', '', '', `"'\t=cue\nHold ""steady""."`].join('\t')
  const sundayRow = row(sunday, "'=Cable Row")
  render(<TrainingReportExport date={sunday} personId="local" openDatabase={open} disabled={false} weekAvailable />)
  fireEvent.click(screen.getByRole('button', { name: 'Export Day' }))
  const day = within(screen.getByRole('dialog', { name: 'Daily report preview' }))
  await day.findByText('Observations: Private synthetic observation.')
  fireEvent.click(day.getByRole('button', { name: 'Google Sheets (TSV)' }))
  fireEvent.click(day.getByRole('button', { name: 'Copy Rows' }))
  await day.findByText('Rows copied.')
  expect(writeText).toHaveBeenLastCalledWith(sundayRow)
  fireEvent.click(day.getByRole('button', { name: 'Close' }))

  fireEvent.click(screen.getByRole('button', { name: 'Export Week' }))
  const week = within(screen.getByRole('dialog', { name: 'Weekly report preview' }))
  await week.findByText('Completed workouts: 2')
  fireEvent.click(week.getByRole('button', { name: 'Google Sheets (TSV)' }))
  expect(week.getByText(`Completed workouts for the selected journal person, ${monday} through ${sunday} (Monday–Sunday).`)).toBeTruthy()
  expect(week.getAllByRole('row')).toHaveLength(3)
  fireEvent.click(week.getByRole('button', { name: 'Copy With Headers' }))
  const manual = await week.findByRole<HTMLTextAreaElement>('textbox', { name: 'TSV to copy manually' })
  const expected = [sheetsHeaders.join('\t'), row(monday, 'Early workout'), sundayRow].join('\n')
  expect(writeText).toHaveBeenLastCalledWith(expected)
  expect(manual.value).toBe(expected)
  expect(document.activeElement).toBe(manual)
  expect(manual.value.slice(manual.selectionStart, manual.selectionEnd)).toBe(expected)

  fireEvent.click(week.getByRole('button', { name: 'Copy Rows' }))
  await week.findByText('Rows copied.')
  expect(week.queryByRole('textbox', { name: 'TSV to copy manually' })).toBeNull()
  fireEvent.click(week.getByRole('button', { name: 'Markdown report' }))
  expect(week.getByRole('button', { name: 'Download Markdown' })).toBeTruthy()
  expect(week.getByText('Observations: Private synthetic observation.')).toBeTruthy()
})
