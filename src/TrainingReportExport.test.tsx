import 'fake-indexeddb/auto'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { openDatabase, request, transaction } from './database'
import { TrainingReportExport } from './TrainingReportExport'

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
