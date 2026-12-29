import { expect, test } from '@playwright/test'
import { appConfig } from '../../config/app.ts'
import { confirmAction } from '../support/confirmation.ts'
import { createSession, demoPlan } from '../../src/workouts.ts'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

test.beforeEach(async ({ page }) => {
  // Runner scenarios start on the recurring demo workout's scheduled day.
  await page.clock.setFixedTime(new Date(2026, 10, 23, 12))
})

test('cancels a move and swaps an imported plan with one recurring occurrence offline', async ({ page, context }, testInfo) => {
  const monday = '2027-01-04', tuesday = '2027-01-05', wednesday = '2027-01-06'
  const tile = (date: string) => page.getByRole('navigation', { name: 'Workout calendar' })
    .getByRole('button').filter({ has: page.locator(`time[datetime="${date}"]`) })
  const move = page.getByRole('button', { name: 'Move or swap workout' })
  const destination = page.getByLabel('Destination date')
  const date = page.getByLabel('Workout date')
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto(appConfig.basePath)
  await expect(page.getByRole('button', { name: 'Import from Google Sheets' })).toBeEnabled()
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await page.reload()
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)

  await date.fill(tuesday)
  await page.getByRole('button', { name: 'Import from Google Sheets' }).click()
  await page.getByLabel('Paste Google Sheets cells').fill([
    'CURRENT WEEK\t\tTue\tGoblet squat\t40 lb\u00d78\t\t\t\t\tPause at the bottom.\tquadriceps:high',
    'CURRENT WEEK\t\tTue\tSide plank\t30 sec per side\t\t\t\t\tKeep hips level.',
  ].join('\n'))
  await page.getByRole('button', { name: 'Preview import' }).click()
  await expect(page.getByRole('region', { name: 'Exercises and targets' })).toBeVisible()
  await page.getByLabel('Carry forward Coach Notes').check()
  await page.getByRole('button', { name: 'Review and edit exercises' }).click()
  await page.getByRole('button', { name: 'Confirm import' }).click()
  await expect(tile(tuesday)).toContainText('Imported workout')

  await context.setOffline(true)
  await move.click()
  await destination.fill(wednesday)
  await expect(page.getByRole('button', { name: 'Confirm move' })).toBeEnabled()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(tile(tuesday)).toContainText('Imported workout')
  await expect(tile(wednesday)).toContainText('Rest day')

  await move.click()
  await destination.fill(monday)
  await expect(page.getByText(/DEMO Monday moves to Tuesday/)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await testInfo.attach('One-occurrence swap preview', { body: await page.screenshot(), contentType: 'image/png' })
  await page.getByRole('button', { name: 'Swap these occurrences' }).click()
  await expect(tile(monday)).toContainText('Imported workout')
  await expect(tile(tuesday)).toContainText('DEMO Monday')
  await page.reload()
  await expect(page.getByRole('button', { name: 'Import from Google Sheets' })).toBeEnabled()
  await date.fill(monday)
  await page.getByRole('button', { name: 'Edit this date' }).click()
  await expect(page.getByText('Pause at the bottom.', { exact: true })).toBeVisible()
  await expect(page.getByText('Keep hips level.', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Goblet squat set 1 pounds')).toHaveValue('40')
  await expect(page.getByLabel('Side plank set 1 per side')).toBeChecked()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()

  await move.click()
  await destination.fill(wednesday)
  await page.getByRole('button', { name: 'Confirm move' }).click()
  await expect(tile(monday)).toContainText('Rest day')
  await expect(tile(wednesday)).toContainText('Imported workout')
  await page.getByRole('button', { name: 'Next week' }).click()
  await expect(tile('2027-01-11')).toContainText('DEMO Monday')
})

test('production runner saves, reopens, completes and works offline at deep links', async ({ page, context }, testInfo) => {
  const unexpectedRequests: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    const sessionCheck = url.pathname === '/api/v1/auth/session' && request.method() === 'GET'
    if (url.origin !== 'http://127.0.0.1:4173' || (url.pathname.startsWith('/api/') && !sessionCheck)) unexpectedRequests.push(request.url())
  })
  await page.goto(appConfig.basePath)
  await expect(page.getByRole('heading', { name: 'One set at a time.' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start Workout' })).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('desktop.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Start Workout' }).click()
  await expect(page.getByText('Exercise 1 of 3')).toBeVisible()
  await expect(page.getByText('Set 1 of 4')).toBeVisible()
  await expect(page.locator('.actual-fields input')).toHaveCount(2)
  await expect(page.getByRole('heading', { name: 'Leg Extension' })).toHaveCount(0)
  await page.getByLabel('DB Deadlift set 1 pounds').fill('51.5')
  await page.getByLabel('DB Deadlift set 1 reps').fill('9')
  await page.getByRole('button', { name: 'Next Set' }).click()
  await page.getByRole('button', { name: 'Previous Set' }).click()
  await expect(page.getByRole('heading', { name: 'DB Deadlift' })).toBeFocused()
  await expect(page.getByLabel('DB Deadlift set 1 pounds')).toHaveValue('51.5')
  await expect(page.getByText('46 lb × 10')).toBeVisible()
  await page.getByRole('button', { name: 'Next Set' }).click()
  await page.getByRole('button', { name: 'Skip Set', exact: true }).click()
  await page.getByLabel('Reason for skipping (optional)').fill('Rested this set')
  await page.getByRole('button', { name: 'Confirm Skip Set' }).click()
  await page.getByRole('button', { name: 'Skip Exercise', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm Skip Exercise' }).click()
  await page.getByLabel('Leg Extension set 1 machine position').fill('P')
  await page.getByRole('button', { name: 'Next Set' }).click()
  await expect(page.getByRole('alert')).toContainText('Enter a machine position')
  await page.getByLabel('Leg Extension set 1 machine position').fill('P12')
  await page.getByRole('button', { name: 'Tue No plan' }).click()
  await expect(page.getByRole('heading', { name: 'No workout planned' })).toBeVisible()
  await page.getByRole('button', { name: 'Mon Strength' }).click()
  await expect(page.getByLabel('Leg Extension set 1 machine position')).toHaveValue('P12')
  await page.screenshot({ path: testInfo.outputPath('mobile-runner.png'), fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.setViewportSize({ width: 320, height: 640 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect(page.getByRole('button', { name: 'Next Set' })).toBeVisible()
  await confirmAction(page, 'Save session')
  await expect(page.getByRole('status')).toHaveText('Saved on this device.')
  await page.goto(`${appConfig.basePath}history/nested`)
  await page.reload()
  await page.getByRole('button', { name: /DEMO .*active/ }).click()
  await expect(page.getByLabel('Leg Extension set 1 machine position')).toHaveValue('P12')
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toContain(`${appConfig.basePath}sw.js`)
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope)
  expect(new URL(scope).pathname).toBe(appConfig.basePath)
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/apps/other/'))?.scope)).toBeUndefined()
  expect(await page.evaluate(async () => {
    const urls = (await Promise.all((await caches.keys()).map(async name => (await (await caches.open(name)).keys()).map(request => new URL(request.url).pathname)))).flat()
    return urls.every(path => path.startsWith('/apps/workout/'))
  })).toBe(true)
  await context.setOffline(true)
  // Never visited this URL online: exercises the scoped offline navigation fallback.
  await page.goto(`${appConfig.basePath}offline/new/deep-link`)
  await page.getByRole('button', { name: /DEMO .*active/ }).click()
  await page.getByLabel('Leg Extension set 1 reps').fill('8')
  await page.getByRole('button', { name: 'Next Set' }).click()
  await page.getByRole('button', { name: 'Next Exercise' }).click()
  await page.getByRole('button', { name: 'Review Workout' }).click()
  await expect(page.getByRole('heading', { name: 'Review workout' })).toBeVisible()
  await confirmAction(page, 'Finish Workout')
  await expect(page.getByRole('status')).toHaveText('Saved and completed on this device.')
  await page.reload()
  await page.getByRole('button', { name: /DEMO .*completed/ }).click()
  await expect(page.getByText(/Workout finished/)).toBeVisible()
  await expect(page.getByText('51.5 lb × 9')).toBeVisible()
  await expect(page.getByText('P12 × 8')).toBeVisible()
  await expect(page.getByText('Rested this set')).toBeVisible()
  await expect(page.locator('.actual-fields')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /DEMO .*completed/ })).toHaveCount(1)
  expect(unexpectedRequests).toEqual([])
})

test('pre-integration native IndexedDB records and metadata remain byte-for-byte equivalent', async ({ page }) => {
  const plan = structuredClone(demoPlan)
  plan.exercises[0].musclesSource = 'original imported metadata'
  const session = createSession(plan, '2026-11-09')
  session.demo = false
  session.status = 'completed'
  session.revision = 12
  session.exercises[0].sets[0] = { kind: 'weight', pounds: 77.5, reps: 5 }
  session.exercises[1].sets[0] = { kind: 'machine', position: 'P14', reps: 8 }
  session.exercises.push({ id: 'hold', name: 'Plank', sets: [{ kind: 'hold', seconds: 45 }] })
  // Seed the original v1 schema before application code runs, just once per context.
  await page.addInitScript(({ plan, session }) => {
    const request = indexedDB.open('workout-companion', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('plans', { keyPath: 'id' }).add(plan)
      request.result.createObjectStore('sessions', { keyPath: 'id' }).add(session)
    }
    request.onsuccess = () => request.result.close()
  }, { plan, session })
  await page.goto(appConfig.basePath)
  await expect(page.getByRole('button', { name: 'Start Workout' })).toBeEnabled()
  await page.getByLabel('Workout date').fill(session.date)
  await page.getByRole('button', { name: /2026-11-09.*completed/ }).click()
  await expect(page.getByText('77.5 lb × 5')).toBeVisible()
  await expect(page.getByText('P14 × 8')).toBeVisible()
  await expect(page.getByText('45 sec')).toBeVisible()
  await expect(page.locator('.actual-fields')).toHaveCount(0)
  await page.reload()
  const records = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('workout-companion')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const read = (store: string) => new Promise<unknown[]>((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).getAll()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const result = { version: db.version, stores: Array.from(db.objectStoreNames), plans: await read('plans'), sessions: await read('sessions') }
    db.close()
    return result
  })
  expect(records).toEqual({ version: 3, stores: expect.arrayContaining(['plans', 'sessions', 'journals', 'syncOutbox', 'syncSettings']), plans: [plan], sessions: [session] })
})

test('the existing recovery key survives reload without becoming saved history', async ({ page }) => {
  await page.goto(appConfig.basePath)
  await page.getByRole('button', { name: 'Start Workout' }).click()
  await page.getByRole('button', { name: 'Next Set' }).click()
  await page.getByLabel('DB Deadlift set 2 pounds').fill('64')
  const before = await page.evaluate(() => localStorage.getItem('workout-companion-draft-v1'))
  page.on('dialog', dialog => void dialog.accept())
  await page.reload()
  await expect(page.getByRole('status')).toContainText('Recovered draft')
  await expect(page.getByLabel('DB Deadlift set 2 pounds')).toHaveValue('64')
  await expect(page.getByText('Set 2 of 4')).toBeVisible()
  await expect(page.getByText('No saved sessions for this date.')).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('workout-companion-draft-v1'))).toBe(before)
})

test('Question 2: the day editor and guided exercise feedback are separate and persist after reload', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto(appConfig.basePath)
  await page.getByRole('button', { name: 'Edit recurring workout' }).click()
  const editor = page.getByRole('region', { name: 'Workout editor' })
  await expect(editor.getByRole('heading', { name: "Edit Day's Workout" })).toBeVisible()
  await expect(editor.getByLabel('Pain/Notes')).toHaveCount(0)
  await expect(editor.getByLabel('Coach Notes')).toHaveCount(0)
  await page.getByLabel('Exercise 1 name').fill('Dumbbell hinge')
  await page.getByLabel('Dumbbell hinge set 1 pounds').fill('47.5')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const editorCapture = testInfo.outputPath('01-day-plan-editor.png')
  await editor.screenshot({ path: editorCapture })
  await testInfo.attach('Day plan editor', { path: editorCapture, contentType: 'image/png' })
  await page.getByRole('button', { name: 'Save workout plan' }).click()
  await expect(page.getByRole('status')).toHaveText('Workout plan saved.')
  await page.reload()
  await page.getByRole('button', { name: 'Start Workout' }).click()
  await expect(page.getByLabel('Exercise 1 name')).toHaveCount(0)
  await expect(page.getByLabel('Dumbbell hinge set 1 pounds')).toHaveValue('47.5')
  await page.getByLabel('Dumbbell hinge set 1 reps').fill('9')
  await page.getByText('Exercise feedback', { exact: true }).click()
  await page.getByRole('group', { name: 'RIR', exact: true }).getByText('2', { exact: true }).click()
  await page.getByRole('group', { name: 'Mobility', exact: true }).getByText('Tight', { exact: true }).click()
  await page.getByLabel('Pain/Notes').fill('Left side felt tight')
  await page.getByLabel('Coach Notes').fill('Pause at the bottom')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const feedbackCapture = testInfo.outputPath('02-guided-exercise-feedback.png')
  await page.getByRole('region', { name: 'Dumbbell hinge' }).screenshot({ path: feedbackCapture })
  await testInfo.attach('Guided exercise feedback', { path: feedbackCapture, contentType: 'image/png' })
  await confirmAction(page, 'Save session')
  await expect(page.getByRole('status')).toHaveText('Saved on this device.')
  await page.reload()
  await page.getByRole('button', { name: 'Resume Workout' }).click()
  await expect(page.getByText('47.5 lb × 10', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Dumbbell hinge set 1 reps')).toHaveValue('9')
  await page.getByText('Exercise feedback', { exact: true }).click()
  await expect(page.getByRole('radio', { name: '2', exact: true })).toBeChecked()
  await expect(page.getByRole('radio', { name: 'Tight', exact: true })).toBeChecked()
  await expect(page.getByLabel('Pain/Notes')).toHaveValue('Left side felt tight')
  await expect(page.getByLabel('Coach Notes')).toHaveValue('Pause at the bottom')
})

test('the mobile weekly planner keeps the selected date, workout weekday and rest status clear offline', async ({ page, context }, testInfo) => {
  await page.clock.setFixedTime(new Date(2026, 10, 24, 12))
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(appConfig.basePath)
  const calendar = page.getByRole('navigation', { name: 'Workout calendar' })
  const workoutDate = page.getByLabel('Workout date')
  const plan = page.getByRole('region', { name: 'Workout plan' })
  const restDay = calendar.getByRole('button', { name: /Tue.*Rest day/ })
  await expect(calendar.getByRole('button').first()).toBeEnabled()
  await page.getByLabel('Appearance').selectOption('dark')
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await page.reload()
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  await expect(calendar.getByRole('button').first()).toBeEnabled()

  await context.setOffline(true)
  await workoutDate.fill('2026-11-23')
  await expect(plan.getByText('Training day · Planned · Recurring plan')).toBeVisible()
  await expect(restDay.getByText('Today', { exact: true })).toBeVisible()
  await restDay.press('Enter')
  await expect(restDay.getByText('Selected', { exact: true })).toBeVisible()
  await expect(restDay).toHaveAttribute('aria-pressed', 'true')
  await expect(workoutDate).toHaveValue('2026-11-24')
  const selectedDate = plan.getByText('Tuesday, November 24, 2026', { exact: true })
  await expect(selectedDate).toBeVisible()
  await expect(selectedDate).toHaveCSS('color', 'rgb(231, 239, 233)')
  await expect(plan.getByRole('heading', { name: 'No workout planned' })).toBeVisible()
  await expect(plan.getByText('Rest day', { exact: true })).toBeVisible()
  await expect(plan.getByText(/Use Schedule workout or Import from Google Sheets/)).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('mobile-dark-rest-day.png'), fullPage: true })

  await page.getByLabel('Workout weekday').selectOption('1')
  await expect(selectedDate).toBeVisible()
  await expect(plan.getByRole('heading', { name: 'DEMO Monday' })).toBeVisible()
  await expect(plan.getByText('Training day · Planned · Recurring plan · Workout weekday — Monday')).toBeVisible()
  await expect(calendar.getByRole('button', { pressed: true })).toContainText('Selected workout')
  await calendar.getByRole('button', { pressed: true }).click()
  await expect(plan.getByText('Rest day', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Schedule workout' }).click()
  await page.getByRole('button', { name: 'Add exercise' }).click()
  await page.getByLabel('Exercise 1 name').fill('Front squat')
  await page.getByLabel('Front squat set 1 pounds').fill('65')
  await page.getByRole('button', { name: 'Save workout plan' }).click()
  await expect(calendar.getByRole('button', { name: /Tue.*Planned/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(plan.getByText('Training day · Planned · One-time plan')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  await page.reload()
  await workoutDate.fill('2026-11-23')
  await expect(page.getByRole('heading', { name: 'DEMO Monday' })).toBeVisible()
  await page.getByRole('button', { name: 'This week' }).click()
  await expect(calendar.getByRole('button', { name: /Tue.*Planned/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(workoutDate).toHaveValue('2026-11-24')
  await expect(page.getByText('Front squat', { exact: true })).toBeVisible()
  await expect(page.getByText('65 lb \u00d7 10', { exact: true })).toBeVisible()
  await expect(page.getByText('No saved sessions for this date.')).toBeVisible()
})

test('the mobile weekly planner confirms the destination week and keeps earlier results separate from copied targets', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto(appConfig.basePath)
  const reuse = page.getByRole('button', { name: 'Reuse previous week' })
  const plan = page.getByRole('region', { name: 'Workout plan' })
  const start = page.getByRole('button', { name: 'Start Workout' })
  await start.click()
  await page.getByLabel('DB Deadlift set 1 pounds').fill('61.5')
  await page.getByLabel('DB Deadlift set 1 reps').fill('8')
  await page.getByRole('button', { name: 'Next Set' }).click()
  await confirmAction(page, 'Save session')
  await expect(page.getByRole('status')).toHaveText('Saved on this device.')
  await page.getByRole('button', { name: 'Back to plan' }).click()
  await expect(plan.getByText('Training day · In progress · Recurring plan')).toBeVisible()

  await reuse.press('Enter')
  const preview = page.getByRole('region', { name: 'Reuse previous week' })
  await expect(preview.getByRole('heading', { name: 'Reuse previous week' })).toBeFocused()
  const destination = preview.getByLabel('Destination week (pick any day)')
  await expect(destination).toHaveValue('2026-11-23')
  await expect(preview.getByText(/All matching dates in the destination week are occupied/)).toBeVisible()
  await expect(preview.getByRole('button', { name: 'Copy plans', exact: true })).toBeDisabled()
  await destination.fill('2026-12-02')
  await expect(preview.getByText('Copy from', { exact: true }).locator('..').getByRole('definition')).toHaveText('Nov 23 – 29, 2026')
  await expect(preview.getByText('Copy to', { exact: true }).locator('..').getByRole('definition')).toHaveText('Nov 30 – Dec 6, 2026')
  await expect(preview.getByRole('heading', { name: 'Mon, Nov 23 to Mon, Nov 30' })).toBeVisible()
  await expect(preview.getByText('DB Deadlift')).toBeVisible()
  await expect(preview.getByText(/61\.5 lb/)).toHaveCount(0)
  await expect(page.getByRole('complementary', { name: 'Saved sessions' })).toBeHidden()
  await expect(preview).toHaveCSS('background-color', 'rgb(29, 43, 36)')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('mobile-dark-week-reuse.png'), fullPage: true })

  await preview.getByRole('button', { name: /Copy 1 plan to Nov 30\s*–\s*Dec 6, 2026/ }).press('Enter')
  await expect(page.getByRole('status')).toHaveText('Copied 1 plan to Nov 30 – Dec 6, 2026.')
  await expect(page.getByLabel('Workout date')).toHaveValue('2026-11-30')
  await expect(page.getByText('No saved sessions for this date.')).toBeVisible()
  await page.reload()
  await page.getByLabel('Workout date').fill('2026-11-30')
  await page.getByRole('navigation', { name: 'Workout calendar' }).getByRole('button', { name: /Mon.*DEMO Monday.*Planned/ }).click()
  await expect(plan.getByText('Monday, November 30, 2026', { exact: true })).toBeVisible()
  await expect(plan.getByText('Training day · Planned · One-time plan')).toBeVisible()
  await expect(plan.getByText(/^46 lb/)).toBeVisible()
  await plan.locator('summary').and(page.getByLabel('Recent performance for DB Deadlift', { exact: true })).press('Enter')
  const earlier = plan.getByRole('list', { name: 'Earlier saved workouts' })
  await expect(earlier.getByText('2026-11-23', { exact: true })).toBeVisible()
  await expect(earlier.getByText(/^61\.5 lb/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Edit this date' })).toBeEnabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('a real waiting service worker respects unsaved edits and reloads only after saving', async ({ page }) => {
  // Test-only static host: vary worker bytes without changing the built dist/.
  let revision = 1
  const server = createServer(async (request, response) => {
    const path = new URL(request.url!, 'http://localhost').pathname
    if (!path.startsWith(appConfig.basePath)) { response.writeHead(404).end(); return }
    const relative = path.slice(appConfig.basePath.length)
    if (relative.split('/').some(part => part.startsWith('.'))) { response.writeHead(404).end(); return }
    const filename = !relative || !relative.includes('.') ? 'index.html' : relative
    try {
      let body = await readFile(resolve('dist', filename))
      if (filename === 'sw.js') body = Buffer.from(`${body.toString()}\n// test release ${revision}\n`)
      const extension = filename.split('.').at(-1)!
      const types: Record<string, string> = { html: 'text/html', js: 'application/javascript', css: 'text/css', png: 'image/png', webmanifest: 'application/manifest+json', json: 'application/json' }
      response.writeHead(200, { 'Content-Type': types[extension] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' }).end(body)
    } catch { response.writeHead(404).end() }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server address')
    await page.goto(`http://127.0.0.1:${address.port}${appConfig.basePath}`)
    await page.evaluate(async () => { await navigator.serviceWorker.ready })
    await page.reload()
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    await page.getByRole('button', { name: 'Start Workout' }).click()
    await page.getByRole('button', { name: 'Skip Exercise', exact: true }).click()
    await page.getByRole('button', { name: 'Confirm Skip Exercise' }).click()
    await page.getByLabel('Leg Extension set 1 machine position').fill('P')
    revision = 2
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update() })
    const update = page.getByRole('button', { name: 'Reload to update' })
    await expect(update).toBeVisible()
    await expect(update).toBeDisabled()
    await expect(page.getByLabel('Leg Extension set 1 machine position')).toHaveValue('P')
    await page.getByLabel('Leg Extension set 1 machine position').fill('P12')
    await confirmAction(page, 'Save session')
    await expect(page.getByRole('status')).toHaveText('Saved on this device.')
    await expect(update).toBeEnabled()
    await Promise.all([page.waitForEvent('load'), update.click()])
    await page.getByRole('button', { name: /DEMO .*active/ }).click()
    await expect(page.getByLabel('Leg Extension set 1 machine position')).toHaveValue('P12')
    await expect(update).toHaveCount(0)
  } finally {
    await page.goto('about:blank')
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})

test('fresh apex visits reach www and an existing apex profile retains its isolated records', async ({ browser }) => {
  const fresh = await browser.newContext({ serviceWorkers: 'block' })
  const existing = await browser.newContext({ serviceWorkers: 'block' })
  const apex = 'https://nickbuzzerio.com', canonical = 'https://www.nickbuzzerio.com'
  const plan = { ...demoPlan, id: 'alias-only-record' }
  try {
    for (const ctx of [fresh, existing]) {
      // Serve both origins from the local artifact, with no production traffic.
      await ctx.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (![apex, canonical].includes(url.origin)) { await route.abort(); return }
        if (url.pathname === '/seed') { await route.fulfill({ contentType: 'text/html', body: '<title>Fixture</title>' }); return }
        if (url.pathname.startsWith('/api/')) { await route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED' } } }); return }
        const local = await route.fetch({ url: 'http://127.0.0.1:4173' + url.pathname })
        await route.fulfill({ response: local })
      })
    }
    const page = await fresh.newPage()
    await page.goto(apex + appConfig.basePath)
    await expect(page).toHaveURL(canonical + appConfig.basePath)
    const legacy = await existing.newPage()
    await legacy.goto(apex + '/seed')
    await legacy.evaluate(value => new Promise<void>((ok, fail) => {
      const r = indexedDB.open('workout-companion', 1)
      r.onupgradeneeded = () => {
        r.result.createObjectStore('sessions', { keyPath: 'id' })
        r.result.createObjectStore('plans', { keyPath: 'id' }).add(value)
      }
      r.onsuccess = () => { r.result.close(); ok() }; r.onerror = () => fail(r.error)
    }), plan)
    await legacy.goto(apex + appConfig.basePath)
    await expect(legacy.locator('.sync-state')).toHaveText('Sync uses www.nickbuzzerio.com')
    await expect(legacy).toHaveURL(apex + appConfig.basePath)
    await legacy.getByText('Advanced sync settings', { exact: true }).click()
    const download = legacy.waitForEvent('download')
    await legacy.getByRole('button', { name: 'Download local backup' }).click()
    const path = await (await download).path()
    expect(JSON.parse(await readFile(path!, 'utf8')).plans).toContainEqual(plan)
  } finally { await fresh.close(); await existing.close() }
})
