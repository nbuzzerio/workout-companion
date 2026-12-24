import type { MachineSnapshot } from './bluetooth-source'
import type { createScenicRow } from './scenic-row'

export type View = ReturnType<ReturnType<typeof createScenicRow>['read']>
export function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
}

export function session(view: View, state: MachineSnapshot) {
  const { latestStroke, activeMs, machineInput } = view
  const count = latestStroke?.sequence ?? 0
  const seconds = Math.floor(activeMs / 1000)
  // The first stroke starts the clock. Count completed intervals so the initial
  // stroke doesn't inflate the average. Include rest, exclude paused time.
  const timedStrokes = count - view.initialStrokes
  const average = timedStrokes > 0 && activeMs >= 1000 ? (timedStrokes * 60000 / activeMs).toFixed(1) : undefined
  const { distanceM, paceSeconds, resistance, rateSpm } = state.metrics
  const device = state.simulated ? 'Fixture' : 'Device'
  return {
    count, seconds, average, device,
    cadence: machineInput && rateSpm.status === 'available' ? rateSpm.value : undefined,
    distance: machineInput && distanceM.status === 'available' ? distanceM.value : undefined,
    pace: machineInput && paceSeconds.status === 'available' && paceSeconds.value > 0 ? clock(paceSeconds.value) : undefined,
    level: machineInput && resistance.status === 'available' ? resistance.value : undefined,
  }
}

export function summarize(view: View, state: MachineSnapshot) {
  const { count, seconds, average, distance } = session(view, state)
  const origin = !view.machineInput ? 'Simulation' : state.simulated ? 'Simulated FTMS' : 'Machine · FTMS'
  return [
    origin, clock(seconds) + ' active', count + (count === 1 ? ' session stroke' : ' session strokes'),
    average && average + ' spm average (calculated)',
    distance !== undefined && distance + ' m total (' + (state.simulated ? 'simulated' : 'device-reported') + ')',
  ].filter(Boolean).join(' · ')
}
