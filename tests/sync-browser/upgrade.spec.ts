import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { dirname, resolve, join } from 'node:path'
import { build, preview, type PreviewServer } from 'vite'
import { fixture, password } from '../support/local-service.mjs'

const base = '/apps/workout/'
const port = 18574
const origin = `http://127.0.0.1:${port}`

const buildRoots: string[] = []
async function buildRoot() {
  const dir = await mkdtemp(resolve('node_modules', '.workout-upgrade-'))
  buildRoots.push(dir)
  return dir
}
test.afterEach(async () => {
  for (const dir of buildRoots.splice(0)) {
    if (dirname(dir) !== resolve('node_modules')) throw new Error('Unexpected fixture directory')
    await rm(dir, { recursive: true, force: true })
  }
})

async function historicalBuild(commit: string) {
  // Extract only the static app inputs. Never check out or modify the worktree.
  const root = await buildRoot()
  const archive = join(root, 'source.tar')
  execFileSync('git', ['archive', '--format=tar', '-o', archive, commit, 'src', 'config', 'public', 'index.html', 'package.json', 'vite.config.ts'])
  execFileSync('tar', ['-xf', archive, '-C', root])
  await build({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'warn' })
  return join(root, 'dist')
}

async function deviceState(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok, fail) => {
      const r = indexedDB.open('workout-companion')
      r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error)
    })
    const tx = db.transaction(['syncSettings', 'syncOutbox', 'plans', 'sessions'])
    const rows = (name: string) => new Promise<unknown[]>((ok, fail) => {
      const r = tx.objectStore(name).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error)
    })
    const [settings, pending, plans, sessions] = await Promise.all(['syncSettings', 'syncOutbox', 'plans', 'sessions'].map(rows))
    const version = db.version
    db.close()
    return { settings: settings[0] as { deviceId: string; spaceId?: string; principalId?: string }, version, pending, plans, sessions }
  })
}

function staticHost(apiURL: string) {
  let manifestAvailable = true
  let server: PreviewServer | undefined
  async function closeHost() {
    if (!server) return
    if ('closeAllConnections' in server.httpServer) server.httpServer.closeAllConnections()
    await new Promise<void>(ok => server!.httpServer.close(() => ok()))
    server = undefined
  }
  async function serve(outDir: string) {
    await closeHost()
    server = await preview({ base, configFile: false, build: { outDir },
      preview: { host: '127.0.0.1', port, strictPort: true, proxy: { '/api/v1': apiURL } },
      plugins: [{ name: 'test-release-outage', configurePreviewServer(host) {
        host.middlewares.use((req, res, next) => {
          if (!manifestAvailable && req.url === base + 'release.json') res.writeHead(503).end()
          else next()
        })
      } }],
    })
  }
  return { serve, closeHost, setManifestAvailable(value: boolean) { manifestAvailable = value } }
}

test('November 23 → December 1 → fix preserves a bound phone and repairs an unbound PC with queued workouts', async ({ browser }) => {
  test.setTimeout(150_000)
  const november = await historicalBuild('72ed94ab2fbbf45d5da9dcd9c2cf1bfb93ee2930')
  const december = await historicalBuild('6a2e4ccc91d3efbb4d60a55ec9288966c6b6f79b')
  const pss = await fixture(origin)
  const established = pss.space('Established workout space')
  pss.space('Another personal space')
  const pc = await browser.newContext(), phone = await browser.newContext()
  const { serve, closeHost } = staticHost(pss.url)
  async function update(page: Page) {
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update() })
    const apply = page.getByRole('button', { name: 'Reload to update' })
    await Promise.all([page.waitForEvent('load'), apply.click()])
    await expect(page.getByRole('heading', { name: 'One set at a time.' })).toBeVisible()
  }
  try {
    await serve(november)
    const a = await pc.newPage(), b = await phone.newPage()
    for (const page of [a, b]) {
      expect((await page.request.post(origin + '/api/v1/auth/household-login', { headers: { Origin: origin }, data: { password } })).ok()).toBe(true)
      await page.goto(origin + base)
      await page.evaluate(async () => { await navigator.serviceWorker.ready })
      await page.reload()
      await page.getByText('Advanced sync settings', { exact: true }).click()
      await expect(page.getByRole('button', { name: 'Logout and pause sync' })).toBeVisible()
    }
    // Exercise the actual old controls on the bound device.
    await b.getByLabel('Personal Space', { exact: true }).selectOption(established.id)
    const backup = b.waitForEvent('download')
    await b.getByRole('button', { name: 'Download local backup' }).click(); await backup
    await b.getByRole('checkbox').check()
    await b.getByRole('button', { name: 'Connect and download for review' }).click()
    await b.getByRole('button', { name: 'Reconcile downloaded records' }).click()
    await expect(b.locator('.sync-state')).toHaveText('Synced')
    // The PC has the same real household login and a saved workout, but no binding.
    await a.getByRole('button', { name: 'Start Workout' }).click()
    a.once('dialog', dialog => dialog.accept())
    await a.getByRole('button', { name: 'Save session' }).click()
    await expect.poll(async () => (await deviceState(a)).sessions.length).toBe(1)
    await expect(a.locator('.sync-state')).toHaveText('Attention needed')
    const oldPC = await deviceState(a), oldPhone = await deviceState(b)
    expect(oldPC.version).toBe(2)
    expect(oldPC.pending).toHaveLength(2)
    expect(oldPhone.settings.spaceId).toBe(established.id)
    await serve(december)
    await Promise.all([update(a), update(b)])
    const decPC = await deviceState(a), decPhone = await deviceState(b)
    expect(decPC).toEqual({ ...oldPC, version: 3 })
    expect(decPhone.settings).toMatchObject({ spaceId: established.id, principalId: pss.owner, deviceId: oldPhone.settings.deviceId })
    expect(decPhone.plans).toEqual(oldPhone.plans)
    await expect(a.locator('.sync-state')).toHaveText('Attention needed')
    await serve(resolve('dist'))
    await update(a)
    await expect(a.locator('.sync-state')).toHaveText('Synced')
    await update(b)
    await expect(b.locator('.sync-state')).toHaveText('Synced')
    for (const [page, before] of [[a, oldPC], [b, oldPhone]] as const) {
      const state = await deviceState(page)
      expect(state.settings).toMatchObject({ deviceId: before.settings.deviceId, spaceId: established.id, principalId: pss.owner })
      expect(state.sessions).toEqual(oldPC.sessions)
      expect(state.pending).toEqual([])
    }
  } finally { await pc.close(); await phone.close(); await closeHost(); await pss.close() }
})

test('a deployed release change holds queued edits until one safe update, then replays them', async ({ browser }) => {
  test.setTimeout(90_000)
  const root = await buildRoot()
  const prior = join(root, 'dist')
  const release = 'previous-artifact'
  await build({ build: { outDir: prior }, define: { 'import.meta.env.WORKOUT_RELEASE': JSON.stringify(release) }, logLevel: 'warn' })
  execFileSync(process.execPath, [resolve('scripts/release.ts')], { cwd: root, env: { ...process.env, RELEASE_ID: release } })
  const pss = await fixture(origin)
  const context = await browser.newContext()
  const { serve, closeHost, setManifestAvailable } = staticHost(pss.url)
  try {
    await serve(prior)
    expect((await context.request.post(origin + '/api/v1/auth/household-login', { headers: { Origin: origin }, data: { password } })).ok()).toBe(true)
    const page = await context.newPage()
    await page.goto(origin + base)
    await expect(page.locator('.sync-state')).toHaveText('Synced')
    await expect(page.getByText(/Version previous-artifact · Git [a-f0-9]{12}/)).toBeVisible()
    await page.evaluate(async () => { await navigator.serviceWorker.ready })
    await page.reload()
    await expect(page.locator('.sync-state')).toHaveText('Synced')
    await context.setOffline(true)
    await page.getByLabel('Workout weekday').selectOption('1')
    await page.getByRole('button', { name: 'Start Workout' }).click()
    await page.getByRole('button', { name: 'Save session' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'OK' }).click()
    const queued = await deviceState(page)
    expect(queued.pending).toHaveLength(1)
    await serve(resolve('dist'))
    setManifestAvailable(false)
    await context.setOffline(false)
    await expect(page.locator('.sync-state')).toHaveText('Release check unavailable. Retry Sync.')
    expect((await deviceState(page)).pending).toEqual(queued.pending)
    setManifestAvailable(true)
    await page.getByRole('button', { name: 'Sync', exact: true }).click()
    await expect(page.locator('.sync-state')).toHaveText('Update required to sync')
    expect((await deviceState(page)).pending).toEqual(queued.pending)
    expect(pss.db.prepare("SELECT id FROM records WHERE kind='session'").all()).toEqual([])
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Reload to update' }).click()])
    await expect(page.locator('.sync-state')).toHaveText('Synced')
    expect(await deviceState(page)).toMatchObject({ sessions: queued.sessions, pending: [], settings: {
      deviceId: queued.settings.deviceId, spaceId: queued.settings.spaceId, principalId: pss.owner,
    } })
    expect(pss.db.prepare("SELECT id FROM records WHERE kind='session'").all()).toHaveLength(1)
  } finally { await context.close(); await closeHost(); await pss.close() }
})
