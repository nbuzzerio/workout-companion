import { expect, test, type Page, type Request, type Response } from '@playwright/test'
import { appConfig } from '../../config/app.ts'
import type { V2Request, RemoteSnapshot, Outcome } from '../../src/sync-g1.ts'
import type { JournalEntry } from '../../src/journal.ts'
import type { Session } from '../../src/workouts.ts'
import { confirmAction } from '../support/confirmation.ts'

const approvedFingerprint = '48cb50e88b935e7f28d668b20ca0071be802106a4f3436525363cb51e232b228'
const date = '2026-11-23'
const workoutEndpoint = '/api/v1/apps/workout'
const syncState = (page: Page) => page.locator('.sync-state')
const journal = (page: Page) => page.getByRole('region', { name: 'Daily journal' })
const report = (page: Page) => page.getByRole('article', { name: 'Weekly training report' })
type PageData = { results: Outcome[]; changes: RemoteSnapshot[]; hasMore: boolean }

function qualification() {
  const origin = process.env.WORKOUT_G1_QUALIFICATION_ORIGIN
  const secret = process.env.WORKOUT_G1_QUALIFICATION_PASSWORD
  const space = process.env.WORKOUT_G1_QUALIFICATION_SPACE
  const url = origin && new URL(origin)
  if (!url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.href !== `${url.origin}/` ||
    !secret || !space || process.env.WORKOUT_G1_QUALIFICATION_FINGERPRINT !== approvedFingerprint) {
    throw new Error('Use the Studio-provisioned loopback G1 fixture with its approved fingerprint, disposable password and personal Space name.')
  }
  return { origin: url.origin, home: url.origin + appConfig.basePath, secret, space }
}

async function connect(page: Page, { home, secret, space }: ReturnType<typeof qualification>) {
  await page.goto(home)
  await page.getByLabel('Password', { exact: true }).fill(secret)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const choice = page.getByLabel('Personal Space', { exact: true })
  await expect(syncState(page)).toHaveText(/^(Synced|Choose a personal space)$/, { timeout: 20_000 })
  if (await choice.isVisible()) {
    await choice.selectOption({ label: space })
    await page.getByRole('button', { name: 'Use this space', exact: true }).click()
  }
  await expect(syncState(page)).toHaveText('Synced')
  await page.getByText('Advanced sync settings', { exact: true }).click()
  await expect(page.getByLabel('Synchronization settings')).toContainText(space)
  await page.getByText('Advanced sync settings', { exact: true }).click()
}

function exchangeBody(request: Request, origin: string): V2Request | undefined {
  if (request.url() === `${origin}${workoutEndpoint}/exchange` && request.method() === 'POST') return request.postDataJSON()
}

async function acceptedWrite(page: Page, origin: string, kind: 'session' | 'journal', save: () => Promise<void>) {
  // Collect the app's automatic upload from before Save. Check dispatch and
  // response separately so a suppressed upload and a transport error differ.
  let request: Request | undefined
  const observe = (candidate: Request) => {
    if (exchangeBody(candidate, origin)?.changes.some(op => op.kind === kind)) request ??= candidate
  }
  page.on('request', observe)
  try {
    await save()
    await expect.poll(async () => request ? 'sent' : `waiting (${await syncState(page).innerText()})`, {
      message: `The saved ${kind} must trigger an automatic exchange`, timeout: 20_000,
    }).toBe('sent')
  } finally {
    page.off('request', observe)
  }
  if (!request) throw new Error(`Workout did not send the ${kind} exchange.`)
  const response = await request.response()
  if (!response) throw new Error(`The ${kind} exchange failed before receiving an HTTP response: ${request.failure()?.errorText ?? 'no response'}`)
  const sent = exchangeBody(request, origin)!
  const op = sent.changes.find(op => op.kind === kind)!
  const body = await response.json().catch(() => null)
  expect(response.ok(), `${kind} exchange returned HTTP ${response.status()} (${body?.error?.code ?? 'no error code'})`).toBe(true)
  expect(body, `${kind} exchange returned a JSON page`).not.toBeNull()
  const receipt = body as PageData
  expect(sent).toMatchObject({ protocolVersion: 2, reader: 2, writer: 2 })
  expect(receipt.results.find(result => result.operationId === op.operationId), `G1 outcome for ${kind} ${op.recordId}`)
    .toMatchObject({ operationId: op.operationId, status: 'accepted', serverVersion: '1' })
  await expect.poll(async () => (await records<{ id: string }>(page, 'syncOutbox')).some(row => row.id === op.operationId), {
    message: `Workout must commit the ${kind} receipt and retire its queued operation`,
  }).toBe(false)
  await expect(syncState(page)).toHaveText('Synced')
  return { sent, op, receipt }
}

async function records<T>(page: Page, storeName: string): Promise<T[]> {
  return page.evaluate(({ database, storeName }) => new Promise((resolve, reject) => {
    const open = indexedDB.open(database)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction(storeName)
      const read = tx.objectStore(storeName).getAll()
      read.onsuccess = () => resolve(read.result)
      read.onerror = () => reject(read.error)
      tx.oncomplete = () => db.close()
      tx.onabort = () => db.close()
    }
  }), { database: appConfig.databaseName, storeName })
}

test('Studio G1 accepts a signed-in Workout V2 save, read by a different device and retained offline', async ({ browser }, info) => {
  test.setTimeout(120_000)
  const fixture = qualification()
  const writerContext = await browser.newContext()
  const readerContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const traffic: { device: string; path: string; status: number | string; protocol?: number; kinds?: string[] }[] = []
  try {
    const writer = await writerContext.newPage()
    const observe = (device: string, request: Request, status: number | string) => {
      const url = new URL(request.url())
      if (url.origin !== fixture.origin || !url.pathname.startsWith('/api/v1/')) return
      const sent = exchangeBody(request, fixture.origin)
      traffic.push({ device, path: url.pathname, status, ...(sent && { protocol: sent.protocolVersion, kinds: sent.changes.map(op => op.kind) }) })
    }
    writer.on('response', response => observe('writer', response.request(), response.status()))
    writer.on('requestfailed', request => observe('writer', request, request.failure()?.errorText ?? 'request failed'))
    await connect(writer, fixture)
    const capability = await writer.request.get(fixture.origin + workoutEndpoint + '/sync-capabilities')
    await expect(capability).toBeOK()
    const capabilities = await capability.json()
    const policy = capabilities.policy ?? capabilities
    expect(capabilities).toMatchObject({ protocols: expect.arrayContaining([2]), genericWrites: true })
    expect(policy).toMatchObject({ minReader: 2, minWriter: 2 })

    await writer.getByLabel('Workout date').fill(date)
    await writer.getByLabel('Workout weekday').selectOption('1')
    await writer.getByRole('button', { name: 'Start Workout', exact: true }).click()
    const { sent, op, receipt } = await test.step('Save a guided session and verify the G1 receipt', () =>
      acceptedWrite(writer, fixture.origin, 'session', async () => {
        await confirmAction(writer, 'Save session')
        await expect(writer.getByText('Saved on this device.', { exact: true })).toBeVisible()
      }))

    const reader = await readerContext.newPage()
    const readPages: Response[] = []
    reader.on('response', response => {
      observe('reader', response.request(), response.status())
      if (exchangeBody(response.request(), fixture.origin) && response.ok()) readPages.push(response)
    })
    reader.on('requestfailed', request => observe('reader', request, request.failure()?.errorText ?? 'request failed'))
    const pages = () => Promise.all(readPages.map(async response => ({ sent: response.request().postDataJSON() as V2Request, data: await response.json() as PageData })))
    await connect(reader, fixture)
    const download = (await pages()).find(({ data }) => data.changes.some(row => row.kind === 'session' && row.recordId === op.recordId))
    expect(download, 'A live exchange on the second device returned the signed-in session').toBeDefined()
    const { sent: read, data } = download!
    const snapshot = data.changes.find(row => row.kind === 'session' && row.recordId === op.recordId)!
    expect(read).toMatchObject({ protocolVersion: 2, changes: [], spaceId: sent.spaceId })
    expect(read.deviceId).not.toBe(sent.deviceId)
    expect(snapshot).toMatchObject({ deviceId: sent.deviceId, value: { id: op.recordId, date, status: 'active', guidance: { cursor: 0 } } })
    const selectedSession = async () => (await records<Session>(reader, 'sessions')).filter(row => row.id === op.recordId)
    expect(await selectedSession()).toEqual([snapshot.value])
    await reader.getByLabel('Workout date').fill(date)
    await expect(reader.getByRole('complementary', { name: 'Saved sessions' })).toContainText(`${date} · active`)

    const journalDescriptor = policy.collections?.find((item: { kind: string }) => item.kind === 'journal')
    let journalReadback: RemoteSnapshot | undefined
    if (process.env.WORKOUT_G1_EXPECT_JOURNAL === '1') {
      expect(journalDescriptor).toMatchObject({ kind: 'journal', identity: 'id', maxBytes: 65536, resurrection: false })
      await writer.reload()
      const back = writer.getByRole('button', { name: 'Back to plan', exact: true })
      if (await back.isVisible()) await back.click()
      await writer.getByLabel('Workout date').fill(date)
      await writer.getByText('Advanced sync settings', { exact: true }).click()
      const label = 'Synthetic G1 Journal'
      await writer.getByLabel('Person name').fill(label)
      await writer.getByRole('button', { name: 'Create Person (online)', exact: true }).click()
      await journal(writer).getByLabel('Journal person').selectOption({ label })
      await journal(writer).getByRole('button', { name: 'Add entry', exact: true }).click()
      const editor = writer.getByRole('dialog', { name: 'Daily journal' })
      await editor.getByLabel('Journal notes').fill('Synthetic G1 readback note.')
      await editor.getByLabel('Energy', { exact: true }).selectOption('4')
      const { op: journalOp } = await test.step('Save a linked journal entry and verify the G1 receipt', () =>
        acceptedWrite(writer, fixture.origin, 'journal', async () => {
          await editor.getByRole('button', { name: 'Save entry' }).click()
          await expect(journal(writer)).toContainText('Synthetic G1 readback note.')
        }))
      await reader.getByRole('button', { name: 'Sync', exact: true }).click()
      await expect.poll(async () => (await records<JournalEntry>(reader, 'journals')).some(row => row.notes === 'Synthetic G1 readback note.')).toBe(true)
      await expect(syncState(reader)).toHaveText('Synced')
      const journalPage = (await pages()).find(({ data }) => data.changes.some(row => row.kind === 'journal' && row.recordId === journalOp.recordId))
      expect(journalPage, 'A live exchange on the second device returned the linked journal').toBeDefined()
      expect(journalPage!.sent.deviceId).toBe(read.deviceId)
      journalReadback = journalPage!.data.changes.find(row => row.kind === 'journal' && row.recordId === journalOp.recordId)!
      await journal(reader).getByLabel('Journal person').selectOption({ label })
      await expect(journal(reader)).toContainText('Synthetic G1 readback note.')
      await expect(journal(reader)).toContainText('4 · High')
      for (const page of [writer, reader]) {
        await page.getByRole('button', { name: 'Export Week' }).click()
        await expect(report(page)).toContainText('Synthetic G1 readback note.')
      }
      expect(await report(reader).innerText()).toBe(await report(writer).innerText())
    }

    const readPageSummaries = (await pages()).map(({ data }) => ({ count: data.changes.length, hasMore: data.hasMore }))
    await reader.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    await reader.reload()
    await expect.poll(() => reader.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    await readerContext.setOffline(true)
    await reader.reload()
    await expect(syncState(reader)).toHaveText('Offline')
    expect(await selectedSession()).toEqual([snapshot.value])
    await reader.getByLabel('Workout date').fill(date)
    await expect(reader.getByRole('complementary', { name: 'Saved sessions' })).toContainText(`${date} \u00b7 active`)
    if (journalReadback) {
      expect(await records<JournalEntry>(reader, 'journals')).toContainEqual(expect.objectContaining({ notes: 'Synthetic G1 readback note.', energy: 4 }))
      await expect(journal(reader).getByText('Synthetic G1 readback note.', { exact: true })).toHaveCount(1)
      await expect(journal(reader)).toContainText('4 \u00b7 High')
    }
    await info.attach('workout-g1-signed-in-write-and-independent-readback', { contentType: 'application/json', body: JSON.stringify({
      fingerprint: approvedFingerprint, capabilities, accepted: receipt.results, operation: op,
      writerDeviceId: sent.deviceId, readerDeviceId: read.deviceId, spaceId: read.spaceId, snapshot,
      readPages: readPageSummaries,
      offlineReloaded: true, journalReadback: journalReadback ?? null,
    }, null, 2) })
  } finally {
    await info.attach('workout-g1-exchange-statuses', { contentType: 'application/json', body: JSON.stringify(traffic, null, 2) })
    await Promise.all([writerContext.close(), readerContext.close()])
  }
})
