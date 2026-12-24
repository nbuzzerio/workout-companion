import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { browserSupport, createBluetoothSource } from './bluetooth-source'
import { createFixture } from './ftms-fixture'
import { MachineDiagnostics } from './MachineDiagnostics'
import { SessionMetrics } from './SessionMetrics'
import { summarize } from './session'
import { createLakePainter, lakeHeight, lakeWidth } from './draw-lake'
import { defaultMotionSettings, motionLimits } from './motion'
import { createScenicRow } from './scenic-row'
import { useRowingFullscreen } from './use-rowing-fullscreen'
import { createVideoPlayer, type VideoStatus } from './video-player'
import './Rowing.css'

const interactive = 'button, input, select, textarea, a[href], summary, label, [contenteditable], [tabindex], [role]'
const openDialog = 'dialog[open], [role="dialog"][aria-modal="true"]'
const videoMessages = {
  loading: 'Loading local video…',
  ready: '',
  buffering: 'Buffering local video…',
  blocked: 'Playback blocked. Retry video while moving or use the 1× preview.',
  error: 'This video could not be played. Check the format or site media policy, try another video or use the lake.',
  ended: 'Video finished. Restart scenery or choose another video.',
  rate: 'This browser rejected the playback speed. Video paused. Try 1× preview or use the lake.',
} satisfies Record<VideoStatus, string>

export function Rowing({ onBack }: { onBack: () => void }) {
  const [row] = useState(createScenicRow)
  const [machine] = useState(() => createBluetoothSource(
    import.meta.env.DEV && new URLSearchParams(location.search).get('rowingFixture') === '1'
      ? createFixture(true).port : browserSupport().port,
  ))
  const [hardware, setHardware] = useState(machine.getSnapshot)
  const [view, setView] = useState(row.read)
  const { phase, machineInput, motion, settings, sampleActive } = view
  const [notice, setNotice] = useState('')
  const [summary, setSummary] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const [quiet, setQuiet] = useState(false)
  const [loop, setLoop] = useState(true)
  const [start, setStart] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [selection, setSelection] = useState<{ file: File; key: number }>()
  const [videoStatus, setVideoStatus] = useState<VideoStatus>('loading')
  const [preview, setPreview] = useState<'off' | 'paused' | 'playing'>('off')
  const [metricsVisible, setMetricsVisible] = useState(true)
  const surface = useRef<HTMLElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const strokeButton = useRef<HTMLButtonElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const player = useRef<ReturnType<typeof createVideoPlayer>>(undefined)
  const painter = useRef<ReturnType<typeof createLakePainter>>(undefined)
  const paintedPosition = useRef(-1)
  const { mode, toggle, toggleFullscreen, closeExpanded } = useRowingFullscreen(surface)

  const present = useCallback((next: typeof view, retry = false) => {
    player.current?.setSpeed(next.motion.speed, retry)
    if (painter.current && next.motion.positionSeconds !== paintedPosition.current) {
      painter.current(next.motion.positionSeconds)
      paintedPosition.current = next.motion.positionSeconds
    }
  }, [])

  const run = useCallback((action: () => void, retry = false) => {
    action()
    const next = row.read()
    present(next, retry)
    setView(next)
  }, [present, row])

  useLayoutEffect(() => {
    title.current?.focus({ preventScroll: true })
    surface.current?.scrollIntoView?.({ block: 'start' })
  }, [])

  const receive = useEffectEvent(() => {
    const next = machine.getSnapshot()
    setHardware(next)
    const previous = row.read()
    const switching = next.connection === 'connected' && (!previous.machineInput || previous.source.id !== next.source.id)
    row.receive(next, !!summary || preview !== 'off' || document.hidden)
    if (switching) {
      setSummary('')
      setPreview('off')
      player.current?.setSpeed(0)
      setNotice('')
    }
    const current = row.read()
    if (current.machineInput) {
      if (preview === 'off') present(current)
      setView(current)
    }
  })

  useEffect(() => {
    const unsubscribe = machine.subscribe(() => receive())
    return () => { unsubscribe(); machine.dispose() }
  }, [machine])

  const monitor = hardware.connection !== 'disconnected' || hardware.packetAgeMs !== undefined
  useEffect(() => {
    if (!monitor) return
    // Keep discovery, age and capture deadlines current even when rowing stops.
    const timer = window.setInterval(() => setHardware(machine.getSnapshot()), 500)
    return () => window.clearInterval(timer)
  }, [machine, monitor])

  useLayoutEffect(() => {
    if (selection && video.current) {
      const controller = createVideoPlayer(video.current, selection.file, setVideoStatus)
      player.current = controller
      return () => {
        controller.dispose()
        player.current = undefined
      }
    }
    if (canvas.current) {
      painter.current = createLakePainter(canvas.current)
      paintedPosition.current = -1
      present(row.read())
      return () => { painter.current = undefined }
    }
  }, [present, row, selection])

  useEffect(() => {
    function suspendPage() {
      machine.stopCapture()
      run(row.suspend)
      player.current?.setSpeed(0)
      setPreview(current => current === 'playing' ? 'paused' : current)
    }
    const handleVisibility = () => { if (document.hidden) suspendPage() }
    const leavePage = () => { suspendPage(); machine.disconnect() }
    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('pagehide', leavePage)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('pagehide', leavePage)
    }
  }, [machine, row, run])

  useEffect(() => {
    if (phase !== 'rowing') return
    let request: number
    let lastReadout = 0

    function frame(at: number) {
      if (document.hidden) {
        run(row.suspend)
        return
      }
      row.tick()
      const next = row.read()
      present(next)
      if (next.phase !== 'rowing' || at - lastReadout >= 100) {
        setView(next)
        lastReadout = at
      }
      if (next.phase === 'rowing') request = window.requestAnimationFrame(frame)
    }

    request = window.requestAnimationFrame(frame)
    return () => window.cancelAnimationFrame(request)
  }, [phase, present, row, run])

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape' && quiet) {
      setQuiet(false)
      return
    }
    if (event.key === 'Escape' && mode === 'expanded') {
      event.preventDefault()
      closeExpanded()
      return
    }
    const target = event.target
    const isStrokeButton = target === strokeButton.current
    // Leave Enter's native activation to the button and suppress repeat strokes.
    if (isStrokeButton && event.key === 'Enter' && event.repeat) event.preventDefault()
    if (machineInput || summary || preview !== 'off' || event.key !== ' ' || event.defaultPrevented || event.nativeEvent.isComposing ||
      !(target instanceof Element) || document.querySelector(openDialog)) return
    if (!isStrokeButton && target !== title.current && target.closest(interactive)) return
    if (isStrokeButton) event.preventDefault()
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    if (!event.repeat && !document.hidden && phase !== 'paused') run(row.stroke, true)
  }

  function changeScene(file?: File) {
    if (file && !file.type.startsWith('video/') && !/\.(webm|mp4|m4v|mov|ogv|mkv)$/i.test(file.name)) {
      setNotice('Choose a local video file, such as WebM or MP4.')
      return
    }
    setNotice('')
    if (preview !== 'off') leavePreview()
    setStart(0)
    setVideoStatus('loading')
    setSelection(current => file ? { file, key: (current?.key ?? 0) + 1 } : undefined)
    title.current?.focus({ preventScroll: true })
    surface.current?.scrollIntoView?.({ block: 'start' })
  }

  function leavePreview() {
    player.current?.setSpeed(0)
    if (machineInput) machine.rebase()
    run(row.endPreview)
    setPreview('off')
  }

  function connect(mode: 'choose' | 'unlisted' | 'reconnect') {
    const reason = browserSupport().reason
    if (reason && !hardware.simulated) { setNotice(reason); return }
    setNotice('')
    void machine.connect(mode)
  }

  function reset() {
    setSummary('')
    setCopyStatus('')
    if (machineInput) machine.rebase()
    run(row.reset)
    player.current?.rewind()
    if (preview === 'playing') setPreview('paused')
    title.current?.focus({ preventScroll: true })
  }

  const linked = hardware.connection === 'connected'
  const connecting = hardware.connection === 'connecting'
  const inputName = hardware.simulated ? 'Simulated FTMS' : 'Machine'
  const linkLabel = connecting ? 'Connecting…' : !linked ? 'Disconnected'
    : hardware.cadence.status === 'stale' ? 'Data stale'
    : hardware.cadence.status === 'missing' ? hardware.rejected
      ? 'Connected · Check rejected packets' : 'Connected · Waiting for strokes' : 'Connected'
  const badge = machineInput || connecting ? inputName + ' · ' + linkLabel : 'Simulation'
  const displaySpeed = preview === 'off' ? motion.speed : preview === 'playing' ? 1 : 0
  const canRetry = preview === 'playing' || (preview === 'off' && motion.speed > 0)
  const videoStopped = selection && ['ended', 'error', 'blocked', 'rate'].includes(videoStatus)

  return <main ref={surface} className="runner rowing" data-display={mode} data-quiet={quiet}
    data-machine={machineInput} aria-labelledby="rowing-title"
    onKeyDown={handleKeyDown} onKeyUp={event => {
      if (event.key === ' ' && event.target === strokeButton.current) event.preventDefault()
    }}>
    <header className="rowing-header">
      <div className="rowing-heading">
        <h1 ref={title} tabIndex={-1} id="rowing-title">Rowing</h1>
        <p className="rowing-simulation" aria-live="polite" data-live={linked && !hardware.simulated}
          data-warning={machineInput && (!linked || hardware.cadence.status === 'stale')}>{badge}</p>
        {hardware.captureLeft > 0 && <span>Capturing · {hardware.captureLeft} s</span>}
      </div>
      <div className="rowing-tools">
        {!quiet && <>
          <button type="button" onClick={() => picker.current?.click()}>{selection ? 'Open another video' : 'Open video'}</button>
          <input ref={picker} type="file" accept="video/*,.webm,.mp4,.m4v,.mov,.ogv,.mkv" hidden onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) changeScene(file)
          }} />
          {selection && <button type="button" onClick={() => changeScene()}>Use lake</button>}
          <button type="button" aria-controls="rowing-metrics" aria-expanded={metricsVisible}
            onClick={() => setMetricsVisible(current => !current)}>{metricsVisible ? 'Hide metrics' : 'Show metrics'}</button>
        </>}
        <button type="button" onClick={() => {
          setQuiet(!quiet)
          title.current?.focus({ preventScroll: true })
        }}>{quiet ? 'Show controls' : 'Hide controls'}</button>
        <button ref={toggle} type="button" aria-pressed={mode !== 'window'}
          onClick={() => void toggleFullscreen()}>{mode === 'window' ? 'Fullscreen' : 'Exit fullscreen'}</button>
        {!quiet && <button type="button" onClick={onBack}>Back to Workout</button>}
      </div>
    </header>
    <div className="rowing-scene" data-dragging={dragging}
      onDragOver={event => {
        event.preventDefault()
        if (event.dataTransfer.types.includes('Files')) setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={event => {
        event.preventDefault()
        setDragging(false)
        const files = event.dataTransfer.files
        if (files.length === 1) changeScene(files[0])
        else setNotice('Drop one local video file onto the scenery.')
      }}>
      {selection
        ? <video key={selection.key} ref={video} aria-label="Local scenic video" playsInline muted loop={loop} preload="auto"
          onEnded={() => setPreview(current => current === 'playing' ? 'paused' : current)} />
        : <canvas ref={canvas} width={lakeWidth} height={lakeHeight} role="img" aria-label="Scenic lake" />}
      {dragging && <span>Drop a local video</span>}
    </div>
    <SessionMetrics view={view} state={hardware} speed={videoStopped ? 0 : displaySpeed} hidden={!metricsVisible || quiet || !!summary} />
    {selection && <p className="rowing-video-status" data-status={videoStatus} aria-live="polite">{videoMessages[videoStatus]}</p>}
    {(notice || hardware.issue) && <p className="rowing-notice" role="alert">{notice || hardware.issue}</p>}
    {summary && !quiet && <section className="rowing-summary" aria-label="Rowing summary">
      <h2>Session summary</h2>
      <p>{summary}</p>
      <div className="rowing-tools">
        <button type="button" className="primary" onClick={reset}>New session</button>
        <button type="button" onClick={async () => {
          try { await navigator.clipboard.writeText(summary); setCopyStatus('Copied') }
          catch { setCopyStatus('Select and copy the summary above.') }
        }}>Copy summary</button>
        <span aria-live="polite">{copyStatus}</span>
      </div>
    </section>}
    {!summary && <div className="rowing-controls">
      {preview === 'off' && <>
        {!machineInput && <button ref={strokeButton} type="button" className="primary rowing-stroke" aria-keyshortcuts="Space"
          aria-describedby="rowing-instructions" disabled={phase === 'paused'} onClick={() => run(row.stroke, true)}>Stroke</button>}
        {!quiet && !selection && !machineInput && <button type="button" onClick={() => {
          run(row.playSample)
          if (phase !== 'paused') strokeButton.current?.focus()
          else title.current?.focus()
        }}>Play sample</button>}
        {!quiet && <button type="button" disabled={phase === 'ready' || (machineInput && !linked)} onClick={() => {
          if (phase === 'paused' && machineInput) machine.rebase()
          run(phase === 'paused' ? row.resume : () => row.pause(Boolean(selection) && !machineInput), true)
        }}>{phase === 'paused' ? 'Resume' : 'Pause'}</button>}
      </>}
      {!quiet && <>
        <button type="button" onClick={reset}>Reset</button>
        {selection && (preview === 'off'
          ? <button type="button" onClick={() => { run(row.beginPreview); setPreview('paused') }}>1× preview</button>
          : <button type="button" onClick={leavePreview}>Back to interactive</button>)}
        {preview !== 'off' && <button type="button" className="primary" disabled={videoStatus === 'error'} onClick={() => {
          const play = preview === 'paused'
          if (play && videoStatus === 'ended') player.current?.rewind(start)
          player.current?.setSpeed(play ? 1 : 0, play)
          setPreview(play ? 'playing' : 'paused')
        }}>{preview === 'playing' ? 'Pause preview' : 'Play preview'}</button>}
        {selection && (videoStatus === 'blocked' || videoStatus === 'rate') && canRetry &&
          <button type="button" onClick={() => player.current?.setSpeed(displaySpeed, true)}>Retry video</button>}
        {selection && videoStatus === 'ended' &&
          <button type="button" onClick={() => { player.current?.setSpeed(displaySpeed); player.current?.rewind(start) }}>Restart scenery</button>}
        {preview === 'off' && phase !== 'ready' && <button type="button" onClick={() => {
          run(row.suspend)
          machine.stopCapture()
          setSummary(summarize(row.read(), hardware))
          setCopyStatus('')
        }}>End session</button>}
        <p role="status">{preview !== 'off' ? 'Fixed 1× preview' : phase === 'ready' ? 'Ready' : phase === 'paused' ? 'Paused'
          : `${sampleActive ? 'Sample active · ' : ''}${motion.phase === 'coasting' ? 'Coasting' : motion.phase === 'stopped'
            ? 'Scenery stopped' : 'Rowing'}`}</p>
      </>}
    </div>}
    {!quiet && <>
      <div className="rowing-input">
        <div className="rowing-tools">
          {linked || connecting
            ? <button type="button" onClick={() => machine.disconnect()}>{connecting ? 'Cancel connection' : 'Disconnect'}</button>
            : <>
              {hardware.canReconnect && <button type="button" onClick={() => connect('reconnect')}>Reconnect</button>}
              <button type="button" onClick={() => connect('choose')}>
                {hardware.simulated ? 'Start simulated FTMS' : 'Connect rowing machine'}
              </button>
            </>}
          {machineInput && <button type="button" onClick={() => {
            machine.disconnect()
            setSummary('')
            setPreview('off')
            run(row.simulate)
            title.current?.focus({ preventScroll: true })
          }}>Use simulation</button>}
        </div>
        <p className="rowing-instructions" id="rowing-instructions">{machineInput
          ? 'Read-only · Adjust resistance manually. Session starts when the stroke count increases.'
          : 'Use Stroke or press Space to row. Machine support is unverified.'} Leaving Rowing clears the session.</p>
      </div>
      {selection && <details className="rowing-settings">
        <summary>Video settings</summary>
        <div className="rowing-tools">
          <label><input type="checkbox" checked={loop} onChange={event => setLoop(event.target.checked)} /> Loop video</label>
          <label>Restart at (seconds)<input type="number" min="0" value={start}
            onChange={event => setStart(Math.max(0, event.target.valueAsNumber || 0))} /></label>
          {videoStatus !== 'ended' && <button type="button" onClick={() => player.current?.rewind(start)}>Restart scenery</button>}
        </div>
        <p>Muted local file. Restart keeps your session. An offset past the end starts at zero. Loops return to the beginning.</p>
      </details>}
      <MachineDiagnostics machine={machine} state={hardware} chooseUnlisted={() => connect('unlisted')} />
      {preview === 'off' && <details className="rowing-settings">
        <summary>Motion settings</summary>
        <div className="rowing-tuning">
          <label>Cadence at 1× <span>{settings.cadenceAtOne} spm</span>
            <input type="range" min={motionLimits.cadenceAtOne[0]} max={motionLimits.cadenceAtOne[1]}
              aria-label="Cadence at 1×" value={settings.cadenceAtOne} aria-valuetext={`${settings.cadenceAtOne} strokes per minute`}
              onChange={event => run(() => row.configure({ ...settings, cadenceAtOne: Number(event.target.value) }))} />
          </label>
          <label>Coast duration <span>{settings.coastSeconds} s</span>
            <input type="range" min={motionLimits.coastSeconds[0]} max={motionLimits.coastSeconds[1]} step={0.5}
              aria-label="Coast duration" value={settings.coastSeconds} aria-valuetext={`${settings.coastSeconds} seconds`}
              onChange={event => run(() => row.configure({ ...settings, coastSeconds: Number(event.target.value) }))} />
          </label>
        </div>
        <button type="button" onClick={() => run(() => row.configure(defaultMotionSettings))}>Restore motion defaults</button>
      </details>}
    </>}
  </main>
}
