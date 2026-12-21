import { readFile } from 'node:fs/promises'
import { expect, test as base, type Page } from '@playwright/test'
import { appConfig } from '../../config/app.ts'
import { restoreNewDatabase, validateRecoveryExport } from '../../scripts/recover-workout.mjs'
import { confirmAction } from '../support/confirmation.ts'
import fixture from '../fixtures/training-reports.json' with { type: 'json' }

const date = '2027-01-03'
const test = base.extend<{ trainingWeek: Page }>({
  trainingWeek: async ({ page }, runTest) => {
    expect(validateRecoveryExport(fixture).missingPeople).toEqual([])
    await page.route('**/prepare-training-reports', route => route.fulfill({ contentType: 'text/html', body: '<title>Prepare training report fixture</title>' }))
    await page.goto(appConfig.basePath + 'prepare-training-reports')
    await page.evaluate(restoreNewDatabase, fixture)
    await page.route(url => url.pathname === appConfig.basePath, async route => {
      const response = await route.fetch()
      const body = (await response.text()).replace('<head>', '<head><meta name="workout-offline-recovery" content="true">')
      await route.fulfill({ response, body })
    })
    await page.goto(appConfig.basePath)
    await selectTrainingWeek(page)
    await runTest(page)
  },
})
test.use({ timezoneId: 'America/New_York' })

async function selectTrainingWeek(page: Page) {
  await page.getByLabel('Workout date').fill(date)
  const saved = page.getByRole('complementary', { name: 'Saved sessions' })
  await expect(saved.getByRole('button', { name: /Open saved workout · legacy-r/ })).toBeVisible()
  await expect(page.getByRole('option', { name: 'Alex', exact: true })).toBeAttached()
  await page.getByLabel('Journal person').selectOption({ label: 'Alex' })
}

async function readDownload(page: Page, filename: string) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download Markdown' }).click(),
  ])
  expect(download.suggestedFilename()).toBe(filename)
  expect(await download.failure()).toBeNull()
  return readFile(await download.path())
}

test('desktop exports the selected Sunday and its full cross-year week with matching UTF-8 clipboard and files', async ({ trainingWeek: page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const day = page.getByRole('button', { name: 'Export Day' })
  await day.focus()
  await day.press('Enter')
  const preview = page.getByRole('dialog', { name: 'Daily report preview' })
  await expect(preview.getByRole('heading', { name: 'Daily report preview' })).toBeFocused()
  await expect(preview.getByRole('heading', { name: 'Sunday, 2027-01-03' })).toBeVisible()
  await expect(preview.getByRole('heading', { name: 'Monday Strength — Completed' })).toHaveCount(2)
  await expect(preview).toContainText('Target 40 lb × 8 · Actual 35 lb × 7')
  await expect(preview).toContainText('Target 30 sec per side · Actual 25 sec per side')
  await expect(preview).toContainText('Historical targets unavailable.')
  await expect(preview).toContainText('Target set 1: Bodyweight × 8')
  await expect(preview).toContainText('Saved set (completion unverified) 1: 20 lb × 6')
  await expect(preview).toContainText('Saved set (completion unverified) 2: 25 lb × 5')
  await expect(preview).not.toContainText(/99 lb|Sam-only observation|Practice Only|Target 25 lb|Actual 25 lb/)

  async function verifyExports(filename: string) {
    await page.getByRole('button', { name: 'Copy Report' }).click()
    await expect(page.getByText('Report copied.', { exact: true })).toBeVisible()
    const copied = await page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n'))
    const bytes = await readDownload(page, filename)
    expect(bytes.equals(Buffer.from(copied, 'utf8'))).toBe(true)
    expect(copied).toContain('Café walk after training.')
    await expect(page.getByText('Markdown download started.', { exact: true })).toBeVisible()
    return copied
  }

  const dayMarkdown = await verifyExports('training-day-2027-01-03.md')
  expect(dayMarkdown.match(/^## .+$/gm)).toEqual(['## Sunday, 2027-01-03'])
  const baselineSection = '#### Legacy Dumbbell Press\n\n- Historical targets unavailable.\n- Saved set (completion unverified) 1: 20 lb × 6\n- Saved set (completion unverified) 2: 25 lb × 5'
  expect(dayMarkdown).toContain(baselineSection)
  await page.keyboard.press('Escape')
  await expect(day).toBeFocused()
  await page.getByRole('button', { name: 'Export Week' }).click()
  const weekly = page.getByRole('dialog', { name: 'Weekly report preview' })
  await expect(weekly.getByRole('heading', { name: /, 20\d\d-\d\d-\d\d$/ })).toHaveCount(7)
  await expect(weekly).toContainText('Date range: 2026-12-28 through 2027-01-03 (Monday–Sunday)')
  await expect(weekly).toContainText('Wednesday Accessories — In progress')
  await expect(weekly).toContainText('Thursday Mobility — Planned')
  for (const total of ['Completed workouts: 2', 'Training days: 2', 'Recorded exercises: 5', 'Completed sets: 5']) {
    await expect(weekly.getByText(total, { exact: true })).toBeVisible()
  }
  const weekMarkdown = await verifyExports('training-week-2026-12-28-to-2027-01-03.md')
  expect(weekMarkdown).toContain('## Sunday, 2027-01-03')
  expect(weekMarkdown).toContain(baselineSection)
  expect(weekMarkdown).toContain('6 sets have unverified completion and are excluded from these totals.')
  const recoveredSection = '#### Legacy Dumbbell Curl\n\n- Historical targets unavailable.\n- Set 1: Actual 15 lb × 8\n- Draft prefill (completion unverified) 2: 20 lb × 5'
  expect(dayMarkdown).toContain(recoveredSection)
  expect(weekMarkdown).toContain(recoveredSection)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  await weekly.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('complementary', { name: 'Saved sessions' })
    .getByRole('button', { name: /Open saved workout · legacy-b$/ }).click()
  await expect(page.getByLabel('Legacy Dumbbell Press set 2 pounds')).toHaveValue('25')
  await expect(page.getByLabel('Legacy Dumbbell Press set 2 reps')).toHaveValue('5')
  await page.getByRole('button', { name: 'Review Workout' }).click()
  await confirmAction(page, 'Save session')
  await expect(page.getByText('Saved on this device.', { exact: true })).toBeVisible()
  await page.reload()
  await selectTrainingWeek(page)
  for (const [action, dialog, filename] of [
    ['Export Day', preview, 'training-day-2027-01-03.md'],
    ['Export Week', weekly, 'training-week-2026-12-28-to-2027-01-03.md'],
  ] as const) {
    await page.getByRole('button', { name: action }).click()
    if (action === 'Export Week') await expect(dialog.getByText('Completed sets: 6', { exact: true })).toBeVisible()
    const markdown = await verifyExports(filename)
    expect(markdown).toContain('#### Legacy Dumbbell Press\n\n- Historical targets unavailable.\n- Saved set (completion unverified) 1: 20 lb × 6\n- Set 2: Actual 25 lb × 5')
    expect(markdown).toContain(recoveredSection)
    await dialog.getByRole('button', { name: 'Close' }).click()
  }

  const legacy = page.getByRole('complementary', { name: 'Saved sessions' })
    .getByRole('button', { name: /Open saved workout · legacy-r/ })
  await legacy.click()
  await expect(page.getByLabel('Legacy Dumbbell Row set 1 pounds')).toHaveValue('20')
  await expect(page.getByLabel('Legacy Dumbbell Row set 1 reps')).toHaveValue('6')
  await page.getByRole('button', { name: 'Next Set', exact: true }).click()
  await expect(page.getByLabel('Legacy Dumbbell Row set 2 pounds')).toHaveValue('25')
  await expect(page.getByLabel('Legacy Dumbbell Row set 2 reps')).toHaveValue('5')
  await confirmAction(page, 'Save session')
  await expect(page.getByText('Saved on this device.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Back to plan' }).click()
  for (const [action, dialog, filename] of [
    ['Export Day', preview, 'training-day-2027-01-03.md'],
    ['Export Week', weekly, 'training-week-2026-12-28-to-2027-01-03.md'],
  ] as const) {
    await page.getByRole('button', { name: action }).click()
    await expect(dialog).toContainText('Saved set (completion unverified) 2: 25 lb × 5')
    if (action === 'Export Week') await expect(dialog.getByText('Completed sets: 7', { exact: true })).toBeVisible()
    const markdown = await verifyExports(filename)
    expect(markdown).toContain('#### Legacy Dumbbell Row\n\n- Historical targets unavailable.\n- Set 1: Actual 20 lb × 6\n- Saved set (completion unverified) 2: 25 lb × 5')
    expect(markdown).not.toMatch(/Target (20 lb|25 lb)/)
    await dialog.getByRole('button', { name: 'Close' }).click()
  }

  await legacy.click()
  await expect(page.getByLabel('Legacy Dumbbell Row set 2 pounds')).toHaveValue('25')
  await page.getByRole('button', { name: 'Skip Set', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm Skip Set', exact: true }).click()
  await expect(page.getByLabel('Legacy Hinge set 1 pounds')).toHaveValue('20')
  await expect(page.getByLabel('Legacy Hinge set 1 reps')).toHaveValue('6')
  await page.getByRole('button', { name: 'Review Workout' }).click()
  await confirmAction(page, 'Save session')
  await expect(page.getByText('Saved on this device.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Back to plan' }).click()
  for (const [action, dialog, filename] of [
    ['Export Day', preview, 'training-day-2027-01-03.md'],
    ['Export Week', weekly, 'training-week-2026-12-28-to-2027-01-03.md'],
  ] as const) {
    await page.getByRole('button', { name: action }).click()
    await expect(dialog).toContainText('Target set 1: Bodyweight × 8')
    await expect(dialog).toContainText('Set 1: Actual 20 lb × 6')
    if (action === 'Export Week') await expect(dialog.getByText('Completed sets: 8', { exact: true })).toBeVisible()
    const markdown = await verifyExports(filename)
    expect(markdown).toContain('- Target set 1: Bodyweight × 8\n- Set 1: Actual 20 lb × 6')
    expect(markdown).not.toContain('Target 20 lb × 6')
    await dialog.getByRole('button', { name: 'Close' }).click()
  }
})

test.describe('320px touch viewport', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 720 } })

  test('offline preview retains person scope and offers selected Markdown when clipboard access fails', async ({ trainingWeek: page, context }) => {
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true,
        value: async () => { throw new DOMException('Denied for this test', 'NotAllowedError') },
      })
    })
    await context.setOffline(true)
    const week = page.getByRole('button', { name: 'Export Week' })
    for (const button of [page.getByRole('button', { name: 'Export Day' }), week]) {
      const bounds = await button.boundingBox()
      expect(bounds?.height).toBeGreaterThanOrEqual(44)
      expect(bounds?.width).toBeGreaterThanOrEqual(44)
    }
    await week.tap()
    const dialog = page.getByRole('dialog', { name: 'Weekly report preview' })
    await expect(dialog.getByText('Person: Alex · workouts with this subject label')).toBeVisible()
    await dialog.getByRole('button', { name: 'Copy Report' }).tap()
    await expect(dialog.getByRole('alert')).toContainText('Could not copy automatically.')
    const manual = dialog.getByRole('textbox', { name: 'Markdown to copy manually' })
    await expect(manual).toBeFocused()
    const markdown = await manual.inputValue()
    expect(await manual.evaluate((node: HTMLTextAreaElement) => node.value.slice(node.selectionStart, node.selectionEnd))).toBe(markdown)
    expect(await readDownload(page, 'training-week-2026-12-28-to-2027-01-03.md')).toEqual(Buffer.from(markdown, 'utf8'))
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

    await dialog.getByRole('button', { name: 'Close' }).tap()
    await expect(week).toBeFocused()
    await page.getByLabel('Journal person').selectOption({ label: 'Sam' })
    await page.getByRole('button', { name: 'Export Day' }).tap()
    const day = page.getByRole('dialog', { name: 'Daily report preview' })
    await expect(day).toContainText('Sam-only observation.')
    await expect(day).not.toContainText(/Afternoon workout|Local profile observation|Goblet Squat/)
  })
})

test('the clean-preview worksheet covers the empty day, Sunday workout, journal, exports and narrow layout', async ({ page, context }) => {
  await page.goto(appConfig.basePath)
  await expect(page.getByRole('heading', { name: 'One set at a time.' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Weekly plan', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Export Day' })).toBeEnabled()
  await expect(page.getByLabel('Journal person')).toHaveValue('local')
  await page.getByLabel('Workout date').fill('2027-01-02')
  await page.getByRole('button', { name: 'Export Day' }).click()
  const daily = page.getByRole('dialog', { name: 'Daily report preview' })
  await expect(daily.getByRole('heading', { name: 'Saturday, 2027-01-02' })).toBeVisible()
  await expect(daily).toContainText('No recorded activity.')
  await daily.getByRole('button', { name: 'Close' }).click()

  await page.getByLabel('Workout date').fill(date)
  await page.getByLabel('Workout weekday').selectOption({ label: 'Monday' })
  await page.getByRole('button', { name: 'Import from Google Sheets' }).click()
  await page.getByLabel('Paste Google Sheets cells').fill([
    '.\tDate\tDay\tExercise\tTarget\tActual\tRIR\tMobility\tPain/Notes\tCoach Notes\tMuscle Targets',
    'CURRENT WEEK\t\tMon\tGoblet Squat\t40 lb×8\t\t\t\t\tPause at the bottom.\tquadriceps:high',
  ].join('\n'))
  await page.getByRole('button', { name: 'Preview import' }).click()
  await page.getByLabel('Carry forward Coach Notes').check()
  await page.getByRole('button', { name: 'Review and edit exercises' }).click()
  await page.getByRole('button', { name: 'Confirm import' }).click()
  await page.getByRole('button', { name: 'Start Workout' }).click()
  await page.getByLabel('Goblet Squat set 1 pounds').fill('35')
  await page.getByLabel('Goblet Squat set 1 reps').fill('7')
  await page.getByRole('button', { name: 'Review Workout' }).click()
  await confirmAction(page, 'Finish Workout')
  await page.getByRole('button', { name: 'Back to plan' }).click()
  await page.getByRole('button', { name: 'Add entry' }).click()
  await page.getByLabel('Journal notes').fill('Afternoon workout.\nCafé walk after training.')
  await page.getByRole('combobox', { name: 'Energy', exact: true }).selectOption('4')
  await page.getByRole('button', { name: 'Save entry' }).click()
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('button', { name: 'Export Day' }).click()
  await expect(daily.getByRole('heading', { name: 'Sunday, 2027-01-03' })).toBeVisible()
  await expect(daily).toContainText('Target 40 lb × 8 · Actual 35 lb × 7')
  await daily.getByRole('button', { name: 'Copy Report' }).click()
  await expect(daily.getByText('Report copied.', { exact: true })).toBeVisible()
  const copied = await page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n'))
  expect(copied).toContain('Observations: Afternoon workout.  \n  Café walk after training.')
  expect(copied).toContain('Energy: 4/5 · High')
  await daily.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('button', { name: 'Export Week' }).click()
  const preview = page.getByRole('dialog', { name: 'Weekly report preview' })
  await expect(preview).toContainText('Imported workout · Mon · 2027-01-03 — Completed')
  await expect(preview).toContainText('Date range: 2026-12-28 through 2027-01-03 (Monday–Sunday)')
  await expect(preview).toContainText('Training days: 1')
  await expect(preview).toContainText('Completed workouts: 1')
  await expect(preview).toContainText('Recorded exercises: 1')
  await expect(preview).toContainText('Completed sets: 1')
  await expect(preview).toContainText('Café walk after training.')
  await expect(preview.getByRole('heading', { name: /, 20\d\d-\d\d-\d\d$/ })).toHaveCount(7)
  const download = await readDownload(page, 'training-week-2026-12-28-to-2027-01-03.md')
  expect(download.toString('utf8')).toContain(copied.slice(copied.indexOf('## Sunday')))
  await expect(preview.getByText('Markdown download started.')).toBeVisible()
  await preview.getByRole('button', { name: 'Close' }).click()

  await page.setViewportSize({ width: 320, height: 720 })
  const week = page.getByRole('button', { name: 'Export Week' })
  await expect(page.getByRole('button', { name: 'Export Day' })).toBeVisible()
  await week.click()
  await expect(preview.getByRole('button', { name: 'Copy Report' })).toBeVisible()
  await expect(preview.getByRole('button', { name: 'Download Markdown' })).toBeVisible()
  expect(await preview.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
