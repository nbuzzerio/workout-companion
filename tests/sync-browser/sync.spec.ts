import { chromium, expect, test, type Page } from '@playwright/test'
import { startRecoveryServer } from '../../scripts/recover-workout.mjs'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { draftKey } from '../../src/guided-workout.ts'
import { demoPlan, type Session } from '../../src/workouts.ts'
import { fixture, password, type Fixture } from '../support/local-service.mjs'
import { confirmAction } from '../support/confirmation.ts'
let service: Fixture
test.beforeEach(async () => { service = await fixture('http://127.0.0.1:5174', Number(process.env.WORKOUT_SYNC_TEST_PORT ?? 4317)) })
test.afterEach(async () => { await service?.close() })
async function panel(page: Page) { const details = page.locator('.sync-panel'); if ((await details.getAttribute('open')) === null) await details.locator('summary').first().click() }
async function login(page: Page) { await panel(page); await page.getByLabel('Password', { exact: true }).fill(password); await page.getByRole('button', { name: 'Sign in', exact: true }).click(); await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible() }
async function connect(page: Page) {
  await login(page)
  await expect(page.locator('.sync-state')).toHaveText('Synced')
}
function syncButton(page: Page) { return page.locator('header').getByRole('button', { name: 'Sync', exact: true }) }
async function startDemo(page: Page) {
  await page.getByLabel('Workout weekday').selectOption('1')
  await page.getByRole('button', { name: 'Start Workout' }).click()
}
async function retry(page: Page) {
  await syncButton(page).click()
  await expect(syncButton(page)).toBeEnabled()
}
async function pending(page: Page) { return page.evaluate(async () => { const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('workout-companion'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) }); const rows = await new Promise<unknown[]>((resolve, reject) => { const r = db.transaction('syncOutbox').objectStore('syncOutbox').getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) }); db.close(); return rows.length }) }
async function localState(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('workout-companion'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
    const names = ['plans', 'sessions', 'syncSettings', 'syncOutbox', 'syncMeta', 'syncPeople', 'syncBackups']
    const tx = db.transaction(names)
    const result = Object.fromEntries(await Promise.all(names.map(async name => [name, await new Promise<unknown[]>((resolve, reject) => { const r = tx.objectStore(name).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })])))
    db.close(); return result
  })
}

test('two browsers: automatic connection, online login, offline saves, refresh, conflict and mobile People UI', async ({ browser }, info) => {
  const ca = await browser.newContext(), cb = await browser.newContext(); const a = await ca.newPage(), b = await cb.newPage()
  const origin = 'http://127.0.0.1:5174'; let beforeConsent = 0
  a.on('request', r => { const url = new URL(r.url()); expect(url.origin).toBe(origin); if (url.pathname.endsWith('/exchange')) beforeConsent++ })
  await a.goto('/apps/workout/'); await startDemo(a); await confirmAction(a, 'Save session'); await expect(a.getByRole('status')).toHaveText('Saved on this device.')
  expect(beforeConsent).toBe(0)
  await connect(a); await expect.poll(() => pending(a)).toBe(0)
  await b.goto('/apps/workout/'); await connect(b)
  await expect.poll(() => pending(b)).toBe(0)
  await b.getByRole('button', { name: /DEMO .*active/ }).click()
  await a.evaluate(async () => { await navigator.serviceWorker.ready })
  await a.reload(); await a.getByRole('button', { name: /DEMO .*active/ }).click()
  await expect.poll(() => a.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  await ca.setOffline(true); await cb.setOffline(true)
  await a.getByLabel('DB Deadlift set 1 pounds').fill('111'); await confirmAction(a, 'Save session')
  await b.getByLabel('DB Deadlift set 1 pounds').fill('222'); await confirmAction(b, 'Save session')
  await expect.poll(() => pending(a)).toBeGreaterThan(0); await expect.poll(() => pending(b)).toBeGreaterThan(0)
  await a.reload(); await expect.poll(() => pending(a)).toBeGreaterThan(0)
  await expect(a.locator('.sync-state')).toHaveText('Offline')
  await expect(a.locator('.sync-header')).toContainText('Edits stay on this device. Saved changes are waiting.')
  await expect(syncButton(a)).toBeDisabled()
  await ca.setOffline(false); await expect.poll(() => pending(a)).toBe(0)
  await cb.setOffline(false); await b.reload()
  await expect(b.locator('.sync-state')).toHaveText('Conflicting edits')
  await expect(b.getByText(/VERSION_CONFLICT/)).toBeHidden()
  await b.getByRole('link', { name: 'Review conflicts' }).click()
  await expect(b.locator('.sync-comparison')).toContainText('222 lb');
  await expect(b.locator('.sync-comparison')).toContainText('111 lb');
  await expect(b.getByText(/VERSION_CONFLICT/)).toBeHidden(); await confirmAction(b, 'Keep local version'); await retry(b); await retry(a)
  await a.getByRole('button', { name: /DEMO .*active/ }).click(); await expect(a.getByLabel('DB Deadlift set 1 pounds')).toHaveValue('222')
  await b.getByLabel('Person name', { exact: true }).fill('Synthetic athlete'); await b.getByRole('button', { name: 'Create Person (online)' }).click()
  await b.getByLabel('Saved record', { exact: true }).selectOption({ label: 'Plan · DEMO Monday' }); await b.getByLabel('Add Person as subject').selectOption({ label: 'Synthetic athlete' }); await retry(b); await retry(a)
  await panel(a); await expect(a.getByText('Synthetic athlete', { exact: true })).toBeVisible()
  await b.setViewportSize({ width: 390, height: 844 }); await b.screenshot({ path: info.outputPath('sync-mobile.png'), fullPage: true }); expect(await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const stored = await b.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } })); expect(stored).not.toContain(password)
  expect(await a.evaluate(async () => (await Promise.all((await caches.keys()).map(async key => (await (await caches.open(key)).keys()).map(r => new URL(r.url).pathname)))).flat().every(path => !path.startsWith('/api/')))).toBe(true)
  await b.getByRole('button', { name: 'Sign out' }).click(); await expect(b.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  await ca.close(); await cb.close()
})

test('one mobile header button uploads and downloads, then foreground and periodic checks fetch new plans', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 640 })
  // Hold the automatic timers so only the chosen trigger can deliver each edit.
  await page.clock.install({ time: new Date('2026-10-01T12:00:00Z') })
  await page.clock.pauseAt(new Date('2026-10-01T12:01:00Z'))
  await page.goto('/apps/workout/')
  await connect(page)
  await expect(page.locator('.sync-state')).toHaveText('Synced')
  await page.getByText('Advanced sync settings', { exact: true }).click()
  const { csrfToken } = await (await page.request.get('/api/v1/auth/session')).json()
  const [{ spaceId }] = (await localState(page)).syncSettings as { spaceId: string }[]
  async function remotePlan(name: string) {
    const id = crypto.randomUUID()
    const response = await page.request.post('/api/v1/apps/workout/exchange', {
      headers: { Origin: 'http://127.0.0.1:5174', 'X-CSRF-Token': csrfToken },
      data: { protocolVersion: 1, appId: 'workout', deviceId: crypto.randomUUID(), spaceId, cursor: null,
        changes: [{ type: 'put', kind: 'plan', recordId: id, baseServerVersion: null, operationId: crypto.randomUUID(),
          schemaVersion: 1, people: [], resurrect: false, value: { ...demoPlan, id, name } }] },
    })
    expect(response.ok()).toBe(true)
    expect((await response.json()).acceptedOperationIds).toHaveLength(1)
  }
  const button = syncButton(page)
  await expect(button).toBeInViewport()
  const size = await button.boundingBox()
  expect(size!.height).toBeGreaterThanOrEqual(44)
  expect(size!.width).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('mobile-header.png') })
  await remotePlan('Manual download')
  await startDemo(page)
  await confirmAction(page, 'Save session')
  await expect(page.locator('.sync-state')).toHaveText('Changes pending')
  const write = page.waitForRequest(r => r.url().endsWith('/exchange') && r.postDataJSON().changes.some((c: { kind: string }) => c.kind === 'session'))
  await button.click()
  await write
  await expect(page.locator('.sync-state')).toHaveText('Synced')
  await page.getByRole('button', { name: 'Back to plan' }).click()
  await expect(page.getByRole('combobox', { name: 'Saved plan', exact: true }).locator('option')).toContainText(['Manual download'])
  expect(await pending(page)).toBe(0)
  await remotePlan('Foreground download')
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.clock.fastForward(1600)
  await expect(page.getByRole('combobox', { name: 'Saved plan', exact: true }).locator('option')).toContainText(['Foreground download'])
  await expect(page.locator('.sync-state')).toHaveText('Synced')
  await remotePlan('Periodic download')
  await page.clock.fastForward(61_000)
  await expect(page.getByRole('combobox', { name: 'Saved plan', exact: true }).locator('option')).toContainText(['Periodic download'])
  await expect(page.locator('.sync-panel')).not.toHaveAttribute('open', '')
  await test.step('a held Web Lock times out and the same saved edit retries safely', async () => {
    await expect(page.locator('.sync-state')).toHaveText('Synced')
    await page.getByRole('button', { name: 'Resume Workout' }).click()
    await page.evaluate(() => new Promise<void>(acquired => {
      void navigator.locks.request('workout-sync-v1', () => new Promise<void>(release => {
        window.addEventListener('release-test-lock', () => release(), { once: true })
        acquired()
      }))
    }))
    await page.getByLabel('DB Deadlift set 1 pounds').fill('98')
    await confirmAction(page, 'Save session')
    await expect(page.locator('.sync-state')).toHaveText('Changes pending')
    const before = (await localState(page)).syncOutbox
    await syncButton(page).click()
    await expect.poll(() => page.evaluate(async () => (await navigator.locks.query()).pending?.some(lock => lock.name === 'workout-sync-v1'))).toBe(true)
    await page.clock.fastForward(20_001)
    await expect(page.locator('.sync-state')).toContainText('Another tab is still syncing')
    expect((await localState(page)).syncOutbox).toEqual(before)
    await page.evaluate(() => window.dispatchEvent(new Event('release-test-lock')))
    await retry(page)
    await expect(page.locator('.sync-state')).toHaveText('Synced')
    expect(await pending(page)).toBe(0)
  })
})

test('multiple tabs serialize exchanges and retain saves when coordinator closes', async ({ browser }) => {
  const context = await browser.newContext(); const a = await context.newPage()
  await a.goto('/apps/workout/'); await connect(a); await expect.poll(() => pending(a)).toBe(0)
  const b = await context.newPage(); await b.goto('/apps/workout/'); await panel(b)
  let inFlight = 0, maximum = 0
  const tracked = new Set<object>()
  context.on('request', r => { if (new URL(r.url()).pathname.endsWith('/exchange')) { tracked.add(r); inFlight++; maximum = Math.max(maximum, inFlight) } })
  context.on('requestfinished', r => { if (tracked.delete(r)) inFlight-- }); context.on('requestfailed', r => { if (tracked.delete(r)) inFlight-- })
  await Promise.all([retry(a), retry(b)])
  await startDemo(b); await confirmAction(b, 'Save session'); await a.close(); await retry(b)
  await expect.poll(() => pending(b)).toBe(0); expect(maximum).toBeLessThanOrEqual(1)
  await context.close()
})

test('idle tabs do not trigger sync traffic in each other, but a confirmed save wakes sync', async ({ browser }, info) => {
  const context = await browser.newContext()
  try {
    const a = await context.newPage()
    await a.goto('/apps/workout/'); await connect(a)
    await expect.poll(() => pending(a)).toBe(0)
    const b = await context.newPage(); await b.goto('/apps/workout/')
    // Let the startup/foreground catch-up complete; observation is shorter than
    // the intended minute poll and deliberately contains no user actions.
    await b.waitForTimeout(4500)
    const traffic: { path: string; elapsedMs: number }[] = []; const start = Date.now()
    context.on('request', r => { const path = new URL(r.url()).pathname; if (path.startsWith('/api/v1/')) traffic.push({ path, elapsedMs: Date.now() - start }) })
    await b.waitForTimeout(12_000)
    await info.attach('idle-http-requests', { body: JSON.stringify(traffic, null, 2), contentType: 'application/json' })
    expect(traffic).toEqual([])
    await startDemo(a)
    await confirmAction(a, 'Save session')
    await expect.poll(() => pending(a), { timeout: 5000 }).toBe(0)
    expect(traffic.some(r => r.path.endsWith('/exchange'))).toBe(true)
    await expect(b.getByRole('button', { name: /DEMO .*active/ })).toBeVisible()
    await b.waitForTimeout(2500); traffic.length = 0
    await b.waitForTimeout(6000)
    await info.attach('post-save-idle-http-requests', { body: JSON.stringify(traffic), contentType: 'application/json' })
    expect(traffic).toEqual([])
  } finally { await context.close() }
})

test('only a genuinely ambiguous unbound device needs a space choice, which survives login and reload', async ({ page }) => {
  const chosen = service.space('Personal A')
  const other = service.space('Personal B')
  await page.goto('/apps/workout/'); await startDemo(page); await confirmAction(page, 'Save session')
  await expect.poll(() => pending(page)).toBe(2)
  const before = await localState(page)
  await page.getByLabel('Password', { exact: true }).fill('synthetic-wrong')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.locator('.sync-error')).toHaveText('Incorrect household password.')
  await login(page)
  await expect(page.locator('.sync-state')).toHaveText('Choose a personal space')
  expect((await localState(page)).syncOutbox).toEqual(before.syncOutbox)
  expect(service.db.prepare('SELECT * FROM records').all()).toEqual([])
  await page.getByLabel('Personal Space', { exact: true }).selectOption(chosen.id)
  await page.getByRole('button', { name: 'Use this space' }).click()
  await expect(page.locator('.sync-state')).toHaveText('Synced')
  await page.reload()
  await expect(page.locator('.sync-state')).toHaveText('Synced')
  const after = await localState(page)
  expect(after.syncSettings).toEqual([expect.objectContaining({ spaceId: chosen.id })])
  expect(after.sessions).toEqual(before.sessions)
  expect(after.syncBackups).toEqual([expect.objectContaining({ sessions: before.sessions, outbox: before.syncOutbox })])
  expect(service.db.prepare('SELECT * FROM records WHERE space_id = ?').all(other.id)).toEqual([])
})

test('a sibling app and two Workout tabs share the cookie and automatically sync and observe logout', async ({ context, page }) => {
  const sibling = await context.newPage()
  await sibling.route('**/apps/family-calendar/', route => route.fulfill({ contentType: 'text/html', body: '<title>Session contract fixture</title>' }))
  await sibling.goto('/apps/family-calendar/')
  const principal = await sibling.evaluate(async password => {
    const r = await fetch('/api/v1/auth/household-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) })
    return (await r.json()).principalId
  }, password)
  expect(principal).toBe(service.owner)
  let prompts = 0
  context.on('request', request => { if (request.url().endsWith('/auth/household-login')) prompts++ })
  await page.goto('/apps/workout/'); await panel(page)
  const tab = await context.newPage(); await tab.goto('/apps/workout/'); await panel(tab)
  for (const app of [page, tab]) {
    await expect(app.getByRole('button', { name: 'Sign out' })).toBeVisible()
    await expect(app.getByLabel('Password', { exact: true })).toHaveCount(0)
    await expect(app.locator('.sync-state')).toHaveText('Synced')
    expect((await localState(app)).syncSettings).toEqual([expect.objectContaining({ enabled: true })])
  }
  const before = await localState(tab)
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(tab.getByLabel('Password', { exact: true })).toBeVisible()
  expect(await sibling.evaluate(async () => (await fetch('/api/v1/auth/session')).status)).toBe(401)
  const after = await localState(tab)
  expect(after.syncOutbox).toEqual(before.syncOutbox)
  expect(after.plans).toEqual(before.plans)
  expect(prompts).toBe(0)
})

test('pause in another tab retains a server-accepted in-flight write, survives restart, and resumes idempotently', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve })
  try {
    const a = await context.newPage()
    await a.goto('/apps/workout/'); await connect(a); await expect.poll(() => pending(a)).toBe(0)
    const b = await context.newPage(); await b.goto('/apps/workout/'); await panel(b)
    await b.waitForTimeout(2000)
    let accepted = false
    await context.route('**/api/v1/apps/workout/exchange', async route => {
      if (!accepted && route.request().postDataJSON().changes.length) {
        expect(route.request().frame().page()).toBe(a)
        const response = await route.fetch(); expect(response.ok()).toBe(true); accepted = true
        await held; await route.fulfill({ response }).catch(() => {})
      } else await route.continue()
    })
    await startDemo(a); await confirmAction(a, 'Save session')
    await syncButton(a).click()
    await expect.poll(() => accepted).toBe(true)
    await expect(a.locator('.sync-state')).toHaveText('Syncing')
    const before = (await localState(a)).syncOutbox; expect(before).toHaveLength(1)
    await b.getByRole('button', { name: 'Disconnect / pause' }).click()
    await expect(a.getByRole('button', { name: 'Resume sync' })).toBeVisible()
    let laterRequests = 0; context.on('request', r => { if (/\/(exchange|common\/changes)$/.test(new URL(r.url()).pathname)) laterRequests++ })
    release(); await b.waitForTimeout(3000)
    await a.reload(); await b.reload(); await b.waitForTimeout(3000)
    expect(laterRequests).toBe(0); expect((await localState(a)).syncOutbox).toEqual(before)
    await panel(b); await expect(b.getByRole('button', { name: 'Sign out' })).toBeVisible()
    await b.getByRole('button', { name: 'Resume sync' }).click()
    await expect.poll(() => pending(b)).toBe(0)
    expect((await localState(b)).syncMeta).toEqual(expect.arrayContaining([expect.objectContaining({ id: expect.stringMatching(/^session:/), version: '1' })]))
  } finally { release(); await context.close() }
})

test('a full browser-process restart preserves offline pending data through authentication expiry', async () => {
  const root = resolve('.dev', 'browser-restart'); await mkdir(root, { recursive: true }); const profile = await mkdtemp(join(root, 'isolated-'))
  const options = { headless: true, baseURL: 'http://127.0.0.1:5174/apps/workout/' }
  let context = await chromium.launchPersistentContext(profile, options)
  try {
    let page = context.pages()[0]
    await page.goto('/apps/workout/'); await connect(page); await expect.poll(() => pending(page)).toBe(0)
    await page.evaluate(async () => { await navigator.serviceWorker.ready }); await page.reload()
    const auth = await (await context.request.get('/api/v1/auth/session')).json()
    expect((await context.request.post('/api/v1/auth/logout', { data: {}, headers: { Origin: 'http://127.0.0.1:5174', 'X-CSRF-Token': auth.csrfToken } })).status()).toBe(204)
    await context.setOffline(true)
    await startDemo(page); await confirmAction(page, 'Save session')
    await expect.poll(() => pending(page)).toBe(1); const before = (await localState(page)).syncOutbox
    await context.close()
    context = await chromium.launchPersistentContext(profile, options); await context.setOffline(true)
    page = context.pages()[0]; await page.goto('/apps/workout/')
    expect((await localState(page)).syncOutbox).toEqual(before)
    await context.setOffline(false)
    await expect(page.locator('.sync-state')).toHaveText('Sign in required')
    await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
    expect((await localState(page)).syncOutbox).toEqual(before)
    await page.getByLabel('Password', { exact: true }).fill(password); await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect.poll(() => pending(page)).toBe(0)
  } finally { await context.close() }
})

test('supervised export recovery preserves records and labels, refuses an existing database, and cannot upload', async ({ browser }) => {
  // Use an actual downloaded export, including completed history and People.
  const source = await browser.newContext(); const recovered = await browser.newContext(); let service: Awaited<ReturnType<typeof startRecoveryServer>> | undefined
  try {
    const page = await source.newPage()
    await page.goto('/apps/workout/'); await startDemo(page)
    for (let i = 0; i < 3; i++) {
      await page.getByRole('button', { name: 'Skip Exercise', exact: true }).click()
      await page.getByRole('button', { name: 'Confirm Skip Exercise' }).click()
    }
    await confirmAction(page, 'Finish Workout')
    await connect(page); await expect.poll(() => pending(page)).toBe(0)
    await page.getByLabel('Person name', { exact: true }).fill('Recovery label'); await page.getByRole('button', { name: 'Create Person (online)' }).click()
    await page.getByLabel('Saved record', { exact: true }).selectOption({ index: 2 }); await page.getByLabel('Add Person as subject').selectOption({ label: 'Recovery label' })
    const download = page.waitForEvent('download'); await page.getByRole('button', { name: 'Download local backup', exact: true }).click()
    const stream = await (await download).createReadStream(); const parts: Buffer[] = []; for await (const part of stream!) parts.push(Buffer.from(part))
    const data = JSON.parse(Buffer.concat(parts).toString('utf8'))
    expect(data.people).toEqual(expect.arrayContaining([expect.objectContaining({ displayName: 'Recovery label' })]))
    const original = await localState(page)
    service = await startRecoveryServer(data)
    const copy = await recovered.newPage()
    const api: string[] = []; recovered.on('request', r => { if (new URL(r.url()).pathname.startsWith('/api/')) api.push(r.url()) })
    copy.on('dialog', dialog => dialog.accept())
    await copy.goto(service.url); await expect(copy.getByRole('link', { name: 'Inspect recovered workouts', includeHidden: true })).toBeHidden()
    await copy.getByRole('button', { name: 'Recover into new local database' }).click()
    await expect(copy.locator('#result')).toContainText('"syncEnabled": false')
    const state = await localState(copy)
    expect(state.plans).toEqual(data.plans); expect(state.sessions).toEqual(data.sessions); expect(state.syncPeople).toEqual(data.people)
    expect(state.syncOutbox).toEqual([]); expect(state.syncSettings).toEqual([expect.objectContaining({ enabled: false, phase: 'local', cursor: null, deviceId: expect.not.stringMatching(data.settings.deviceId) })])
    expect(state.syncBackups).toEqual([expect.objectContaining({ source: data })])
    await copy.getByRole('button', { name: 'Recover into new local database' }).click(); await expect(copy.locator('#result')).toContainText('Recovery refused')
    expect(await localState(copy)).toEqual(state)
    await copy.getByRole('link', { name: 'Inspect recovered workouts' }).click()
    await copy.getByRole('button', { name: /DEMO .*completed/ }).click()
    await expect(copy.getByRole('heading', { name: 'Workout finished' })).toBeVisible()
    await expect(copy.locator('.actual-fields')).toHaveCount(0)
    await copy.waitForTimeout(2500); expect(api).toEqual([])
    // Source history is never read/written by the recovery server itself.
    expect((await localState(page)).sessions).toEqual(original.sessions)
  } finally { await source.close(); await recovered.close(); await service?.close() }
})

test('only explicit save converts a synced freeform plan and its results round-trip through Sheets and sync', async ({ page, context, browser }, info) => {
  const date = '2031-04-07'
  const action = (name: string) => page.getByRole('button', { name, exact: true })
  const runner = page.getByRole('region', { name: 'Current session' })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('./')
  await connect(page)
  await page.getByLabel('Workout date').fill(date)
  await action('Import from Google Sheets').click()
  const week = await readFile('tests/fixtures/leg-prescriptions.tsv', 'utf8')
  await page.getByLabel('Paste Google Sheets cells').fill(week.split(/\r?\n/).slice(0, 2).join('\n'))
  await action('Preview import').click()
  await action('Review and edit exercises').click()
  // Recreate the older importer's stored representation via the ordinary editor.
  await page.getByLabel('Goblet squat set 1 target type').selectOption('freeform')
  await page.getByLabel('Goblet squat set 1 performance').fill('21 lbx10')
  await action('Confirm import').click()
  await expect(page.getByText(/Workout plan imported/)).toBeVisible()
  await expect.poll(() => pending(page)).toBe(0)
  await page.reload()
  await page.getByLabel('Workout date').fill(date)
  const legacy = (await localState(page)).plans
  expect(legacy).toContainEqual(expect.objectContaining({ workoutDate: date, exercises: [
    expect.objectContaining({ prescription: [{ kind: 'freeform', value: '21 lbx10' }, { kind: 'weight', pounds: 25, reps: 8 }] }),
  ] }))
  await action('Edit this date').click()
  await expect(page.getByText(/Recognized sets in freeform text/)).toBeVisible()
  await expect(page.getByLabel('Goblet squat set 1 pounds')).toHaveValue('21')
  await expect(page.getByLabel('Goblet squat set 1 reps')).toHaveValue('10')
  await page.locator('.day-editor').screenshot({ path: info.outputPath('conversion.png') })
  await action('Cancel').click()
  expect(await localState(page)).toMatchObject({ plans: legacy, sessions: [], syncOutbox: [] })
  await action('Edit this date').click()
  await action('Save workout plan').click()
  await expect(page.getByText('Workout plan saved.')).toBeVisible()
  await expect.poll(() => pending(page)).toBe(0)
  const plans = (await localState(page)).plans
  expect(plans).not.toEqual(legacy)
  await action('Start Workout').click()
  await confirmAction(page, 'Save session')
  await expect(page.getByText('Saved on this device.')).toBeVisible()
  await expect.poll(() => pending(page)).toBe(0)
  await retry(page)
  await expect(page.locator('.sync-state')).toHaveText('Synced')
  await expect(runner.getByRole('progressbar')).toHaveAttribute('value', '0')
  await expect(runner.getByLabel('Goblet squat set 1 pounds')).toHaveValue('21')
  await expect(runner.getByLabel('Goblet squat set 1 reps')).toHaveValue('10')
  const checkpoint = (await localState(page)).sessions[0] as Session
  expect(checkpoint.exercises[0].sets).toEqual([])
  expect(checkpoint.guidance!.sets[0].every(set => !set.outcome)).toBe(true)
  await action('Next Set').click()
  await runner.getByLabel('Goblet squat set 2 pounds').fill('26.5')
  await action('Review Workout').click()
  await confirmAction(page, 'Finish Workout')
  await expect(page.getByText('Saved and completed on this device.')).toBeVisible()
  await expect.poll(() => pending(page)).toBe(0)
  const completed = (await localState(page)).sessions
  await action('Back to plan').click()
  await action('Copy for Sheets').click()
  await expect(page.getByText('Rows copied.')).toBeVisible()
  const cells = (await page.evaluate(() => navigator.clipboard.readText())).trimEnd().split('\t')
  expect(cells.slice(3, 6)).toEqual(['Goblet squat', '21 lb×10 | 25 lb×8', '21 lb×10 | 26.5 lb×8'])
  expect(cells[11]).toBe('Keep your whole foot planted.')
  for (const period of ['Day', 'Week']) {
    await action('Export ' + period).click()
    await action('Google Sheets (TSV)').click()
    await expect(page.getByRole('dialog').getByRole('cell')).toHaveText(cells)
    await action('Close').click()
  }
  const reader = await browser.newPage()
  try {
    await reader.goto('./')
    await connect(reader)
    await reader.getByLabel('Workout date').fill(date)
    await reader.getByRole('button', { name: /2031-04-07.*completed/ }).click()
    await expect(reader.getByRole('region', { name: 'Workout finished' })).toContainText('26.5 lb × 8')
    expect(await localState(reader)).toMatchObject({ plans, sessions: completed, syncOutbox: [] })
  } finally { await reader.close() }
})

test('a guided Thursday from the weekly example survives checkpoints, sync and Sheets export at 320px', async ({ page, context, browser }, info) => {
  const week = await readFile(new URL('../../docs/examples/weekly-workout.tsv', import.meta.url), 'utf8')
  const date = '2031-04-10'
  const action = (name: string) => page.getByRole('button', { name, exact: true })
  const runner = page.getByRole('region', { name: 'Current session' })
  const progress = runner.getByRole('progressbar')
  const draft = () => page.evaluate(key => localStorage.getItem(key), draftKey)
  const capture = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await runner.screenshot({ path: info.outputPath(name + '.png') })
  }
  const checkpoint = async () => {
    await confirmAction(page, 'Save session')
    await expect(page.getByText('Saved on this device.')).toBeVisible()
    await expect.poll(() => pending(page)).toBe(0)
    await page.evaluate(() => {
      for (let i = 0; i < 2; i++) window.dispatchEvent(new CustomEvent('workout-storage', { detail: { type: 'refresh' } }))
    })
    const exchange = page.waitForResponse(response => response.url().endsWith('/exchange') && response.ok())
    await retry(page)
    await exchange
    await expect(page.locator('.sync-state')).toHaveText('Synced')
    expect(await draft()).toBeNull()
    return (await localState(page)).sessions[0] as Session
  }

  await page.setViewportSize({ width: 320, height: 740 })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/apps/workout/')
  await connect(page)
  await page.getByText('Advanced sync settings', { exact: true }).click()
  await page.getByLabel('Workout date').fill('2031-04-07')
  await action('Import from Google Sheets').click()
  await page.getByLabel('Paste Google Sheets cells').fill(week)
  await action('Preview import').click()
  await expect(page.getByText('7 plans · 10 rows · 18 sets')).toBeVisible()
  await action('Review and edit exercises').click()
  await action('Confirm week import').click()
  await expect(page.getByText('Imported 7 workout plans.')).toBeVisible()
  await expect.poll(() => pending(page)).toBe(0)
  await page.getByLabel('Workout date').fill(date)
  await page.getByText('Exercise instructions for Floor press').click()
  await expect(page.getByText('Lower slowly to the floor.')).toBeVisible()
  await page.locator('.plan-preview').screenshot({ path: info.outputPath('01-plan.png') })
  const plans = (await localState(page)).plans
  await action('Start Workout').click()
  await expect(runner.getByText(/Suggested from the plan/)).toBeVisible()
  await expect(runner.getByLabel('Floor press set 1 pounds')).toHaveValue('15')
  await expect(runner.getByLabel('Floor press set 1 reps')).toHaveValue('10')
  await expect(progress).toHaveAttribute('value', '0')
  await capture('02-suggestions')
  const before = await draft()
  const peek = runner.getByText('Up next', { exact: true })
  await peek.click()
  await expect(runner.getByRole('definition')).toHaveText(['15 lb × 10', '20 lb × 8', 'P8 × 12', 'P9 × 10'])
  await capture('03-up-next')
  await peek.click()
  await expect(progress).toHaveAttribute('value', '0')
  await expect(runner.getByLabel('Floor press set 1 pounds')).toHaveValue('15')
  expect(await draft()).toBe(before)
  expect(await localState(page)).toMatchObject({ plans, sessions: [], syncOutbox: [] })

  await action('Next Set').click()
  await expect(progress).toHaveAttribute('value', '1')
  const pounds = runner.getByLabel('Floor press set 2 pounds')
  await expect(pounds).toHaveValue('20')
  await pounds.fill('22.5')
  await expect(runner.getByLabel('Floor press set 2 reps')).toHaveValue('8')
  await capture('04-edited')
  const edited = await checkpoint()
  expect(edited.exercises[0].sets).toEqual([{ kind: 'weight', pounds: 15, reps: 10 }, { kind: 'weight', pounds: 22.5, reps: 8 }])
  await expect(pounds).toHaveValue('22.5')
  await expect(progress).toHaveAttribute('value', '2')
  await capture('05-confirmed')
  await action('Next Exercise').click()
  const untouched = await checkpoint()
  expect(untouched.actualsStartEmpty).toBe(true)
  expect(untouched).not.toHaveProperty('suggestDatedActuals')
  expect(untouched.exercises[1].sets).toEqual([])
  expect(untouched.guidance!.sets[1].every(set => !set.outcome)).toBe(true)
  await expect(runner.getByLabel('Leg extension set 1 machine position')).toHaveValue('P8')
  await expect(runner.getByLabel('Leg extension set 1 reps')).toHaveValue('12')
  await expect(progress).toHaveAttribute('value', '2')
  await capture('06-refreshed')
  await action('Next Set').click()
  await expect(runner.getByLabel('Leg extension set 2 machine position')).toHaveValue('P9')
  await expect(runner.getByLabel('Leg extension set 2 reps')).toHaveValue('10')
  await action('Review Workout').click()
  await confirmAction(page, 'Finish Workout')
  await expect(page.getByText('Saved and completed on this device.')).toBeVisible()
  await expect.poll(() => pending(page)).toBe(0)
  const completed = (await localState(page)).sessions
  await page.reload()
  await page.getByLabel('Workout date').fill(date)
  await page.getByRole('button', { name: /2031-04-10.*completed/ }).click()
  await expect(runner.getByRole('listitem')).toHaveText([
    /15 lb × 10.*Planned 15 lb × 10/, /22\.5 lb × 8.*Planned 20 lb × 8/,
    /P8 × 12.*Planned P8 × 12/, /P9 × 10.*Planned P9 × 10/,
  ])
  await capture('07-history')
  await action('Back to plan').click()
  await action('Copy for Sheets').click()
  await expect(page.getByText('Rows copied.')).toBeVisible()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  const rows = copied.trimEnd().split(/\r?\n/).map(row => row.split('\t'))
  expect(rows.map(row => [row[3], row[4], row[5], row[11]])).toEqual([
    ['Floor press', '15 lb×10 | 20 lb×8', '15 lb×10 | 22.5 lb×8', 'Lower slowly to the floor.'],
    ['Leg extension', 'P8×12 | P9×10', 'P8×12 | P9×10', 'Keep your back against the pad.'],
  ])
  for (const period of ['Day', 'Week']) {
    await action('Export ' + period).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('article')).toContainText('Actual 22.5 lb × 8')
    await action('Google Sheets (TSV)').click()
    await expect(dialog.getByRole('cell')).toHaveText(rows.flat())
    await action('Close').click()
  }

  const reader = await browser.newPage()
  try {
    await reader.goto('/apps/workout/')
    await connect(reader)
    await reader.getByLabel('Workout date').fill(date)
    await reader.getByRole('button', { name: /2031-04-10.*completed/ }).click()
    await expect(reader.getByRole('region', { name: 'Workout finished' })).toContainText('22.5 lb × 8')
    expect(await localState(reader)).toMatchObject({ plans, sessions: completed, syncOutbox: [] })
  } finally { await reader.close() }
})

test('a week imported on desktop and completed on mobile reaches a fresh reader and both Sheets reports', async ({ browser }) => {
  const desktop = await browser.newContext()
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const reader = await browser.newContext()
  const date = '2031-04-08'
  const cue = 'Stay tall. '.repeat(5_900)
  try {
    const pc = await desktop.newPage()
    await pc.goto('/apps/workout/')
    await connect(pc)
    await pc.getByLabel('Workout date').fill(date)
    await pc.getByRole('button', { name: 'Import from Google Sheets' }).click()
    const sheet = [
      ['CURRENT WEEK', '', 'Tue', 'Goblet squat', '20 lb×8', '', '', '', '', '', '', 'a'.repeat(65_176)],
      ['CURRENT WEEK', '', 'Sun', 'Side plank', '25 sec per side', '', '', '', '', '', '', 'Stack your hips.'],
    ].map(row => row.join('\t')).join('\n')
    await pc.getByLabel('Paste Google Sheets cells').fill(sheet)
    await pc.getByRole('button', { name: 'Preview import' }).click()
    await pc.getByRole('button', { name: 'Review and edit exercises' }).click()
    const confirm = pc.getByRole('button', { name: 'Confirm week import' })
    await confirm.click()
    await expect(pc.getByRole('alert')).toContainText('65,718 bytes')
    expect((await localState(pc)).plans).toEqual([demoPlan])
    expect(await pending(pc)).toBe(0)
    await pc.locator('summary').filter({ hasText: 'Tue · 2031-04-08' }).click()
    await pc.getByText('Exercise instructions for Goblet squat', { exact: true }).click()
    const instructions = pc.getByLabel('Exercise Instructions for Goblet squat')
    expect(await instructions.inputValue()).toHaveLength(65_176)
    await instructions.fill(cue)
    await confirm.click()
    await expect(pc.getByText('Imported 2 workout plans.')).toBeVisible()
    await expect.poll(() => pending(pc)).toBe(0)

    const phone = await mobile.newPage()
    await phone.goto('/apps/workout/')
    await connect(phone)
    await phone.getByLabel('Workout date').fill(date)
    await phone.getByRole('button', { name: 'Start Workout' }).click()
    expect(await phone.locator('.guide-card .exercise-instructions p').textContent()).toBe(cue)
    await phone.getByLabel('Goblet squat set 1 pounds').fill('22.5')
    await phone.getByLabel('Goblet squat set 1 reps').fill('10')
    await phone.getByRole('button', { name: 'Review Workout' }).click()
    await confirmAction(phone, 'Finish Workout')
    await expect(phone.getByText('Workout finished')).toBeVisible()
    await expect.poll(() => pending(phone)).toBe(0)
    await expect(phone.locator('.sync-state')).toHaveText('Synced')

    const restored = await reader.newPage()
    await restored.goto('/apps/workout/')
    await connect(restored)
    await restored.getByLabel('Workout date').fill(date)
    await expect(restored.getByRole('button', { name: 'Copy for Sheets' })).toBeVisible()
    for (const period of ['Day', 'Week']) {
      await restored.getByRole('button', { name: 'Export ' + period }).click()
      const dialog = restored.getByRole('dialog')
      await dialog.getByRole('button', { name: 'Google Sheets (TSV)' }).click()
      const cells = dialog.getByRole('cell')
      await expect(cells.nth(5)).toHaveText('22.5 lb×10')
      expect(await cells.last().textContent()).toBe(cue)
      await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    }
  } finally { await Promise.all([desktop.close(), mobile.close(), reader.close()]) }
})

test('importing tomorrow on a signed-in PC appears on opening the signed-in phone', async ({ browser }) => {
  const pc = await browser.newContext()
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const date = '2026-12-02'
  try {
    // Reuse real household cookies from outside the Workout app on both devices.
    for (const ctx of [pc, phone]) {
      const res = await ctx.request.post('/api/v1/auth/household-login', {
        headers: { Origin: 'http://127.0.0.1:5174' }, data: { password },
      })
      expect(res.ok()).toBe(true)
    }
    const desktop = await pc.newPage()
    await desktop.goto('/apps/workout/')
    await expect(desktop.locator('.sync-state')).toHaveText('Synced')
    await desktop.getByLabel('Workout date').fill(date)
    await desktop.getByLabel('Workout weekday').selectOption('3')
    await desktop.getByRole('button', { name: 'Import from Google Sheets' }).click()
    await desktop.getByLabel('Paste Google Sheets cells').fill(['CURRENT WEEK', date, 'Wed', 'Side plank', '35 sec per side', '', '', '', '', ''].join('\t'))
    await desktop.getByRole('button', { name: 'Preview import' }).click()
    await desktop.getByRole('button', { name: 'Review and edit exercises' }).click()
    await desktop.getByRole('button', { name: 'Confirm import' }).click()
    await expect(desktop.getByText(/Workout plan imported/)).toBeVisible()
    const mobile = await phone.newPage()
    await mobile.goto('/apps/workout/')
    await mobile.getByLabel('Workout date').fill(date)
    await mobile.getByRole('navigation', { name: 'Workout calendar' }).getByRole('button', { name: /Imported workout/ }).click()
    await expect(mobile.getByText('35 sec per side', { exact: true })).toBeVisible()
    for (const page of [desktop, mobile]) {
      await expect(page.locator('.sync-state')).toHaveText('Synced')
      await expect(page.locator('.sync-panel')).not.toHaveAttribute('open', '')
    }
    const [a, b] = await Promise.all([localState(desktop), localState(mobile)])
    expect(a.plans).toEqual(b.plans)
    const [local, remote] = [a, b].map(state => state.syncSettings[0] as { deviceId: string; spaceId: string })
    expect(local.deviceId).not.toBe(remote.deviceId)
    expect(local.spaceId).toBe(remote.spaceId)
  } finally { await pc.close(); await phone.close() }
})
