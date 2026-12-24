import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createVideoPlayer } from './video-player'

const file = () => new File(['synthetic'], 'synthetic.webm', { type: 'video/webm' })
const create = vi.fn(() => 'blob:rowing-test')
const revoke = vi.fn()

beforeEach(() => {
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke }))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function media() {
  const video = document.createElement('video')
  let paused = true
  vi.spyOn(video, 'paused', 'get').mockImplementation(() => paused)
  const play = vi.spyOn(video, 'play').mockImplementation(async () => { paused = false })
  const pause = vi.spyOn(video, 'pause').mockImplementation(() => { paused = true })
  const load = vi.spyOn(video, 'load').mockImplementation(() => {})
  return { video, play, pause, load }
}

function deferredPlay() {
  let resolve!: () => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

test('starts only with motion, steps the rate, pauses at zero and only seeks on reset', async () => {
  const { video, play, pause } = media()
  const source = file()
  const status = vi.fn()
  const player = createVideoPlayer(video, source, status)
  expect(create).toHaveBeenCalledExactlyOnceWith(source)
  expect(video.src).toBe('blob:rowing-test')
  expect(video.muted).toBe(true)
  expect(play).not.toHaveBeenCalled()

  player.setSpeed(0.25)
  expect(play).toHaveBeenCalledOnce()
  const rate = vi.spyOn(video, 'playbackRate', 'set')
  const seek = vi.spyOn(video, 'currentTime', 'set')
  player.setSpeed(0.26)
  expect(rate).not.toHaveBeenCalled()
  player.setSpeed(0.8)
  player.setSpeed(0.01)
  expect(rate.mock.calls).toEqual([[0.8], [0.0625]])
  expect(play).toHaveBeenCalledOnce()

  await Promise.resolve()
  expect(status).toHaveBeenLastCalledWith('ready')
  video.currentTime = 6.5
  seek.mockClear()
  player.setSpeed(0)
  player.setSpeed(0)
  expect(pause).toHaveBeenCalledOnce()
  expect(video.currentTime).toBe(6.5)
  player.setSpeed(0.25)
  expect(play).toHaveBeenCalledTimes(2)
  expect(seek).not.toHaveBeenCalled()
  player.setSpeed(0)
  player.rewind()
  expect(seek).toHaveBeenCalledExactlyOnceWith(0)
  player.dispose()
})

test('fences an interrupted play, retries a rejection on a gesture and handles buffering', async () => {
  const { video, play, pause } = media()
  const status = vi.fn()
  const first = deferredPlay()
  play.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new DOMException('Synthetic block', 'NotAllowedError'))
  const player = createVideoPlayer(video, file(), status)

  player.setSpeed(0.25)
  player.setSpeed(0)
  expect(pause).toHaveBeenCalledOnce()
  player.setSpeed(0.25)
  first.reject(new DOMException('Synthetic interruption', 'AbortError'))
  await Promise.resolve()
  expect(status.mock.calls).toEqual([['blocked']])
  player.setSpeed(0.8)
  expect(play).toHaveBeenCalledTimes(2)
  video.dispatchEvent(new Event('canplay'))
  expect(status).toHaveBeenLastCalledWith('blocked')

  player.setSpeed(0.8, true)
  await Promise.resolve()
  expect(play).toHaveBeenCalledTimes(3)
  expect(status).toHaveBeenLastCalledWith('ready')
  video.dispatchEvent(new Event('waiting'))
  expect(status).toHaveBeenLastCalledWith('buffering')
  player.setSpeed(0)
  expect(status).toHaveBeenLastCalledWith('ready')
  expect(video.paused).toBe(true)
  player.dispose()
})

test('a failed source is replaced independently and disposal releases the element, listeners and URL', async () => {
  const old = media()
  create.mockReturnValueOnce('blob:old').mockReturnValueOnce('blob:new')
  const oldStatus = vi.fn()
  const listeners = vi.spyOn(old.video, 'removeEventListener')
  const late = deferredPlay()
  old.play.mockReturnValueOnce(late.promise)
  const previous = createVideoPlayer(old.video, file(), oldStatus)
  previous.setSpeed(0.25)
  old.video.dispatchEvent(new Event('error'))
  expect(oldStatus).toHaveBeenLastCalledWith('error')
  previous.setSpeed(0.4, true)
  expect(old.play).toHaveBeenCalledOnce()
  previous.dispose()
  previous.dispose()
  expect(old.video.hasAttribute('src')).toBe(false)
  expect(old.load).toHaveBeenCalledOnce()
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:old')
  expect(listeners.mock.calls.map(([name]) => name)).toEqual(['canplay', 'playing', 'waiting', 'stalled', 'error'])

  const replacement = media()
  const newStatus = vi.fn()
  const next = createVideoPlayer(replacement.video, file(), newStatus)
  late.resolve()
  old.video.dispatchEvent(new Event('canplay'))
  await Promise.resolve()
  expect(oldStatus).toHaveBeenCalledOnce()
  expect(newStatus).not.toHaveBeenCalled()
  expect(replacement.play).not.toHaveBeenCalled()
  next.setSpeed(1, true)
  await Promise.resolve()
  expect(newStatus).toHaveBeenLastCalledWith('ready')
  next.dispose()
  expect(revoke.mock.calls).toEqual([['blob:old'], ['blob:new']])
})
