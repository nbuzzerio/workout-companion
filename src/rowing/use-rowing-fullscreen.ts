import { useEffect, useRef, useState, type RefObject } from 'react'

export function useRowingFullscreen(surface: RefObject<HTMLElement | null>) {
  const [mode, setMode] = useState<'window' | 'native' | 'expanded'>('window')
  const pending = useRef(false)
  const toggle = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const element = surface.current
    function changed() {
      if (document.fullscreenElement === element) setMode('native')
      else setMode(current => current === 'native' ? 'window' : current)
    }
    document.addEventListener('fullscreenchange', changed)
    return () => {
      document.removeEventListener('fullscreenchange', changed)
      if (document.fullscreenElement === element) void document.exitFullscreen().catch(() => {})
    }
  }, [surface])

  function closeExpanded() {
    setMode('window')
    toggle.current?.focus({ preventScroll: true })
  }

  async function toggleFullscreen() {
    const element = surface.current
    if (!element || pending.current) return
    if (mode === 'expanded') {
      closeExpanded()
      return
    }
    if (document.fullscreenElement === element) {
      await document.exitFullscreen().catch(() => {})
      return
    }
    pending.current = true
    try {
      await element.requestFullscreen()
      if (surface.current !== element && document.fullscreenElement === element) {
        await document.exitFullscreen().catch(() => {})
      }
    } catch {
      if (surface.current === element) {
        setMode('expanded')
        toggle.current?.focus({ preventScroll: true })
      }
    } finally {
      pending.current = false
    }
  }

  return { mode, toggle, toggleFullscreen, closeExpanded }
}
