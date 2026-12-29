import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { confirmAction } from '../support/confirmation.ts'

for (const weekly of [false, true]) {
  const width = weekly ? 320 : 1280
  test.describe(`Leg prescriptions at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: weekly, isMobile: weekly })
    test(`imports a ${weekly ? 'week' : 'day'} and confirms separate suggested values`, async ({ page }, info) => {
      const sheet = await readFile('tests/fixtures/leg-prescriptions.tsv', 'utf8')
      const action = (name: string) => page.getByRole('button', { name, exact: true })
      const runner = page.getByRole('region', { name: 'Current session' })
      const progress = runner.getByRole('progressbar')
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
      await page.route('**/api/v1/auth/session', route =>
        route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED' } } }))
      await page.goto('./')
      await expect(action('Import from Google Sheets')).toBeEnabled()
      await page.getByLabel('Workout date').fill('2031-04-07')
      await action('Import from Google Sheets').click()
      await page.getByLabel('Paste Google Sheets cells').fill(weekly ? sheet : sheet.split(/\r?\n/).slice(0, 2).join('\n'))
      await action('Preview import').click()
      if (weekly) {
        const warning = page.getByText(/Check Circuit, set 2/)
        await expect(warning).toBeVisible()
        await expect(warning).toContainText('21 lb x 10')
        expect(await fits()).toBe(true)
        await warning.locator('..').screenshot({ path: info.outputPath('freeform-notice.png') })
      } else {
        await expect(page.getByText(/single text box/)).toHaveCount(0)
      }
      await action('Review and edit exercises').click()
      if (weekly) {
        const types = page.locator('select[aria-label$="target type"]')
        await expect(types).toHaveCount(15)
        expect(await types.evaluateAll(nodes => nodes.map(node => (node as HTMLSelectElement).value))).toEqual([
          ...Array(10).fill('weight'), 'machine', 'machine', 'freeform', 'freeform', 'freeform',
        ])
        await expect(page.getByLabel('Lunge set 2 pounds')).toHaveValue('21.5')
        await expect(page.getByLabel('Leg extension set 1 reps per side')).toHaveValue('12')
        await expect(page.getByLabel('Circuit set 1 performance')).toHaveValue('3x8')
        await expect(page.getByLabel('Circuit set 2 performance')).toHaveValue('21 lb x ten')
        await expect(page.getByLabel('Circuit set 3 performance')).toHaveValue('Easy pace')
        await expect(page.getByLabel('Exercise Instructions for Circuit')).toHaveValue('Use 21 lb x 10 as a guide only.')
      }
      await action(weekly ? 'Confirm week import' : 'Confirm import').click()
      await page.getByText('Exercise instructions for Goblet squat').click()
      await expect(page.getByText('Keep your whole foot planted.')).toBeVisible()
      await action('Start Workout').click()
      const pounds = runner.getByLabel('Goblet squat set 1 pounds')
      const reps = runner.getByLabel('Goblet squat set 1 reps')
      await expect(pounds).toHaveAttribute('inputmode', 'decimal')
      await expect(reps).toHaveAttribute('inputmode', 'numeric')
      await expect(pounds).toHaveValue('21')
      await expect(reps).toHaveValue('10')
      await expect(runner.getByLabel('Goblet squat set 1 performance')).toHaveCount(0)
      await expect(runner.getByText(/Suggested from the plan/)).toBeVisible()
      await expect(progress).toHaveAttribute('value', '0')
      expect(await fits()).toBe(true)
      await runner.screenshot({ path: info.outputPath(`leg-${width}.png`) })
      const peek = runner.getByText('Up next', { exact: true })
      await peek.click()
      await expect(runner.getByRole('definition')).toHaveText(['21 lb × 10', '25 lb × 8'])
      await peek.click()
      await confirmAction(page, 'Save session')
      await expect(page.getByText('Saved on this device.')).toBeVisible()
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('workout-storage', { detail: { type: 'refresh' } })))
      await expect(progress).toHaveAttribute('value', '0')
      await expect(pounds).toHaveValue('21')
      await expect(reps).toHaveValue('10')
      await action('Next Set').click()
      const second = runner.getByLabel('Goblet squat set 2 pounds')
      await expect(second).toHaveValue('25')
      await expect(runner.getByLabel('Goblet squat set 2 reps')).toHaveValue('8')
      await second.fill('26.5')
      await page.reload()
      await expect(second).toHaveValue('26.5')
      await expect(progress).toHaveAttribute('value', '1')
      await action('Review Workout').click()
      await confirmAction(page, 'Finish Workout')
      await expect(page.getByText('Saved and completed on this device.')).toBeVisible()
      await expect(runner.getByRole('listitem')).toHaveText([/21 lb × 10.*Planned 21 lb × 10/, /26\.5 lb × 8.*Planned 25 lb × 8/])
    })
  })
}
