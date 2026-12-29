import { expect, test, type Page } from '@playwright/test'
import { appConfig } from '../../config/app.ts'
import { draftKey, startGuidedWorkout } from '../../src/guided-workout.ts'
import type { Plan } from '../../src/workouts.ts'

// Quick entry captures its own trace after setup, starting at the first set.
test.use({ trace: 'off' })

const date = '2026-12-07'
const reviewRows = [
  ['DB row', '25 lb×8 | 30 lb×8'],
  ['Empty station', ''],
  ['Cable row', 'P9×12'],
  ['Side plank', '35 sec per side'],
].map(([name, target]) => ['CURRENT WEEK', date, 'Mon', name, target, '', '', '', '', ''].join('\t')).join('\n')

async function startReviewWorkout(page: Page) {
  await page.clock.setFixedTime(new Date(2026, 11, 7, 12))
  await page.goto(appConfig.basePath)
  await page.getByRole('button', { name: 'Import from Google Sheets' }).click()
  await page.getByLabel('Paste Google Sheets cells').fill(reviewRows)
  await page.getByRole('button', { name: 'Preview import' }).click()
  await page.getByRole('button', { name: 'Review and edit exercises' }).click()
  await page.getByRole('button', { name: 'Confirm import' }).click()
  await expect(page.getByRole('heading', { name: `Imported workout · Mon · ${date}` })).toBeVisible()
  await page.getByRole('button', { name: 'Start Workout' }).click()
  await page.getByLabel('DB row set 1 pounds').fill('27.5')
}

for (const layout of [
  { name: 'desktop keyboard', viewport: { width: 1280, height: 900 }, hasTouch: false },
  { name: '320px touch', viewport: { width: 320, height: 640 }, hasTouch: true },
]) {
  test.describe(layout.name, () => {
    test.use({ viewport: layout.viewport, hasTouch: layout.hasTouch })

    test('Up next preserves the in-progress set and shows a last-set message', async ({ page }, testInfo) => {
      const apiWrites: string[] = []
      await page.route('**/api/v1/**', route => {
        if (route.request().method() !== 'GET') apiWrites.push(route.request().url())
        return route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED' } } })
      })
      await startReviewWorkout(page)

      const runner = page.getByRole('region', { name: 'Current session' })
      const upNext = runner.getByText('Up next', { exact: true })
      const details = upNext.locator('..')
      const upcoming = runner.getByRole('region', { name: 'Upcoming targets' })
      const progress = runner.getByRole('progressbar', { name: 'Sets recorded or skipped' })
      const pounds = runner.getByLabel('DB row set 1 pounds')
      const reps = runner.getByLabel('DB row set 1 reps')
      const next = runner.getByRole('button', { name: 'Next Set' })
      const location = page.url()
      const storedDraft = () => page.evaluate(key => localStorage.getItem(key), draftKey)
      const draftBefore = await storedDraft()
      expect(draftBefore).toContain('27.5')

      const capture = async (caption: string) => {
        if (!layout.hasTouch) await testInfo.attach(caption, { body: await runner.screenshot(), contentType: 'image/png' })
      }
      const confirmCurrentSet = async () => {
        await expect(runner.getByRole('heading', { name: 'DB row', exact: true })).toBeVisible()
        await expect(runner.getByText('Exercise 1 of 3')).toBeVisible()
        await expect(runner.getByText('Set 1 of 2')).toBeVisible()
        await expect(progress).toHaveAttribute('value', '0')
        await expect(progress).toHaveAttribute('max', '4')
        await expect(pounds).toHaveValue('27.5')
        // A fresh dated weight set now keeps the untouched planned repetitions alongside the edit.
        await expect(reps).toHaveValue('8')
        await expect(next).toBeEnabled()
        await expect(page).toHaveURL(location)
        expect(await storedDraft()).toBe(draftBefore)
        expect(apiWrites).toEqual([])
      }

      await expect(details).toHaveJSProperty('open', false)
      await expect(upcoming).toBeHidden()
      if (!layout.hasTouch) {
        await reps.focus()
        await page.keyboard.press('Tab')
        await expect(next).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(upNext).toBeFocused()
      }
      expect((await upNext.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await confirmCurrentSet()
      await capture('Before · Up next focused, set 1 partially edited')

      if (layout.hasTouch) await upNext.tap()
      else await page.keyboard.press('Enter')
      await expect(upcoming).toBeVisible()
      await expect(upcoming.getByRole('heading')).toHaveText(['DB rowThis exercise', 'Cable rowExercise 2', 'Side plankExercise 3'])
      await expect(upcoming.getByRole('definition')).toHaveText(['30 lb × 8', 'P9 × 12', '35 sec per side'])
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await confirmCurrentSet()
      await capture('Open · Set 2, Cable row and Side plank targets')

      if (layout.hasTouch) await upNext.tap()
      else {
        await expect(upNext).toBeFocused()
        await page.keyboard.press('Space')
        await expect(upNext).toBeFocused()
      }
      await expect(details).toHaveJSProperty('open', false)
      await expect(upcoming).toBeHidden()
      await confirmCurrentSet()
      await capture('Closed · Same set, zero progress, 27.5 lb draft')

      await page.reload()
      await expect(page.getByText('Recovered draft on this device.')).toBeVisible()
      await confirmCurrentSet()
      if (!layout.hasTouch) {
        await upNext.focus()
        await page.keyboard.press('Shift+Tab')
        await expect(next).toBeFocused()
      }
      await next.click()
      await expect(runner.getByText('Set 2 of 2')).toBeVisible()
      await expect(progress).toHaveAttribute('value', '1')
      for (const name of ['Cable row', 'Side plank']) {
        await runner.getByRole('button', { name: 'Skip Exercise', exact: true }).click()
        await runner.getByRole('button', { name: 'Confirm Skip Exercise' }).click()
        await expect(runner.getByRole('heading', { name, exact: true })).toBeVisible()
      }
      await expect(details).toHaveJSProperty('open', false)
      if (layout.hasTouch) await upNext.tap()
      else await upNext.press('Enter')
      await expect(runner.getByText('No upcoming sets.', { exact: true })).toBeVisible()
      await expect(runner.getByText('Set 1 of 1')).toBeVisible()
      await expect(progress).toHaveAttribute('value', '3')
      await expect(runner.getByRole('button', { name: 'Review Workout' })).toBeEnabled()
      await capture('Last set · No upcoming sets, Review Workout still available')
      expect(apiWrites).toEqual([])
    })
  })

  test.describe(`${layout.name} quick entry recording`, () => {
    test.use({ viewport: layout.viewport, hasTouch: layout.hasTouch })

    test('dated actuals remain suggestions until confirmed and reopen as distinct results', async ({ page, context }, testInfo) => {
      await page.route('**/api/v1/**', route =>
        route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED' } } }))
      await page.clock.setFixedTime(new Date(2026, 11, 7, 12))
      await page.goto(appConfig.basePath)
      await page.getByRole('button', { name: 'Import from Google Sheets' }).click()
      const rows = [
        ['DB row', '25 lb×8 | 30 lb×6'],
        ['Cable row', 'P9×12'],
      ].map(([name, target]) => ['CURRENT WEEK', date, 'Mon', name, target, '', '', '', '', ''].join('\t')).join('\n')
      await page.getByLabel('Paste Google Sheets cells').fill(rows)
      await page.getByRole('button', { name: 'Preview import' }).click()
      await page.getByRole('button', { name: 'Review and edit exercises' }).click()
      await page.getByRole('button', { name: 'Confirm import' }).click()
      await page.getByRole('button', { name: 'Start Workout' }).click()

      const runner = page.getByRole('region', { name: 'Current session' })
      const progress = runner.getByRole('progressbar', { name: 'Sets recorded or skipped' })
      const draft = () => page.evaluate(key => localStorage.getItem(key), draftKey)
      await context.tracing.start({ screenshots: true, snapshots: true })
      try {
        await test.step('Before · planned values and zero progress', async () => {
          await expect(runner.getByText('25 lb × 8')).toBeVisible()
          await expect(runner.getByText(/Suggested from the plan/)).toBeVisible()
          await expect(runner.getByLabel('DB row set 1 pounds')).toHaveValue('25')
          await expect(runner.getByLabel('DB row set 1 reps')).toHaveValue('8')
          await expect(progress).toHaveAttribute('value', '0')
        })
        await test.step('Confirm once, correct the next set and peek', async () => {
          await runner.getByRole('button', { name: 'Next Set' }).click()
          await expect(progress).toHaveAttribute('value', '1')
          const pounds = runner.getByLabel('DB row set 2 pounds')
          const reps = runner.getByLabel('DB row set 2 reps')
          await expect(pounds).toHaveValue('30')
          await expect(reps).toHaveValue('6')
          await pounds.fill('32.5')
          await reps.fill('7')
          const before = await draft()
          const peek = runner.getByText('Up next', { exact: true })
          if (layout.hasTouch) await peek.tap()
          else await peek.press('Enter')
          const upcoming = runner.getByRole('region', { name: 'Upcoming targets' })
          await expect(upcoming.getByText('P9 × 12')).toBeVisible()
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
          if (layout.hasTouch) await peek.tap()
          else await peek.press('Enter')
          await expect(upcoming).toBeHidden()
          await expect(pounds).toHaveValue('32.5')
          await expect(reps).toHaveValue('7')
          await expect(progress).toHaveAttribute('value', '1')
          expect(await draft()).toBe(before)
          await runner.getByRole('button', { name: 'Next Exercise' }).click()
          await expect(progress).toHaveAttribute('value', '2')
        })
        await test.step('After · reopen the completed workout with both results', async () => {
          await runner.getByRole('button', { name: 'Skip Set', exact: true }).click()
          await runner.getByRole('button', { name: 'Confirm Skip Set' }).click()
          await runner.getByRole('button', { name: 'Finish Workout' }).click()
          await page.getByRole('dialog', { name: 'Finish and save this workout?' }).getByRole('button', { name: 'OK' }).click()
          await expect(page.getByText('Saved and completed on this device.')).toBeVisible()
          await page.reload()
          await page.getByRole('button', { name: /2026-12-07.*completed/ }).click()
          const summary = runner.getByRole('region', { name: 'Workout finished' })
          await expect(summary.getByRole('listitem')).toHaveText([
            /Set 1.*25 lb × 8.*Planned 25 lb × 8/,
            /Set 2.*32\.5 lb × 7.*Planned 30 lb × 6/,
            /Set 1.*Skipped.*Planned P9 × 12/,
          ])
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        })
      } finally {
        const recording = testInfo.outputPath('guided-actuals-trace.zip')
        await context.tracing.stop({ path: recording })
        await testInfo.attach('Guided actuals recording', { path: recording, contentType: 'application/zip' })
      }
    })
  })
}

test('a long Up next list fits 320 px and scrolls by keyboard to the final repeated exercise', async ({ page }) => {
  await page.route('**/api/v1/auth/session', route =>
    route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED' } } }))
  await page.setViewportSize({ width: 320, height: 640 })
  const plan: Plan = { id: 'long-list', name: 'Long list fixture', version: 1, weekday: 1, demo: true, exercises: [
    { id: 'first', name: 'DB row', sets: [{ kind: 'weight', pounds: 25, reps: 8 }] },
    { id: 'long', name: 'LongExerciseName'.repeat(8), sets: [], prescription: [
      { kind: 'freeform', value: 'LongUnbrokenTarget'.repeat(9) },
      ...Array.from({ length: 30 }, (_, index) => ({ kind: 'band' as const, resistance: 'Light', reps: index + 1 })),
    ] },
    { id: 'last', name: 'DB row', sets: [{ kind: 'weight', pounds: 35, reps: 8 }] },
  ] }
  const session = startGuidedWorkout(plan, date)
  await page.addInitScript(({ key, draft }) => localStorage.setItem(key, draft), {
    key: draftKey, draft: JSON.stringify({ session, fields: { pounds: '27.5' } }),
  })
  await page.goto(appConfig.basePath)
  const upNext = page.getByText('Up next', { exact: true })
  const upcoming = page.getByRole('region', { name: 'Upcoming targets' })
  await upNext.press('Enter')
  await expect(upcoming.getByRole('definition')).toHaveCount(32)
  expect(await upcoming.evaluate(element => element.scrollHeight > element.clientHeight && element.scrollWidth === element.clientWidth)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.keyboard.press('Tab')
  await expect(upcoming).toBeFocused()
  await page.keyboard.press('End')
  await expect(upcoming.getByText('35 lb × 8', { exact: true })).toBeInViewport()
  await page.keyboard.press('Shift+Tab')
  await expect(upNext).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(upcoming).toBeHidden()
  await expect(page.getByLabel('DB row set 1 pounds')).toHaveValue('27.5')
})
