import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from '../App'
import { draftKey } from '../guided-workout'
import { JournalStore } from '../journal-store'
import { SessionStore } from '../storage'
import { SyncStore } from '../sync-store'

const date = '2026-12-21'
const person = { id: '12345678-1234-4123-8123-123456789001', displayName: 'Sample Rower', archived: false, serverVersion: '1' }
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
})
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function selectWorkoutDate() {
  await waitFor(() => expect(button('Rowing').disabled).toBe(false))
  fireEvent.change(screen.getByLabelText('Workout date'), { target: { value: date } })
  await waitFor(() => expect(button('Start Workout').disabled).toBe(false))
}

test('returns to the selected date and journal person without persisting the simulation', async () => {
  const store = new SessionStore()
  const journal = new JournalStore(store.open)
  const sync = new SyncStore(store.open)
  await sync.cacheDirectory([person], [])
  await journal.addNote(person.id, date, 'Existing observation.')
  render(<App store={store} />)
  await selectWorkoutDate()
  await screen.findByRole('option', { name: person.displayName })
  fireEvent.change(screen.getByLabelText('Journal person'), { target: { value: person.id } })
  const dailyJournal = screen.getByRole('region', { name: 'Daily journal' })
  await within(dailyJournal).findByText('Existing observation.')
  fireEvent.click(button('Quick note'))
  fireEvent.change(screen.getByLabelText('Quick observation'), { target: { value: 'Unsubmitted observation' } })

  const beforeJournal = await journal.day(person.id, date)
  const beforeSync = await sync.view()
  const beforeStorage = { local: { ...localStorage }, session: { ...sessionStorage } }
  fireEvent.click(button('Rowing'))
  expect(screen.queryByLabelText('Workout date', { selector: 'input' })?.closest('main')?.hidden).toBe(true)
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Rowing' }))
  fireEvent.click(button('Stroke'))
  fireEvent.keyDown(document.activeElement!, { key: ' ' })
  expect(screen.getByText('Stroke count').nextElementSibling?.textContent).toBe('2')
  fireEvent.click(button('Back to Workout'))

  expect(document.activeElement).toBe(button('Rowing'))
  expect(screen.getByLabelText<HTMLInputElement>('Workout date').value).toBe(date)
  expect(screen.getByLabelText<HTMLSelectElement>('Journal person').value).toBe(person.id)
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Quick observation' }).value).toBe('Unsubmitted observation')
  expect(screen.getByText('No saved sessions for this date.')).toBeDefined()
  expect(await store.list()).toEqual([])
  expect(await journal.day(person.id, date)).toEqual(beforeJournal)
  expect(await sync.view()).toEqual(beforeSync)
  expect({ local: { ...localStorage }, session: { ...sessionStorage } }).toEqual(beforeStorage)

  fireEvent.click(button('Rowing'))
  expect(screen.getByText('Stroke count').nextElementSibling?.textContent).toBe('0')
})

test('blocks entry during an editor, its confirmation, and a pending save, then hides it for an open strength draft', async () => {
  const store = new SessionStore()
  render(<App store={store} />)
  await selectWorkoutDate()
  fireEvent.click(await screen.findByRole('button', { name: 'Add entry' }))
  expect(button('Rowing').disabled).toBe(true)
  const editor = within(screen.getByRole('dialog', { name: 'Daily journal' }))
  fireEvent.change(editor.getByLabelText('Journal notes'), { target: { value: 'Pending journal edit' } })
  fireEvent.click(editor.getByRole('button', { name: 'Cancel' }))
  const confirmation = within(screen.getByRole('dialog', { name: 'Discard unsaved editor changes?' }))
  expect(button('Rowing').disabled).toBe(true)
  fireEvent.click(confirmation.getByRole('button', { name: 'OK' }))
  expect(button('Rowing').disabled).toBe(false)

  let failSave!: (error: Error) => void
  const save = vi.spyOn(JournalStore.prototype, 'addNote').mockReturnValue(new Promise((_, reject) => { failSave = reject }))
  fireEvent.click(button('Quick note'))
  fireEvent.change(screen.getByLabelText('Quick observation'), { target: { value: 'Saving' } })
  fireEvent.click(button('Save note'))
  expect(save).toHaveBeenCalledOnce()
  expect(button('Rowing').disabled).toBe(true)
  await act(async () => { failSave(new Error('Synthetic write failure')) })
  expect(button('Rowing').disabled).toBe(false)

  fireEvent.click(button('Start Workout'))
  expect(screen.queryByRole('button', { name: 'Rowing' })).toBeNull()
  const draft = localStorage.getItem(draftKey)
  expect(draft).toBeTruthy()
  fireEvent.keyDown(document.body, { key: ' ' })
  expect(localStorage.getItem(draftKey)).toBe(draft)
})
