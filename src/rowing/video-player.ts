type VideoStatus = 'loading' | 'ready' | 'buffering' | 'blocked' | 'error' | 'ended' | 'rate'

export function createVideoPlayer(video: HTMLVideoElement, file: File, onStatus: (status: VideoStatus) => void) {
  const url = URL.createObjectURL(file)
  let status: VideoStatus = 'loading'
  let speed = 0
  let attempt = 0
  let pending = false
  let disposed = false

  function show(next: VideoStatus) {
    if (!disposed && status !== next) {
      status = next
      onStatus(next)
    }
  }

  function ready() {
    if (status === 'loading' || status === 'buffering') show('ready')
  }

  function waiting() {
    if (speed > 0 && status === 'ready') show('buffering')
  }

  function pause() {
    attempt++
    pending = false
    video.pause()
    if (status === 'buffering') show('ready')
  }

  function error() {
    show('error')
    pause()
  }

  function ended() {
    if (video.loop || status === 'error') return
    pause()
    show('ended')
  }

  function start() {
    if (pending || !video.paused || status === 'error' || status === 'blocked') return
    const request = ++attempt
    pending = true
    void video.play().then(() => {
      if (disposed || request !== attempt) return
      pending = false
      ready()
    }, (reason: unknown) => {
      if (disposed || request !== attempt) return
      pending = false
      if (reason instanceof DOMException && reason.name === 'NotSupportedError') error()
      else show('blocked')
    })
  }

  const events = [
    ['canplay', ready],
    ['playing', ready],
    ['waiting', waiting],
    ['stalled', waiting],
    ['error', error],
    ['ended', ended],
  ] as const
  for (const [name, listener] of events) video.addEventListener(name, listener)
  video.muted = true
  video.src = url

  return {
    setSpeed(next: number, retry = false) {
      if (disposed) return
      const wasMoving = speed > 0
      speed = next
      if (speed === 0) {
        if (wasMoving) pause()
        return
      }
      if (status === 'error' || status === 'ended') return
      if (status === 'blocked' && retry) {
        show(video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ? 'loading' : 'ready')
      }
      // Chromium and other media engines have a floor for positive playback rates.
      // Use small steps above that floor and pause once the motion reaches zero.
      const rate = Math.max(0.0625, Math.round(speed * 20) / 20)
      if (status === 'rate' && !retry && rate !== 1) return
      try {
        if (video.playbackRate !== rate) video.playbackRate = rate
        if (Math.abs(video.playbackRate - rate) > 0.001) throw new Error()
      } catch {
        pause()
        show('rate')
        return
      }
      const recovered = status === 'rate'
      if (recovered) show('ready')
      if (!wasMoving || retry || recovered) start()
    },
    rewind(seconds = 0) {
      if (disposed || status === 'error') return
      const position = seconds >= 0 && Number.isFinite(seconds) && !(seconds >= video.duration) ? seconds : 0
      if (video.currentTime !== position) video.currentTime = position
      if (status === 'ended' || status === 'rate') show('ready')
      if (speed > 0) this.setSpeed(speed, true)
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const [name, listener] of events) video.removeEventListener(name, listener)
      pause()
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(url)
    },
  }
}

export type { VideoStatus }
