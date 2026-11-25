import { expect, test } from '@playwright/test'
import { appConfig } from '../../config/app.ts'

const colors = {
  None: 'rgb(163, 163, 163)',
  Low: 'rgb(242, 208, 79)',
  Medium: 'rgb(243, 146, 66)',
  High: 'rgb(224, 94, 89)',
}

test('region intensities and the color legend agree across views', async ({ page }) => {
  await page.goto(appConfig.basePath)
  const summary = page.locator('summary').filter({ hasText: /^Muscle Heatmap$/ })
  const heatmap = page.locator('details').filter({ has: summary })
  const picker = heatmap.getByRole('group', { name: 'Muscle regions' })
  const views = heatmap.getByRole('group', { name: 'Muscle diagram view' })
  const front = heatmap.getByRole('figure', { name: 'Front muscle diagram' })
  const back = heatmap.getByRole('figure', { name: 'Back muscle diagram' })
  const frontRegions = front.locator('[data-muscle-region]')
  const backRegions = back.locator('[data-muscle-region]')
  const regionIds = (regions: typeof frontRegions) => regions.evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-muscle-region')))

  await expect(summary).toBeVisible()
  await expect(picker).toBeHidden()
  await summary.click()
  await expect(views.getByRole('button', { name: 'Front' })).toHaveAttribute('aria-pressed', 'true')
  await expect(back).toBeHidden()
  await expect(front.locator('figcaption')).toHaveText('Chest · None')
  const frontBounds = (await front.boundingBox())!
  expect((await picker.boundingBox())!.x).toBeGreaterThan(frontBounds.x + frontBounds.width)
  expect(await regionIds(frontRegions)).toEqual(['chest', 'shoulders', 'arms', 'abdominals', 'quadriceps'])
  await expect(picker.getByRole('button', { name: /None$/ })).toHaveCount(5)

  for (const [level, fill] of Object.entries(colors)) {
    const choice = heatmap.locator('label').filter({ hasText: level })
    await expect(choice).toBeVisible()
    await expect(choice.locator('.muscle-intensity-swatch')).toHaveCSS('background-color', fill)
  }

  const chest = front.locator('[data-muscle-region="chest"] path')
  const frontShoulder = front.locator('[data-muscle-region="shoulders"] path').last()
  await expect(chest.first()).toHaveCSS('fill', colors.None)
  await frontShoulder.click()
  await expect(picker.getByRole('button', { name: 'Shoulders Low' })).toHaveAttribute('aria-pressed', 'true')
  const shoulderIntensity = heatmap.getByRole('group', { name: 'Shoulders intensity' })
  await expect(shoulderIntensity.getByRole('radio', { name: 'Low' })).toBeChecked()
  await expect(frontShoulder).toHaveCSS('fill', colors.Low)
  await expect(frontShoulder).toHaveCSS('stroke-dasharray', '4px, 2px')
  await expect(frontShoulder).toHaveCSS('stroke-width', '2.8px')
  await expect(front.locator('figcaption')).toHaveText('Shoulders · Low')

  await picker.getByRole('button', { name: 'Chest None' }).click()
  const chestIntensity = heatmap.getByRole('group', { name: 'Chest intensity' })
  await expect(chestIntensity.getByRole('radio', { name: 'None' })).toBeChecked()
  await chestIntensity.getByRole('radio', { name: 'High' }).check()
  await expect(chest.first()).toHaveCSS('fill', colors.High)
  await expect(chest.last()).toHaveCSS('fill', colors.High)
  await expect(frontShoulder).toHaveCSS('fill', colors.Low)
  await expect(frontShoulder).toHaveCSS('stroke-dasharray', 'none')

  await views.getByRole('button', { name: 'Back' }).click()
  await expect(front).toBeHidden()
  expect(await regionIds(backRegions)).toEqual(['shoulders', 'arms', 'upper-back', 'lower-back', 'glutes', 'hamstrings', 'calves'])
  const backShoulder = back.locator('[data-muscle-region="shoulders"] path').first()
  await expect(backShoulder).toHaveCSS('fill', colors.Low)
  await expect(shoulderIntensity.getByRole('radio', { name: 'Low' })).toBeChecked()
  await expect(back.locator('figcaption')).toHaveText('Shoulders · Low')
  await backShoulder.click()
  await expect(shoulderIntensity.getByRole('radio', { name: 'Medium' })).toBeChecked()
  await expect(backShoulder).toHaveCSS('fill', colors.Medium)

  const glute = back.locator('[data-muscle-region="glutes"] path').first()
  await glute.click()
  await heatmap.getByRole('group', { name: 'Glutes intensity' }).getByRole('radio', { name: 'Medium' }).check()
  await expect(glute).toHaveCSS('fill', colors.Medium)
  await expect(picker.getByRole('button', { name: 'Glutes Medium' })).toHaveAttribute('aria-pressed', 'true')
  await expect(backShoulder).toHaveCSS('fill', colors.Medium)

  await views.getByRole('button', { name: 'Front' }).click()
  await expect(chest.first()).toHaveCSS('fill', colors.High)
  await expect(chestIntensity.getByRole('radio', { name: 'High' })).toBeChecked()
  await chestIntensity.getByRole('radio', { name: 'None' }).check()
  await expect(chest.first()).toHaveCSS('fill', colors.None)
  await expect(frontShoulder).toHaveCSS('fill', colors.Medium)

  await views.getByRole('button', { name: 'Back' }).click()
  await expect(glute).toHaveCSS('fill', colors.Medium)
  await expect(backShoulder).toHaveCSS('fill', colors.Medium)
})

test('clearing resets both views and reloading discards temporary intensities', async ({ page }) => {
  await page.goto(appConfig.basePath)
  const summary = page.locator('summary').filter({ hasText: /^Muscle Heatmap$/ })
  const heatmap = page.locator('details').filter({ has: summary })
  const picker = heatmap.getByRole('group', { name: 'Muscle regions' })

  await summary.click()
  await heatmap.getByRole('radio', { name: 'High' }).check()
  await summary.click()
  await expect(picker).toBeHidden()
  await summary.click()
  await expect(picker.getByRole('button', { name: 'Chest High' })).toBeVisible()

  await heatmap.getByRole('button', { name: 'Back' }).click()
  await picker.getByRole('button', { name: 'Glutes None' }).click()
  await heatmap.getByRole('radio', { name: 'Medium' }).check()
  await heatmap.getByRole('button', { name: 'Clear all intensities' }).click()
  await expect(heatmap.getByRole('radio', { name: 'None' })).toBeChecked()
  await expect(heatmap.locator('figcaption')).toHaveText('Glutes · None')
  await expect(picker.getByRole('button', { name: /None$/ })).toHaveCount(7)
  await expect(heatmap.locator('svg [data-intensity="none"]')).toHaveCount(7)

  await heatmap.getByRole('button', { name: 'Front' }).click()
  await expect(picker.getByRole('button', { name: /None$/ })).toHaveCount(5)
  await expect(heatmap.locator('svg [data-intensity="none"]')).toHaveCount(5)
  await heatmap.getByRole('radio', { name: 'Low' }).check()

  await page.reload()
  await summary.click()
  await expect(heatmap.getByRole('radio', { name: 'None' })).toBeChecked()
  await expect(heatmap.locator('svg [data-intensity="none"]')).toHaveCount(5)
})

test('the intensity controls fit a narrow dark-mode screen and work by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto(appConfig.basePath)
  await page.getByLabel('Appearance').selectOption('dark')
  const summary = page.locator('summary').filter({ hasText: /^Muscle Heatmap$/ })
  await summary.focus()
  await page.keyboard.press('Enter')

  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Front', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  const back = page.getByRole('button', { name: 'Back', exact: true })
  await expect(back).toBeFocused()
  await expect(back).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Space')
  await expect(back).toHaveAttribute('aria-pressed', 'true')

  const picker = page.getByRole('group', { name: 'Muscle regions' })
  await page.keyboard.press('Tab')
  await expect(picker.getByRole('button', { name: 'Shoulders None' })).toBeFocused()
  await page.keyboard.press('Tab')
  const arms = picker.getByRole('button', { name: 'Arms None' })
  await expect(arms).toBeFocused()
  await page.keyboard.press('Space')
  await expect(arms).toHaveAttribute('aria-pressed', 'true')

  const intensity = page.getByRole('group', { name: 'Arms intensity' })
  for (let index = 0; index < 6; index++) await page.keyboard.press('Tab')
  await expect(intensity.getByRole('radio', { name: 'None' })).toBeFocused()
  await page.keyboard.press('ArrowRight')
  const low = intensity.getByRole('radio', { name: 'Low' })
  await expect(low).toBeFocused()
  await expect(low).toBeChecked()
  await expect(intensity.locator('label').filter({ has: page.getByRole('radio', { name: 'Low' }) })).toHaveCSS('outline-style', 'solid')
  await expect(page.locator('[data-muscle-region="arms"] path').first()).toHaveCSS('fill', colors.Low)
  await expect(page.locator('figcaption')).toHaveText('Arms · Low')

  await page.keyboard.press('Tab')
  const clear = page.getByRole('button', { name: 'Clear all intensities' })
  await expect(clear).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(intensity.getByRole('radio', { name: 'None' })).toBeChecked()
  await expect(page.locator('figcaption')).toHaveText('Arms · None')

  await summary.focus()
  await page.keyboard.press('Space')
  await expect(picker).toBeHidden()
  await expect(summary).toBeFocused()
})

test.describe('mobile touch controls', () => {
  test.use({ viewport: { width: 320, height: 720 }, hasTouch: true })

  test('repeated diagram taps cycle intensity and stay in sync with exact controls', async ({ page }) => {
    await page.goto(appConfig.basePath)
    const summary = page.locator('summary').filter({ hasText: /^Muscle Heatmap$/ })
    const heatmap = page.locator('details').filter({ has: summary })
    await summary.tap()

    const chest = heatmap.locator('[data-muscle-region="chest"] path').first()
    const shoulder = heatmap.locator('[data-muscle-region="shoulders"] path').first()
    const intensity = heatmap.getByRole('group', { name: 'Shoulders intensity' })
    await chest.tap()
    await expect(chest).toHaveCSS('fill', colors.Low)
    await expect(shoulder).toHaveCSS('fill', colors.None)

    for (const level of ['Low', 'Medium', 'High', 'None'] as const) {
      await shoulder.tap()
      await expect(shoulder).toHaveCSS('fill', colors[level])
      await expect(shoulder).toHaveCSS('stroke-dasharray', '4px, 2px')
      await expect(heatmap.locator('figcaption')).toHaveText(`Shoulders · ${level}`)
      await expect(intensity.getByRole('radio', { name: level })).toBeChecked()
      await expect(heatmap.getByRole('button', { name: `Shoulders ${level}`, pressed: true })).toBeVisible()
      await expect(chest).toHaveCSS('fill', colors.Low)
    }

    await intensity.getByText('Medium', { exact: true }).tap()
    await expect(shoulder).toHaveCSS('fill', colors.Medium)
    await shoulder.tap()
    await expect(intensity.getByRole('radio', { name: 'High' })).toBeChecked()
    await expect(heatmap.locator('figcaption')).toHaveText('Shoulders · High')
  })

  test('targets fit the viewport and dark mode keeps the selected region and level readable', async ({ page }) => {
    await page.goto(appConfig.basePath)
    await page.getByLabel('Appearance').selectOption('dark')
    const summary = page.locator('summary').filter({ hasText: /^Muscle Heatmap$/ })
    const heatmap = page.locator('details').filter({ has: summary })
    const collapsedHeight = (await heatmap.boundingBox())!.height
    expect(collapsedHeight).toBeLessThanOrEqual(50)

    await summary.tap()
    await heatmap.getByRole('button', { name: 'Back' }).tap()
    await heatmap.getByRole('button', { name: 'Hamstrings None' }).tap()
    const high = heatmap.getByRole('radio', { name: 'High' })
    const highLabel = heatmap.locator('label').filter({ has: page.getByRole('radio', { name: 'High' }) })
    await highLabel.tap()
    await expect(high).toBeChecked()
    await expect(heatmap.locator('figcaption')).toHaveText('Hamstrings · High')
    const selectedRegion = heatmap.getByRole('button', { name: 'Hamstrings High', pressed: true })
    await expect(selectedRegion).toBeVisible()

    const targets = await heatmap.locator('summary, button, label').evaluateAll(elements =>
      elements.map(element => {
        const { left, right, width, height } = element.getBoundingClientRect()
        return { left, right, width, height }
      }))
    for (const { left, right, width, height } of targets) {
      expect(width).toBeGreaterThanOrEqual(44)
      expect(height).toBeGreaterThanOrEqual(44)
      expect(left).toBeGreaterThanOrEqual(0)
      expect(right).toBeLessThanOrEqual(320)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)

    const contrast = (first: string, second: string) => {
      const luminance = (color: string) => color.match(/\d+/g)!.slice(0, 3)
        .map(value => Number(value) / 255)
        .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
        .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0)
      const colors = [luminance(first), luminance(second)]
      return (Math.max(...colors) + 0.05) / (Math.min(...colors) + 0.05)
    }
    for (const control of [highLabel, selectedRegion]) {
      const { text, background } = await control.evaluate(element => {
        const { color, backgroundColor } = getComputedStyle(element)
        return { text: color, background: backgroundColor }
      })
      expect(contrast(text, background)).toBeGreaterThanOrEqual(4.5)
    }
    const activeShape = heatmap.locator('[data-muscle-region="hamstrings"] path').first()
    const fill = await activeShape.evaluate(element => getComputedStyle(element).fill)
    const body = await heatmap.locator('.muscle-body').evaluate(element => getComputedStyle(element).fill)
    expect(contrast(fill, body)).toBeGreaterThanOrEqual(3)
  })
})
