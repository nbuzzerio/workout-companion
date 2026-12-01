import { useEffect, useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { runningCommit, runningRelease, useReleaseStatus } from './release-status'

export function PwaStatus({ canReload }: { canReload: boolean }) {
  const status = useReleaseStatus()
  const [activated, setActivated] = useState(false)
  const [requested, setRequested] = useState(false)
  const [error, setError] = useState('')
  const { needRefresh: [needRefresh], offlineReady: [offlineReady], updateServiceWorker } = useRegisterSW({
    onNeedReload: () => setActivated(true),
  })
  // A sibling tab can activate the worker. Only the tab that requested the
  // update reloads, after its editors have finished saving.
  useEffect(() => { if (activated && requested && canReload) location.reload() }, [activated, requested, canReload])
  useEffect(() => {
    if (status !== 'outdated') return
    void navigator.serviceWorker?.getRegistration().then(reg => reg?.update()).catch(() => {})
  }, [status])
  useEffect(() => {
    if (needRefresh && requested && canReload && !activated) {
      void updateServiceWorker(true).catch(() => { setRequested(false); setError('Reconnect and retry the update.') })
    }
  }, [needRefresh, requested, canReload, activated, updateServiceWorker])
  async function update() {
    setError('')
    try {
      if (activated) { location.reload(); return }
      if (needRefresh) { setRequested(true); return }
      const registration = await navigator.serviceWorker?.getRegistration()
      if (!registration || !navigator.serviceWorker.controller) { setActivated(true); setRequested(true); return }
      setRequested(true)
      await registration.update()
      if (!registration.installing && !registration.waiting) {
        // Another tab may already have activated the deployed worker.
        setActivated(true); setRequested(true)
      }
    } catch { setError('Update download failed. Reconnect and try again. Your saved changes are queued.') }
  }
  // The production release ID embeds the GitHub run and attempt after the SHA.
  const version = runningRelease?.replace(`${runningCommit}-`, '') ?? 'local'
  return <>
    <p className="measurement-note" title={runningCommit}>Version {version} · Git {runningCommit?.slice(0, 12)}</p>
    {needRefresh || activated || status === 'outdated' ? <aside className="demo" aria-label="App update">
      <span>{canReload ? 'An app update is available.' : 'An app update is ready. Save or discard your changes before updating.'}</span>
      <button disabled={!canReload} onClick={() => void update()}>Reload to update</button>
      {error && <p role="alert">{error}</p>}
    </aside> : offlineReady && <p className="measurement-note">Ready for offline use on this device.</p>}
  </>
}
