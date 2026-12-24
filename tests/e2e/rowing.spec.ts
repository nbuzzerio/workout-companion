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

async function generateLocalClip(page: Page, durationMs = 9000) {
  // Use Chromium's VP8 encoder to make an original low-resolution forward-motion clip.
  const bytes = await page.evaluate(async duration => {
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
      await new Promise(resolve => window.setTimeout(resolve, duration))
      recorder.stop()
      await done
    } finally {
      window.clearInterval(frames)
      stream.getTracks().forEach(track => track.stop())
    }
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()))
  }, durationMs)
  return { name: 'rowing-forward.webm', mimeType: 'video/webm', buffer: Buffer.from(bytes) }
}

async function dropLocalClip(row: Locator, buffer: Buffer) {
  await row.locator('.rowing-scene').evaluate((target, bytes) => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File([Uint8Array.from(bytes)], 'local.webm', { type: 'video/webm' }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
  }, Array.from(buffer))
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

test.describe('isolated document policy', () => {
  test.use({ serviceWorkers: 'block' })

  test('two enforced CSPs allow a dropped blob, reject external media, and retain a restrictive fallback', async ({ page }) => {
    const external: string[] = []
    const violations: string[] = []
    page.on('request', request => {
      if (request.url().includes('media.invalid')) external.push(request.url())
    })
    page.on('console', message => {
      if (message.text().startsWith('denied media ')) violations.push(message.text())
    })
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', event => {
        if (event.effectiveDirective === 'media-src') console.info('denied media ' + event.blockedURI)
      })
    })
    await page.route('https://media.invalid/**', route => route.abort())
    let restrictive = false
    const policy = "default-src 'self'; frame-ancestors 'none'; media-src 'self' blob:"
    await page.route('**/apps/workout/', async route => {
      const response = await route.fetch()
      // A comma-separated policy list enforces each policy independently.
      const second = "default-src 'self'; object-src 'none'" + (restrictive ? '' : "; media-src 'self' blob:")
      await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': policy + ', ' + second } })
    })
    const open = async () => {
      await page.goto(appConfig.basePath)
      await page.getByRole('button', { name: 'Rowing', exact: true }).click()
    }
    await open()
    const clip = await generateLocalClip(page, 1600)
    const row = page.getByRole('main', { name: 'Rowing' })
    const video = row.locator('video')
    await dropLocalClip(row, clip.buffer)
    await expect(video).toHaveAttribute('src', /^blob:/)
    await expect.poll(() => video.evaluate(node => (node as HTMLVideoElement).videoWidth)).toBe(240)
    await row.getByText('Video settings').click()
    await row.getByLabel('Loop video').uncheck()
    await row.getByRole('button', { name: '1× preview' }).click()
    await row.getByRole('button', { name: 'Play preview' }).click()
    await expect.poll(() => mediaTime(video)).toBeGreaterThan(0.1)
    await expect(row.getByText(/Video finished/)).toBeVisible()
    await row.getByRole('button', { name: 'Restart scenery' }).click()
    await expect.poll(() => mediaTime(video)).toBe(0)
    await row.getByRole('button', { name: 'Hide controls' }).click()
    await expect(row.getByText('Scenery speed')).toBeHidden()
    await row.getByRole('button', { name: 'Show controls' }).tap()
    expect(violations).toEqual([])
    await page.evaluate(() => {
      const media = document.createElement('video')
      media.src = 'https://media.invalid/untrusted.webm'
      media.load()
    })
    await expect.poll(() => violations.some(line => line.includes('media.invalid'))).toBe(true)
    expect(external).toEqual([])

    restrictive = true
    await open()
    await row.locator('input[type=file]').setInputFiles(clip)
    await expect(row.getByText(/This video could not be played/)).toBeVisible()
    expect(violations.some(line => line.includes('blob'))).toBe(true)
  })
})

async function openSyntheticRower(page: Page) {
  await page.clock.install()
  await page.addInitScript(() => {
    const data = Object.assign(new EventTarget(), {
      value: new DataView(new ArrayBuffer(0)), properties: { notify: true },
      async startNotifications() {}, async stopNotifications() {},
    })
    const gatt = {
      connected: false,
      async connect() {
        gatt.connected = true
        return {
          async getPrimaryService(uuid: number) {
            if (uuid !== 0x1826) throw new Error()
            return {
              async getCharacteristic(id: number) {
                if (id !== 0x2ad1) throw new DOMException('unavailable', 'NotFoundError')
                return data
              },
            }
          },
        }
      },
      disconnect() { gatt.connected = false },
    }
    const device = Object.assign(new EventTarget(), { gatt, name: 'private-name', id: 'private-id' })
    Object.defineProperty(navigator, 'bluetooth', { value: { simulated: true, async requestDevice() { return device } } })
    window.addEventListener('fixture', event => {
      const bytes = (event as CustomEvent<number[]>).detail
      if (!bytes.length) {
        gatt.connected = false
        device.dispatchEvent(new Event('gattserverdisconnected'))
      } else {
        data.value = new DataView(Uint8Array.from(bytes).buffer)
        data.dispatchEvent(new Event('characteristicvaluechanged'))
      }
    })
  })
  const send = (...bytes: number[]) => page.evaluate(packet => window.dispatchEvent(new CustomEvent('fixture', { detail: packet })), bytes)
  const stroke = (n: number) => send(0x8c, 0, 41, n & 255, n >> 8, 100, 0, 0, 132, 0, 6)
  await page.goto(appConfig.basePath)
  await page.getByRole('button', { name: 'Rowing', exact: true }).click()
  const row = page.getByRole('main', { name: 'Rowing' })
  const btn = (name: string) => row.getByRole('button', { name, exact: true })
  const badge = row.locator('.rowing-simulation')
  const count = row.getByText('Session strokes', { exact: true }).locator('..').locator('dd')
  const before = await readWorkoutData(page)
  await btn('Start simulated FTMS').tap()
  await expect(badge).toContainText('Simulated FTMS · Connected')
  await expect(btn('Stroke')).toHaveCount(0)
  const elapsed = row.getByText('Elapsed active time').locator('..').locator('dd')
  return { row, btn, badge, count, elapsed, before, send, stroke }
}

test('synthetic GATT stays labelled, drives the lake, exports only the selected sample and recovers from loss', async ({ page }, testInfo) => {
  const { row, btn, badge, count, before, send, stroke } = await openSyntheticRower(page)
  await stroke(37)
  await expect(count).toHaveText('0')
  await row.locator('summary').filter({ hasText: 'Machine diagnostics' }).click()
  await btn('Start capture').click()
  await stroke(38)
  await stroke(38)
  await send(0, 0)
  await page.clock.runFor(1000)
  await expect(count).toHaveText('1')
  await expect(row.getByText('Fixture cadence').locator('..')).toContainText('20.5 spm')
  await expect(row.getByText('Fixture pace').locator('..')).toContainText('2:12 /500 m')
  await expect(row.getByText('Fixture resistance').locator('..')).toContainText('6 raw')
  await expect(row.getByText('Scenery speed').locator('..')).not.toContainText('0.00×')
  await row.locator('summary').filter({ hasText: 'Machine diagnostics' }).click()
  for (const [width, height] of [[390, 844], [844, 390], [1366, 768]]) {
    await page.setViewportSize({ width, height })
    await page.evaluate(() => window.scrollTo(0, 0))
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    await page.screenshot({ path: testInfo.outputPath(`synthetic-ftms-${width}.png`) })
  }
  await page.clock.runFor(9500)
  await expect(badge).toContainText('Data stale')
  await expect(row.getByText('Fixture pace')).toHaveCount(0)
  await expect(row.getByRole('status')).toHaveText('Scenery stopped')
  await send()
  await expect(badge).toContainText('Disconnected')
  await expect(row.getByRole('status')).toHaveText('Paused')
  await row.locator('summary').filter({ hasText: 'Machine diagnostics' }).click()
  const download = page.waitForEvent('download')
  await btn('Download diagnostics').click()
  const sample = await download
  const { readFile } = await import('node:fs/promises')
  const json = await readFile(await sample.path(), 'utf8')
  expect(json).not.toMatch(/private-name|private-id/)
  expect(JSON.parse(json).samples).toHaveLength(3)
  await btn('Reconnect').click()
  await btn('Resume').click()
  await stroke(48)
  await expect(count).toHaveText('1')
  await stroke(49)
  await expect(count).toHaveText('2')
  await btn('End session').click()
  await expect(row.getByRole('region', { name: 'Rowing summary' })).toContainText('2 session strokes')
  await btn('New session').click()
  const clip = await generateLocalClip(page, 1800)
  await row.locator('input[type=file]').setInputFiles(clip)
  const video = row.locator('video')
  await expect.poll(() => video.evaluate(node => (node as HTMLVideoElement).videoWidth)).toBe(240)
  // The first counter after New session establishes a fresh baseline.
  await stroke(50)
  await expect(count).toHaveText('0')
  await stroke(51)
  await expect(count).toHaveText('1')
  await expect.poll(() => mediaTime(video)).toBeGreaterThan(0.1)
  await btn('1× preview').click()
  await stroke(52)
  await expect(video).toHaveJSProperty('paused', true)
  await btn('Back to interactive').click()
  await expect(count).toHaveText('1')
  await btn('Disconnect').click()
  await btn('Use simulation').click()
  await btn('Stroke').tap()
  await expect(badge).toHaveText('Simulation')
  await btn('Back to Workout').click()
  expect(await readWorkoutData(page)).toEqual(before)
})

test.describe('mobile browser without Web Bluetooth', () => {
  test.use({ isMobile: true, viewport: { width: 360, height: 800 } })
  test('explains missing picker and keeps touch, quiet view and summary usable', async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'bluetooth', { value: undefined }))
    await page.goto(appConfig.basePath)
    await page.getByRole('button', { name: 'Rowing', exact: true }).tap()
    const row = page.getByRole('main', { name: 'Rowing' })
    const btn = (name: string) => row.getByRole('button', { name, exact: true })
    await btn('Connect rowing machine').tap()
    await expect(row.getByRole('alert')).toContainText('Web Bluetooth is unavailable')
    await btn('Hide controls').tap()
    await btn('Stroke').tap()
    await btn('Show controls').tap()
    await btn('End session').tap()
    await expect(row.getByRole('region', { name: 'Rowing summary' })).toContainText('Simulation')
    await btn('New session').tap()
    await expect(row.getByText('Stroke count').locator('..').locator('dd')).toHaveText('0')
  })
})

test('session boundaries: preview respects manual pause, active rowing and link interruptions', async ({ page }) => {
  const { row, btn, count, elapsed, send, stroke } = await openSyntheticRower(page)
  const clip = await generateLocalClip(page, 1400)
  await row.locator('input[type=file]').setInputFiles(clip)
  await stroke(10)
  await stroke(11)
  await page.clock.runFor(1300)
  await btn('Pause').click()
  const pausedAt = await elapsed.innerText()
  await btn('1× preview').click()
  await btn('Play preview').click()
  await expect.poll(() => mediaTime(row.locator('video'))).toBeGreaterThan(0.05)
  await page.clock.runFor(2500)
  await stroke(12)
  await btn('Back to interactive').click()
  await expect(row.getByRole('status')).toHaveText('Paused')
  await stroke(13)
  await page.clock.runFor(1200)
  await expect(elapsed).toHaveText(pausedAt)
  await expect(count).toHaveText('1')

  await btn('Resume').click()
  await stroke(14)
  await stroke(15)
  await expect(count).toHaveText('2')
  await btn('1× preview').click()
  const duringPreview = await elapsed.innerText()
  await page.clock.runFor(3500)
  await stroke(16)
  await expect(elapsed).toHaveText(duringPreview)
  await btn('Back to interactive').click()
  await expect(btn('Pause')).toBeEnabled()
  await stroke(17) // delayed cumulative report from preview
  await expect(count).toHaveText('2')
  await stroke(18)
  await expect(count).toHaveText('3')

  // Reconnecting before leaving preview must not undo the disconnect pause.
  await btn('1× preview').click()
  await send()
  await btn('Reconnect').click()
  await stroke(20)
  await btn('Back to interactive').click()
  await expect(btn('Resume')).toBeEnabled()
  await stroke(21)
  await stroke(22)
  await expect(count).toHaveText('3')
  await btn('1× preview').click()
  await btn('Back to interactive').click()
  await expect(row.getByRole('status')).toHaveText('Paused')
})

test('session boundaries: scenery changes preserve live metrics, paused metrics and completed summaries', async ({ page }) => {
  const { row, btn, count, elapsed, stroke } = await openSyntheticRower(page)
  const clip = await generateLocalClip(page, 1600)
  const invalid = { ...clip, buffer: Buffer.from('synthetic invalid video') }
  const input = row.locator('input[type=file]')
  const video = row.locator('video')
  const average = row.getByText('Avg · calculated').locator('..').locator('dd')
  await stroke(20)
  await stroke(21)
  await page.clock.runFor(2000)
  await stroke(22)
  await input.setInputFiles(clip)
  await expect(count).toHaveText('2')
  await expect.poll(() => mediaTime(video)).toBeGreaterThan(0.05)
  await stroke(23)
  await expect(count).toHaveText('3')
  await btn('Pause').click()
  const pausedAt = await elapsed.innerText()
  const pausedAverage = await average.innerText()
  const expectPaused = async () => {
    await expect(row.getByRole('status')).toHaveText('Paused')
    await expect(elapsed).toHaveText(pausedAt)
    await expect(average).toHaveText(pausedAverage)
    await expect(count).toHaveText('3')
  }
  await input.setInputFiles(invalid)
  await expect(row.getByText(/This video could not be played/)).toBeVisible()
  await expectPaused()
  await dropLocalClip(row, clip.buffer)
  await expect(video).toHaveJSProperty('videoWidth', 240)
  await expectPaused()
  const playable = await video.getAttribute('src')
  await input.setInputFiles({ name: 'unsupported.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic') })
  await expect(row.getByRole('alert')).toContainText('Choose a local video file')
  await expect(video).toHaveAttribute('src', playable!)
  await expectPaused()
  await btn('1× preview').click()
  await stroke(24)
  await btn('Use lake').click()
  await expect(row.getByRole('img', { name: 'Scenic lake' })).toBeVisible()
  await expectPaused()
  await btn('End session').click()
  const summary = row.getByRole('region', { name: 'Rowing summary' }).locator('p')
  const completed = await summary.innerText()
  expect(completed).toContain('3 session strokes')
  await input.setInputFiles(clip)
  await expect(video).toHaveJSProperty('videoWidth', 240)
  await expect(summary).toHaveText(completed)
  await input.setInputFiles(invalid)
  await expect(row.getByText(/This video could not be played/)).toBeVisible()
  await stroke(25)
  await expect(summary).toHaveText(completed)
  await btn('Use lake').click()
  await expect(summary).toHaveText(completed)
})

test('session boundaries: Reset and New session discard the first delayed counter and accept later deltas', async ({ page }) => {
  const { row, btn, count, elapsed, send, stroke } = await openSyntheticRower(page)
  await stroke(65532)
  await stroke(65533)
  await expect(count).toHaveText('1')
  for (const [boundary, baseline] of [['Reset', 65535], ['New session', 4]] as const) {
    await page.clock.runFor(1500)
    if (boundary === 'New session') await btn('End session').click()
    await btn(boundary).click()
    await send(5, 0, 120, 0, 0) // optional-only fragment
    await send(0, 0, 40) // truncated counter
    await stroke(baseline)
    await stroke(baseline)
    await page.clock.runFor(1200)
    await expect(count).toHaveText('0')
    await expect(elapsed).toHaveText('0:00')
    await expect(row.getByRole('status')).toHaveText('Ready')
    await stroke((baseline + 1) & 65535)
    await expect(count).toHaveText('1')
    await page.clock.runFor(1200)
    await stroke((baseline + 3) & 65535)
    await expect(count).toHaveText('3')
  }
})
