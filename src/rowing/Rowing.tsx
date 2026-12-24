import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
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
  blocked: 'Playback blocked. Use Stroke or the 1× preview to try again.',
  error: 'This video could not be played. Open another video or use the built-in lake.',
} satisfies Record<VideoStatus, string>

export function Rowing({ onBack }: { onBack: () => void }) {
  const [row] = useState(createScenicRow)
  const [view, setView] = useState(row.read)
  const { phase, activeMs, latestStroke, motion, settings, sampleActive } = view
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

  useLayoutEffect(() => { title.current?.focus() }, [])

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
    function handleVisibility() {
      if (!document.hidden) return
      run(row.suspend)
      player.current?.setSpeed(0)
      setPreview(current => current === 'playing' ? 'paused' : current)
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [row, run])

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
    if (event.key === 'Escape' && mode === 'expanded') {
      event.preventDefault()
      closeExpanded()
      return
    }
    const target = event.target
    const isStrokeButton = target === strokeButton.current
    // Leave Enter's native activation to the button and suppress repeat strokes.
    if (isStrokeButton && event.key === 'Enter' && event.repeat) event.preventDefault()
    if (preview !== 'off' || event.key !== ' ' || event.defaultPrevented || event.nativeEvent.isComposing ||
      !(target instanceof Element) || document.querySelector(openDialog)) return
    if (!isStrokeButton && target !== title.current && target.closest(interactive)) return
    if (isStrokeButton) event.preventDefault()
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    if (!event.repeat && !document.hidden && phase !== 'paused') run(row.stroke, true)
  }

  function changeScene(file?: File) {
    run(row.reset)
    setPreview('off')
    setVideoStatus('loading')
    setSelection(current => file ? { file, key: (current?.key ?? 0) + 1 } : undefined)
    title.current?.focus({ preventScroll: true })
  }

  function changeMode() {
    if (preview === 'off') {
      run(() => row.pause())
      setPreview('paused')
    } else {
      player.current?.setSpeed(0)
      run(row.resume)
      setPreview('off')
    }
  }

  const seconds = Math.floor(activeMs / 1000)
  const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  const displaySpeed = preview === 'off' ? motion.speed : preview === 'playing' ? 1 : 0
  const canRetry = preview === 'playing' || (preview === 'off' && motion.speed > 0)

  return <main ref={surface} className="runner rowing" data-display={mode} aria-labelledby="rowing-title"
    onKeyDown={handleKeyDown} onKeyUp={event => {
      if (event.key === ' ' && event.target === strokeButton.current) event.preventDefault()
    }}>
    <header className="rowing-header">
      <div className="rowing-heading">
        <h1 ref={title} tabIndex={-1} id="rowing-title">Rowing</h1>
        <p className="rowing-simulation">Simulation</p>
      </div>
      <div className="rowing-tools">
        <button type="button" onClick={() => picker.current?.click()}>{selection ? 'Open another video' : 'Open video'}</button>
        <input ref={picker} type="file" accept="video/*,.webm,.mp4,.m4v,.mov,.ogv,.mkv" hidden onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) changeScene(file)
        }} />
        {selection && <button type="button" onClick={() => changeScene()}>Use lake</button>}
        <button type="button" aria-controls="rowing-metrics" aria-expanded={metricsVisible}
          onClick={() => setMetricsVisible(current => !current)}>{metricsVisible ? 'Hide metrics' : 'Show metrics'}</button>
        <button ref={toggle} type="button" aria-pressed={mode !== 'window'}
          onClick={() => void toggleFullscreen()}>{mode === 'window' ? 'Fullscreen' : 'Exit fullscreen'}</button>
        <button type="button" onClick={onBack}>Back to Workout</button>
      </div>
    </header>
    <div className="rowing-scene">
      {selection
        ? <video key={selection.key} ref={video} aria-label="Local scenic video" playsInline muted loop preload="auto" />
        : <canvas ref={canvas} width={lakeWidth} height={lakeHeight} role="img" aria-label="Scenic lake" />}
    </div>
    <dl className="rowing-metrics" id="rowing-metrics" hidden={!metricsVisible}>
      <div><dt>Stroke count</dt><dd aria-live="polite">{latestStroke?.sequence ?? 0}</dd></div>
      <div><dt>Elapsed active time</dt><dd><time dateTime={`PT${seconds}S`}>{elapsed}</time></dd></div>
      <div><dt>Estimated cadence</dt><dd>{motion.cadenceSpm !== null
        ? <>{Math.round(motion.cadenceSpm)} <span>strokes/min</span></>
        : <span>{latestStroke && (motion.phase !== 'moving' || phase === 'paused')
          ? 'Waiting for fresh strokes' : 'Needs two strokes'}</span>}</dd></div>
      <div><dt>Scenery speed</dt><dd>{displaySpeed.toFixed(2)}×</dd></div>
    </dl>
    <div className="rowing-controls">
      {preview === 'off' && <>
        <button ref={strokeButton} type="button" className="primary rowing-stroke" aria-keyshortcuts="Space"
          aria-describedby="rowing-instructions" disabled={phase === 'paused'} onClick={() => run(row.stroke, true)}>Stroke</button>
        {!selection && <button type="button" onClick={() => {
          run(row.playSample)
          if (phase !== 'paused') strokeButton.current?.focus()
          else title.current?.focus()
        }}>Play sample</button>}
        <button type="button" disabled={phase === 'ready'} onClick={() => run(phase === 'paused' ? row.resume
          : () => row.pause(Boolean(selection)), true)}>{phase === 'paused' ? 'Resume' : 'Pause'}</button>
      </>}
      <button type="button" onClick={() => {
        run(row.reset)
        player.current?.rewind()
        if (preview === 'playing') setPreview('paused')
      }}>Reset</button>
      {selection && <button type="button" onClick={changeMode}>{preview === 'off' ? '1× preview' : 'Back to interactive'}</button>}
      {preview !== 'off' && <button type="button" className="primary" disabled={videoStatus === 'error'} onClick={() => {
        const play = preview === 'paused'
        player.current?.setSpeed(play ? 1 : 0, play)
        setPreview(play ? 'playing' : 'paused')
      }}>{preview === 'playing' ? 'Pause preview' : 'Play preview'}</button>}
      {selection && videoStatus === 'blocked' && canRetry &&
        <button type="button" onClick={() => player.current?.setSpeed(displaySpeed, true)}>Retry video</button>}
      <p role="status">{preview !== 'off' ? 'Fixed 1× preview' : phase === 'ready' ? 'Ready' : phase === 'paused' ? 'Paused'
        : `${sampleActive ? 'Sample active · ' : ''}${motion.phase === 'coasting' ? 'Coasting' : motion.phase === 'stopped'
          ? 'Scenery stopped' : 'Rowing'}`}</p>
    </div>
    {selection && <p className="rowing-video-status" data-status={videoStatus} aria-live="polite">{videoMessages[videoStatus]}</p>}
    {preview === 'off' && <>
      <p className="rowing-instructions" id="rowing-instructions">Use Stroke or press Space to row. Leaving Rowing clears the simulation.</p>
      <details className="rowing-settings">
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
      </details>
    </>}
  </main>
}
