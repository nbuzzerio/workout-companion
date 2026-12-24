type VideoStatus = 'loading' | 'ready' | 'buffering' | 'blocked' | 'error'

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
    if (status !== 'error' && status !== 'blocked') show('ready')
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
      if (status === 'error') return
      if (status === 'blocked' && retry) {
        show(video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ? 'loading' : 'ready')
      }
      // Chromium and other media engines have a floor for positive playback rates.
      // Use small steps above that floor and pause once the motion reaches zero.
      const rate = Math.max(0.0625, Math.round(speed * 20) / 20)
      if (video.playbackRate !== rate) video.playbackRate = rate
      if (!wasMoving || retry) start()
    },
    rewind() {
      if (disposed || status === 'error') return
      if (video.currentTime !== 0) video.currentTime = 0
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
