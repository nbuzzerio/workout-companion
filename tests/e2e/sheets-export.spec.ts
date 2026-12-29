import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { appConfig } from '../../config/app.ts'
import { restoreNewDatabase, validateRecoveryExport } from '../../scripts/recover-workout.mjs'
import savedSessions from '../fixtures/saved-session-sheets.json' with { type: 'json' }
import { confirmAction } from '../support/confirmation.ts'

const headers = '.\tDate\tDay\tExercise\tTarget\tActual\tRIR\tMobility\tPain/Notes\tCoach Notes\tMuscle Targets\tExercise Instructions'
const date = '2026-11-18'
const rows = [
  `CURRENT WEEK\t${date}\tMon\tDB Deadlift\t46 lb×10 | 55 lb×10 | 63 lb×10 | 72 lb×8\t46 lb×9 | Skipped | Skipped | Skipped\t4+\t🟡 Tight\tLeft side tired No pain\t'=1+1`,
  `CURRENT WEEK\t${date}\tMon\tLeg Extension\tP9×12 | P10×10\tP9×12 | Skipped\t\t🟢 Great\t\t`,
  `CURRENT WEEK\t${date}\tMon\tSeated Military Press\t20 lb×10\tSkipped (Time limit)\t\t🔴 Very tight\t\t`,
].map(row => `${row}\t\t`).join('\n')

test('previews and copies a completed workout, then re-exports it unchanged after reload', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(appConfig.basePath)
  await page.getByLabel('Workout date').fill(date)
  await page.getByLabel('Workout weekday').selectOption('1')
  await page.getByRole('button', { name: 'Start Workout' }).click()
  const exportWorkout = page.getByRole('button', { name: 'Export to Google Sheets' })
  await expect(exportWorkout).toHaveCount(0)

  await page.getByText('Exercise feedback', { exact: true }).click()
  await page.getByText('4+', { exact: true }).click()
  await page.getByText('Tight', { exact: true }).click()
  await page.getByLabel('Pain/Notes').fill('Left side tired\nNo pain')
  await page.getByLabel('Coach Notes').fill('=1+1')
  await page.getByLabel('DB Deadlift set 1 reps').fill('9')
  await page.getByRole('button', { name: 'Next Set' }).click()
  await page.getByRole('button', { name: 'Skip Exercise', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm Skip Exercise' }).click()
  await page.getByText('Exercise feedback', { exact: true }).click()
  await page.getByText('Great', { exact: true }).click()
  await page.getByRole('button', { name: 'Next Set' }).click()
  await page.getByRole('button', { name: 'Skip Set', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm Skip Set' }).click()
  await page.getByText('Exercise feedback', { exact: true }).click()
  await page.getByText('Very tight', { exact: true }).click()
  await page.getByRole('button', { name: 'Skip Exercise', exact: true }).click()
  await page.getByLabel('Reason for skipping (optional)').fill('Time limit')
  await page.getByRole('button', { name: 'Confirm Skip Exercise' }).click()
  await expect(exportWorkout).toHaveCount(0)
  await confirmAction(page, 'Finish Workout')
  await expect(exportWorkout).toBeVisible()
  const readHistory = () => page.evaluate(name => new Promise<string>((resolve, reject) => {
    const open = indexedDB.open(name)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const read = db.transaction('sessions').objectStore('sessions').getAll()
      read.onsuccess = () => { db.close(); resolve(JSON.stringify(read.result)) }
      read.onerror = () => { db.close(); reject(read.error) }
    }
  }), appConfig.databaseName)
  const history = await readHistory()
  expect(JSON.parse(history)).toMatchObject([{ planWeekday: 1 }])
  await exportWorkout.click()

  const preview = page.getByRole('region', { name: 'Google Sheets preview' })
  await expect(preview.getByRole('columnheader')).toHaveText(headers.split('\t'))
  const renderedRows = preview.getByRole('row')
  await expect(renderedRows).toHaveCount(4)
  for (const [index, row] of rows.split('\n').entries()) {
    await expect(renderedRows.nth(index + 1).getByRole('cell')).toHaveText(row.split('\t'))
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(await preview.getByRole('region', { name: 'Export columns and rows' }).evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true)

  const readClipboard = () => page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n'))
  await preview.getByRole('button', { name: 'Copy Rows', exact: true }).click()
  await expect(preview.getByRole('status')).toHaveText('Rows copied.')
  expect(await readClipboard()).toBe(rows)
  await preview.getByRole('button', { name: 'Copy With Headers' }).click()
  await expect(preview.getByRole('status')).toHaveText('Rows and headers copied.')
  expect(await readClipboard()).toBe(`${headers}\n${rows}`)

  const savedWorkout = page.getByRole('button', { name: /2026-11-18.*completed/ })
  await page.reload()
  await page.getByLabel('Workout date').fill(date)
  await savedWorkout.click()
  await exportWorkout.click()
  await expect(preview.getByRole('status')).toBeEmpty()

  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      value: async () => { throw new DOMException('Denied for this test', 'NotAllowedError') },
    })
  })
  await preview.getByRole('button', { name: 'Copy With Headers' }).click()
  await expect(preview.getByRole('alert')).toHaveText('Could not copy to the clipboard. Select and copy the TSV below.')
  await expect(preview.getByLabel('TSV to copy manually')).toHaveValue(`${headers}\n${rows}`)
  expect(await readClipboard()).toBe(`${headers}\n${rows}`)
  await page.evaluate(() => { Reflect.deleteProperty(navigator.clipboard, 'writeText') })
  await preview.getByRole('button', { name: 'Copy Rows', exact: true }).click()
  await expect(preview.getByRole('alert')).toHaveCount(0)
  await expect(preview.getByRole('status')).toHaveText('Rows copied.')
  expect(await readClipboard()).toBe(rows)
  expect(await readHistory()).toBe(history)
})

test('copies each completed session directly from history after reload and offers selectable TSV on denial', async ({ page, context }, testInfo) => {
  expect(validateRecoveryExport(savedSessions)).toMatchObject({ sessions: 3, journals: 1, missingPeople: [] })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.clock.setFixedTime(new Date(2026, 10, 18, 12))
  const setup = `${appConfig.basePath}prepare-saved-session-sheets`
  await page.route(`**${setup}`, route => route.fulfill({ contentType: 'text/html', body: '<title>Prepare saved sessions</title>' }))
  await page.goto(setup)
  await page.evaluate(restoreNewDatabase, savedSessions)
  await page.goto(appConfig.basePath)

  const history = page.getByRole('complementary', { name: 'Saved sessions' })
  const guided = history.getByRole('group', { name: /2026-11-18 · completed.*guided01/ })
  const legacy = history.getByRole('group', { name: /2026-11-18 · completed.*legacy02/ })
  const active = history.getByRole('group', { name: /2026-11-18 · active.*active03/ })
  const copy = 'Copy for Sheets'
  const guidedCopy = guided.getByRole('button', { name: copy, exact: true })
  const legacyCopy = legacy.getByRole('button', { name: copy, exact: true })
  const guidedTsv = [
    ['CURRENT WEEK', date, 'Mon', 'Split Squat', '45 lb×10 per side | 50 lb×8 per side', '46 lb×9 per side | Skipped (Time limit)', '', '', '', "'=1+1", ''],
    ['CURRENT WEEK', date, 'Mon', 'Wall Sit', '30 sec', '23 sec', '', '', '', '', ''],
  ].map(row => row.join('\t')).join('\n')
  const legacyTsv = ['CURRENT WEEK', date, 'Wed', 'Cable Row', '', 'P8×11', '', '', '', '', ''].join('\t')
  const readClipboard = () => page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n'))

  await expect(guidedCopy).toBeVisible()
  await page.reload()
  await expect(page.getByRole('region', { name: 'Workout plan' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Daily journal' })).toContainText('Synthetic journal text for this date.')
  await expect(history.getByRole('button', { name: copy, exact: true })).toHaveCount(2)
  await expect(active.getByRole('button')).toHaveCount(1)
  await expect(guidedCopy).toHaveAccessibleDescription(/2026-11-18 · completed.*guided01/)

  await guidedCopy.click()
  await expect(guided.getByRole('status')).toHaveText('Rows copied.')
  await expect(legacy.getByRole('status')).toBeEmpty()
  expect(await readClipboard()).toBe(guidedTsv)
  await testInfo.attach('Desktop saved sessions after copy', { body: await history.screenshot(), contentType: 'image/png' })

  await page.setViewportSize({ width: 320, height: 640 })
  await legacyCopy.click()
  await expect(legacy.getByRole('status')).toHaveText('Rows copied.')
  expect(await readClipboard()).toBe(legacyTsv)
  await expect(page.getByRole('region', { name: 'Workout plan' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      value: async () => { throw new DOMException('Denied for this test', 'NotAllowedError') },
    })
  })
  await guidedCopy.focus()
  await guidedCopy.press('Enter')
  await expect(guided.getByRole('alert')).toHaveText('Could not copy to the clipboard. Select and copy the TSV below.')
  await expect(legacy.getByRole('alert')).toHaveCount(0)
  const fallback = guided.getByRole('textbox', { name: 'TSV to copy manually' })
  await expect(fallback).toHaveValue(guidedTsv)
  await page.keyboard.press('Tab')
  await expect(fallback).toBeFocused()
  expect(await fallback.evaluate(node => {
    const field = node as HTMLTextAreaElement
    return [field.readOnly, field.selectionStart, field.selectionEnd]
  })).toEqual([true, 0, guidedTsv.length])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(await readClipboard()).toBe(legacyTsv)
  await testInfo.attach('320px saved sessions with selected TSV', { body: await history.screenshot(), contentType: 'image/png' })

  await page.evaluate(() => { Reflect.deleteProperty(navigator.clipboard, 'writeText') })
  await guidedCopy.click()
  await expect(fallback).toHaveCount(0)
  await expect(guided.getByRole('status')).toHaveText('Rows copied.')
  expect(await readClipboard()).toBe(guidedTsv)

  await guided.getByRole('button', { name: /Open saved workout/ }).click()
  await expect(page.getByRole('button', { name: 'Export to Google Sheets' })).toBeVisible()
  await expect(guidedCopy).toHaveCount(0)
  await expect(legacyCopy).toBeVisible()
  await page.getByRole('button', { name: 'Back to plan' }).click()
  await expect(guidedCopy).toBeVisible()
})

test('imports and swaps a week before logging sets and copying a Sunday-selected week', async ({ page, context }, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto(appConfig.basePath)
  const calendar = page.getByRole('navigation', { name: 'Workout calendar' })
  const tile = (date: string) => calendar.getByRole('button').filter({ has: page.locator(`time[datetime="${date}"]`) })
  const preview = page.getByRole('region', { name: 'Google Sheets preview' })
  const readClipboard = () => page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n'))
  const tuesday = '2031-04-08', thursday = '2031-04-10', sunday = '2031-04-13'
  const fixture = readFileSync(new URL('../fixtures/sheets-export-week.tsv', import.meta.url), 'utf8').trimEnd()
  await page.getByLabel('Workout date').fill(tuesday)
  await page.getByRole('button', { name: 'Import from Google Sheets' }).click()
  await page.getByLabel('Paste Google Sheets cells').fill(fixture)
  await page.getByRole('button', { name: 'Preview import' }).click()
  await expect(page.getByText('Selected week · 2031-04-07 through 2031-04-13')).toBeVisible()
  await page.getByRole('button', { name: 'Review and edit exercises' }).click()
  await page.getByRole('button', { name: 'Confirm week import' }).click()
  await expect(page.getByText('Imported 3 workout plans.')).toBeVisible()

  await page.getByRole('button', { name: 'Move or swap workout' }).click()
  await page.getByLabel('Destination date').fill(thursday)
  await page.getByRole('button', { name: 'Confirm swap' }).click()
  await expect(tile(tuesday)).toContainText(`Imported workout · Thu · ${thursday}`)
  await expect(tile(thursday)).toContainText(`Imported workout · Tue · ${tuesday}`)
  await page.getByRole('button', { name: 'Start Workout' }).click()
  await page.getByText('Exercise instructions', { exact: true }).click()
  await expect(page.getByText('Keep your full foot grounded.', { exact: true })).toBeVisible()
  // A swapped dated workout now suggests its original targets. Only the
  // confirmed edit and the skip below should reach the Actual column.
  await expect(page.getByLabel('Goblet squat set 1 pounds')).toHaveValue('20')
  await expect(page.getByLabel('Goblet squat set 1 reps')).toHaveValue('8')
  await expect(page.getByText(/Suggested from the plan/)).toBeVisible()
  await expect(page.getByRole('progressbar')).toHaveAttribute('value', '0')
  await page.getByLabel('Goblet squat set 1 reps').fill('8')
  await page.getByLabel('Goblet squat set 1 pounds').fill('22.5')
  await page.getByRole('button', { name: 'Next Set' }).click()
  await expect(page.getByLabel('Goblet squat set 2 pounds')).toHaveValue('25')
  await expect(page.getByLabel('Goblet squat set 2 reps')).toHaveValue('6')
  await expect(page.getByRole('progressbar')).toHaveAttribute('value', '1')
  await page.getByRole('button', { name: 'Skip Set', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm Skip Set' }).click()
  await confirmAction(page, 'Finish Workout')
  await page.getByRole('button', { name: 'Export to Google Sheets' }).click()
  await expect(preview.getByRole('cell', { name: '22.5 lb×8 | Skipped', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Back to plan' }).click()

  await tile(sunday).click()
  await page.getByRole('button', { name: 'Quick note' }).click()
  await page.getByLabel('Quick observation').fill('Private synthetic Sunday note.')
  await page.getByRole('button', { name: 'Save note' }).click()
  await expect(page.getByText('Quick note saved.')).toBeVisible()
  await page.getByRole('button', { name: 'Start Workout' }).click()
  await page.getByLabel('Leg extension set 1 machine position').fill('P9')
  await page.getByLabel('Leg extension set 1 reps').fill('12')
  await expect(page.getByRole('progressbar')).toHaveAttribute('value', '0')
  await page.getByRole('button', { name: 'Review Workout' }).click()
  await confirmAction(page, 'Finish Workout')
  await page.getByRole('button', { name: 'Back to plan' }).click()

  const squat = ['CURRENT WEEK', thursday, 'Tue', 'Goblet squat', '20 lb×8 | 25 lb×6', '22.5 lb×8 | Skipped', '', '', '', '',
    'quadriceps:high', 'Keep your full foot grounded.'].join('\t')
  const extension = ['CURRENT WEEK', sunday, 'Sun', 'Leg extension', 'P9×12', 'P9×12', '', '', '', '', '', 'Keep a steady tempo.'].join('\t')
  await page.getByRole('button', { name: 'Export Day' }).click()
  const day = page.getByRole('dialog', { name: 'Daily report preview' })
  await expect(day).toContainText('Private synthetic Sunday note.')
  await day.getByRole('button', { name: 'Google Sheets (TSV)' }).click()
  await preview.getByRole('button', { name: 'Copy Rows', exact: true }).click()
  await expect(preview.getByRole('status')).toHaveText('Rows copied.')
  expect(await readClipboard()).toBe(extension)
  await day.getByRole('button', { name: 'Close', exact: true }).click()

  await page.getByRole('button', { name: 'Export Week' }).click()
  const week = page.getByRole('dialog', { name: 'Weekly report preview' })
  await week.getByRole('button', { name: 'Google Sheets (TSV)' }).click()
  await expect(preview).toContainText('2031-04-07 through 2031-04-13 (Monday–Sunday)')
  await expect(preview.getByRole('row')).toHaveCount(3)
  await preview.getByRole('button', { name: 'Copy With Headers' }).click()
  await expect(preview.getByRole('status')).toHaveText('Rows and headers copied.')
  expect(await readClipboard()).toBe([headers, squat, extension].join('\n'))
  await testInfo.attach('Sunday-selected Sheets preview', { body: await page.screenshot(), contentType: 'image/png' })
  await page.setViewportSize({ width: 320, height: 640 })
  expect(await week.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
})
