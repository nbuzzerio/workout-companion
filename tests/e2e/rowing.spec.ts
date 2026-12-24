import { expect, test, type Locator, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { appConfig } from '../../config/app.ts'
import { createSession, demoPlan } from '../../src/workouts.ts'

test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

test('native touch and held keys count once and return to the same empty workout date', async ({ page }) => {
  await page.clock.install()
  await page.goto(appConfig.basePath)
  const date = page.getByLabel('Workout date')
  await date.fill('2026-12-21')
  const open = page.getByRole('button', { name: 'Rowing', exact: true })
  await open.click()

  const rowing = page.getByRole('main', { name: 'Rowing' })
  const stroke = rowing.getByRole('button', { name: 'Stroke', exact: true })
  const count = rowing.getByText('Stroke count').locator('xpath=following-sibling::dd')
  await expect(rowing.getByRole('heading', { name: 'Rowing' })).toBeFocused()
  await expect(rowing.getByText('Simulation', { exact: true })).toBeVisible()
  await stroke.tap()
  await expect(count).toHaveText('1')
  await expect(rowing.getByText('Needs two strokes')).toBeVisible()

  await page.clock.runFor(1000)
  await stroke.focus()
  await page.keyboard.down('Space')
  await page.keyboard.down('Space')
  await page.keyboard.down('Space')
  await page.keyboard.up('Space')
  await expect(count).toHaveText('2')
  await expect(rowing.getByText('strokes/min')).toBeVisible()
  await page.keyboard.press('Shift+Space')
  await expect(count).toHaveText('2')

  const pause = rowing.getByRole('button', { name: 'Pause', exact: true })
  await pause.press('Space')
  await expect(rowing.getByRole('status')).toHaveText('Paused')
  await expect(stroke).toBeDisabled()
  await expect(count).toHaveText('2')
  await rowing.getByRole('button', { name: 'Reset' }).click()
  await expect(count).toHaveText('0')
  await stroke.focus()
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect(count).toHaveText('1')
  await rowing.getByRole('button', { name: 'Back to Workout' }).click()
  await expect(open).toBeFocused()
  await expect(date).toHaveValue('2026-12-21')
  await expect(page.getByRole('complementary', { name: 'Saved sessions' })).toContainText('No saved sessions for this date.')
})

test('the lake moves with the sample, freezes after coasting, and resumes with Space', async ({ page }) => {
  await page.clock.install()
  await page.goto(appConfig.basePath)
  await page.getByRole('button', { name: 'Rowing', exact: true }).click()
  const rowing = page.getByRole('main', { name: 'Rowing' })
  const lake = rowing.getByRole('img', { name: 'Scenic lake' })
  const pixels = () => lake.evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL())
  const idle = await pixels()

  await rowing.getByRole('button', { name: 'Play sample' }).click()
  await expect(rowing.getByRole('status')).toHaveText('Sample active · Rowing')
  await page.clock.runFor(800)
  expect(await pixels()).not.toBe(idle)
  await page.clock.runFor(22_000)
  await expect(rowing.getByText('Stroke count').locator('xpath=following-sibling::dd')).toHaveText('9')
  await expect(rowing.getByRole('status')).toHaveText('Sample active · Coasting')
  await page.clock.runFor(4000)
  await expect(rowing.getByRole('status')).toHaveText('Scenery stopped')
  const stopped = await pixels()
  await page.clock.runFor(800)
  expect(await pixels()).toBe(stopped)

  await page.keyboard.press('Space')
  await expect(rowing.getByText('Stroke count').locator('xpath=following-sibling::dd')).toHaveText('10')
  await page.clock.runFor(800)
  expect(await pixels()).not.toBe(stopped)
  await rowing.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect(rowing.getByText('Scenery speed').locator('xpath=following-sibling::dd')).toHaveText('0.00×')
  const paused = await pixels()
  await page.clock.runFor(800)
  expect(await pixels()).toBe(paused)

  await rowing.getByText('Motion settings', { exact: true }).click()
  const cadence = rowing.getByRole('slider', { name: 'Cadence at 1×' })
  const coast = rowing.getByRole('slider', { name: 'Coast duration' })
  await cadence.press('End')
  await coast.press('Home')
  await expect(cadence).toHaveValue('32')
  await expect(coast).toHaveValue('1.5')
  await rowing.getByRole('button', { name: 'Restore motion defaults' }).click()
  await expect(cadence).toHaveValue('20')
  await expect(coast).toHaveValue('3')
})

async function generateLocalClip(page: Page) {
  // Use Chromium's VP8 encoder to make an original low-resolution forward-motion clip.
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 240
    canvas.height = 136
    const graphics = canvas.getContext('2d')!
    const stream = canvas.captureStream(12)
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 90_000 })
    const chunks: Blob[] = []
    recorder.addEventListener('dataavailable', event => chunks.push(event.data))
    const done = new Promise<void>((resolve, reject) => {
      recorder.addEventListener('stop', () => resolve(), { once: true })
      recorder.addEventListener('error', () => reject(new Error('Synthetic clip recording failed')), { once: true })
    })
    const start = performance.now()
    function draw() {
      const seconds = (performance.now() - start) / 1000
      graphics.fillStyle = '#9ad8e5'
      graphics.fillRect(0, 0, 240, 46)
      graphics.fillStyle = '#317b86'
      graphics.fillRect(0, 46, 240, 90)
      graphics.fillStyle = '#305242'
      graphics.beginPath()
      graphics.moveTo(0, 23)
      graphics.lineTo(104, 49)
      graphics.lineTo(0, 108)
      graphics.moveTo(240, 23)
      graphics.lineTo(136, 49)
      graphics.lineTo(240, 108)
      graphics.fill()
      for (let i = 0; i < 9; i++) {
        const depth = ((i / 9 + seconds / 4) % 1) ** 2
        const half = 2 + depth * 40
        graphics.fillStyle = '#d7f6f1'
        graphics.fillRect(120 - half, 49 + depth * 85, 2 * half, 1 + depth * 2)
      }
    }
    draw()
    recorder.start()
    const frames = window.setInterval(draw, 1000 / 12)
    try {
      await new Promise(resolve => window.setTimeout(resolve, 9000))
      recorder.stop()
      await done
    } finally {
      window.clearInterval(frames)
      stream.getTracks().forEach(track => track.stop())
    }
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()))
  })
  return { name: 'rowing-forward.webm', mimeType: 'video/webm', buffer: Buffer.from(bytes) }
}

function readWorkoutData(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('workout-companion')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const rows = await Promise.all(['plans', 'sessions', 'journals', 'syncOutbox'].map(store => new Promise<unknown[]>((resolve, reject) => {
        const request = db.transaction(store).objectStore(store).getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })))
      return { rows, local: { ...localStorage }, session: { ...sessionStorage } }
    } finally {
      db.close()
    }
  })
}

function mediaTime(video: Locator) {
  return video.evaluate(node => (node as HTMLVideoElement).currentTime)
}

async function expectStill(video: Locator) {
  const times = await video.evaluate(async node => {
    const media = node as HTMLVideoElement
    const start = media.currentTime
    await new Promise(resolve => window.setTimeout(resolve, 350))
    return { start, end: media.currentTime, paused: media.paused }
  })
  expect(times.paused).toBe(true)
  expect(times.end).toBe(times.start)
  return times.end
}

test('local Chromium video coasts, pauses, resumes, previews and recovers without writing workout data', async ({ page }, testInfo) => {
  test.setTimeout(60_000)
  const session = createSession(demoPlan, '2026-12-21')
  session.demo = false
  session.status = 'completed'
  session.exercises[0].sets[0] = { kind: 'weight', pounds: 77.5, reps: 5 }
  await page.addInitScript(({ plan, record }) => {
    const request = indexedDB.open('workout-companion', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('plans', { keyPath: 'id' }).add(plan)
      request.result.createObjectStore('sessions', { keyPath: 'id' }).add(record)
    }
    request.onsuccess = () => request.result.close()
  }, { plan: demoPlan, record: session })
  await page.goto(appConfig.basePath)
  const date = page.getByLabel('Workout date')
  await date.fill(session.date)
  const history = page.getByRole('button', { name: /2026-12-21.*completed/ })
  const open = page.getByRole('button', { name: 'Rowing', exact: true })
  await expect(history).toBeVisible()
  await expect(open).toBeEnabled()
  const before = await readWorkoutData(page)
  const writes: string[] = []
  page.on('request', request => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) writes.push(request.method())
  })
  const clip = await generateLocalClip(page)
  expect(clip.buffer.length).toBeLessThan(250_000)
  const clipPath = testInfo.outputPath(clip.name)
  await writeFile(clipPath, clip.buffer)
  await testInfo.attach(clip.name, { path: clipPath, contentType: clip.mimeType })
  const pageErrors: Error[] = []
  page.on('pageerror', error => pageErrors.push(error))

  await open.click()
  const row = page.getByRole('main', { name: 'Rowing' })
  const title = row.getByRole('heading', { name: 'Rowing' })
  const video = row.locator('video')
  const count = row.getByText('Stroke count').locator('xpath=following-sibling::dd')
  const stroke = row.getByRole('button', { name: 'Stroke', exact: true })
  const pause = row.getByRole('button', { name: 'Pause', exact: true })
  const resume = row.getByRole('button', { name: 'Resume', exact: true })
  const reset = row.getByRole('button', { name: 'Reset', exact: true })
  const select = async (choice: Parameters<Locator['setInputFiles']>[0], name = 'Open another video') => {
    const chooser = page.waitForEvent('filechooser')
    await row.getByRole('button', { name, exact: true }).click()
    await (await chooser).setFiles(choice)
  }
  await select({ name: 'invalid.webm', mimeType: 'video/webm', buffer: Buffer.from('invalid synthetic media') }, 'Open video')
  await expect(row.getByText(/This video could not be played/)).toBeVisible()
  await select(clip)
  await expect.poll(() => video.evaluate(node => (node as HTMLVideoElement).videoWidth)).toBe(240)
  await expect(title).toBeFocused()
  await expect(count).toHaveText('0')
  expect(await expectStill(video)).toBe(0)
  const source = await video.getAttribute('src')
  expect(source).toMatch(/^blob:/)
  await select([])
  await expect(video).toHaveAttribute('src', source!)
  for (const [width, height] of [[360, 800], [840, 390], [1280, 720]] as const) {
    await page.setViewportSize({ width, height })
    await expect(video).toBeInViewport({ ratio: 1 })
    for (const name of ['Open another video', 'Use lake', 'Hide metrics', 'Fullscreen', 'Back to Workout', 'Stroke', '1× preview']) {
      await expect(row.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    await page.screenshot({ path: testInfo.outputPath(`rowing-video-${width}x${height}.png`) })
  }
  await page.setViewportSize({ width: 360, height: 800 })

  // Inject one policy denial and then use the original native play for every subsequent attempt.
  await video.evaluate(node => {
    const media = node as HTMLVideoElement
    const play = media.play.bind(media)
    media.play = () => {
      media.play = play
      return Promise.reject(new DOMException('Synthetic policy denial', 'NotAllowedError'))
    }
  })
  await stroke.tap()
  await expect(count).toHaveText('1')
  await expect(row.getByText(/Playback blocked/)).toBeVisible()
  await row.getByRole('button', { name: 'Retry video' }).tap()
  await expect.poll(() => mediaTime(video)).toBeGreaterThan(0.2)
  await video.evaluate(node => {
    const media = node as HTMLVideoElement
    media.addEventListener('play', () => { media.dataset.nativePlayStart = String(media.currentTime) })
  })
  await pause.press('Space')
  await expect(row.getByRole('status')).toHaveText('Paused')
  const stopped = await expectStill(video)
  expect(stopped).toBeGreaterThan(0)
  await resume.click()
  await expect.poll(async () => Number(await video.getAttribute('data-native-play-start'))).toBeCloseTo(stopped, 1)
  await expect.poll(() => mediaTime(video)).toBeGreaterThan(stopped + 0.1)
  await expect(row.getByText('Elapsed active time').locator('xpath=following-sibling::dd')).toHaveText('0:02')
  await stroke.press('Space')
  await expect(count).toHaveText('2')
  await expect.poll(() => video.evaluate(node => (node as HTMLVideoElement).playbackRate)).toBeGreaterThan(1)
  await expect(row.getByRole('status')).toHaveText('Scenery stopped', { timeout: 12_000 })
  const coastEnd = await expectStill(video)
  expect(coastEnd).toBeGreaterThan(stopped + 1)
  await stroke.press('Space')
  await expect(count).toHaveText('3')
  await expect.poll(async () => Number(await video.getAttribute('data-native-play-start'))).toBeCloseTo(coastEnd, 1)
  await expect.poll(() => mediaTime(video)).toBeGreaterThan(coastEnd + 0.1)

  await row.getByRole('button', { name: '1× preview' }).click()
  const previewStart = await expectStill(video)
  await row.getByRole('button', { name: 'Play preview' }).click()
  await expect.poll(() => video.evaluate(node => (node as HTMLVideoElement).playbackRate)).toBe(1)
  await expect.poll(() => mediaTime(video)).toBeGreaterThan(previewStart)
  await row.getByRole('button', { name: 'Pause preview' }).tap()
  await expectStill(video)
  await row.getByRole('button', { name: 'Back to interactive' }).click()
  await expect(count).toHaveText('3')
  await expectStill(video)
  await reset.click()
  await expect.poll(() => mediaTime(video)).toBe(0)
  await expect(count).toHaveText('0')

  await row.getByRole('button', { name: 'Use lake' }).click()
  await expect(row.getByRole('img', { name: 'Scenic lake' })).toBeVisible()
  await expect(video).toHaveCount(0)
  await select(clip, 'Open video')
  await stroke.tap()
  await row.getByRole('button', { name: 'Back to Workout' }).click()
  await expect(open).toBeFocused()
  await expect(date).toHaveValue(session.date)
  await expect(history).toBeVisible()
  expect(await readWorkoutData(page)).toEqual(before)
  expect(writes).toEqual([])
  expect(await page.evaluate(async () => {
    for (const name of await caches.keys()) {
      const requests = await (await caches.open(name)).keys()
      if (requests.some(request => request.url.startsWith('blob:') || request.url.endsWith('.webm'))) return false
    }
    return true
  })).toBe(true)
  expect(pageErrors).toEqual([])
  await open.click()
  await expect(row.getByRole('img', { name: 'Scenic lake' })).toBeVisible()
  await expect(video).toHaveCount(0)
  await expect(count).toHaveText('0')
  await row.getByRole('button', { name: 'Back to Workout' }).click()
  await history.click()
  await expect(page.getByText('77.5 lb × 5')).toBeVisible()
})

test('controls fit the portrait, Fold-like and desktop displays, including whole-player fullscreen and fallback', async ({ page }, testInfo) => {
  await page.goto(appConfig.basePath)
  const open = page.getByRole('button', { name: 'Rowing', exact: true })
  const row = page.getByRole('main', { name: 'Rowing' })
  const status = row.getByText('Simulation', { exact: true })
  for (const [width, height, theme] of [[360, 800, 'light'], [840, 390, 'dark'], [1280, 720, 'light']] as const) {
    await page.setViewportSize({ width, height })
    await page.getByLabel('Appearance').selectOption(theme)
    await open.click()
    await expect(page.locator('html')).toHaveAttribute('data-appearance', theme)
    await expect(status).toBeInViewport({ ratio: 1 })
    for (const name of ['Open video', 'Hide metrics', 'Fullscreen', 'Back to Workout', 'Stroke', 'Pause', 'Reset', 'Play sample']) {
      await expect(row.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    await page.screenshot({ path: testInfo.outputPath(`rowing-${width}x${height}-${theme}.png`) })
    await row.getByRole('button', { name: 'Back to Workout' }).click()
  }

  await open.click()
  const fullscreen = row.getByRole('button', { name: 'Fullscreen', exact: true })
  const exitFullscreen = row.getByRole('button', { name: 'Exit fullscreen', exact: true })
  await fullscreen.press('Enter')
  await expect(row).toHaveAttribute('data-display', 'native')
  expect(await row.evaluate(node => document.fullscreenElement === node)).toBe(true)
  await row.getByRole('button', { name: 'Hide metrics' }).tap()
  await expect(row.getByText('Estimated cadence')).toBeHidden()
  await expect(status).toBeInViewport()
  await row.getByRole('button', { name: 'Show metrics' }).tap()
  await expect(row.getByText('Estimated cadence')).toBeInViewport()
  await exitFullscreen.press('Enter')
  await expect(fullscreen).toBeFocused()

  await row.evaluate(node => {
    node.requestFullscreen = async () => { throw new DOMException('Synthetic unavailable fullscreen', 'NotAllowedError') }
  })
  await fullscreen.tap()
  await expect(row).toHaveAttribute('data-display', 'expanded')
  await expect(row.getByRole('button', { name: 'Back to Workout' })).toBeInViewport()
  await exitFullscreen.press('Escape')
  await expect(row).toHaveAttribute('data-display', 'window')
  await expect(fullscreen).toBeFocused()
  await fullscreen.tap()
  await row.getByRole('button', { name: 'Back to Workout' }).click()
  await expect(open).toBeFocused()
})
