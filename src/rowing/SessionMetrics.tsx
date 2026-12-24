import type { MachineSnapshot } from './bluetooth-source'
import { clock, session, type View } from './session'

export function SessionMetrics({ view, state, speed, hidden }: {
  view: View; state: MachineSnapshot; speed: number; hidden: boolean
}) {
  const { count, seconds, average, device, cadence, distance, pace, level } = session(view, state)
  const { motion, phase, latestStroke, machineInput } = view
  return <dl className="rowing-metrics" id="rowing-metrics" hidden={hidden}>
    <div><dt>{machineInput ? 'Session strokes' : 'Stroke count'}</dt><dd aria-live="polite">{count}</dd></div>
    <div><dt>Elapsed active time</dt><dd><time dateTime={`PT${seconds}S`}>{clock(seconds)}</time></dd></div>
    {machineInput
      ? cadence !== undefined && <div><dt>{device} cadence</dt><dd>{cadence} <span>spm</span></dd></div>
      : <div><dt>Estimated cadence</dt><dd>{motion.cadenceSpm !== null
        ? <>{Math.round(motion.cadenceSpm)} <span>strokes/min</span></>
        : <span>{latestStroke && (motion.phase !== 'moving' || phase === 'paused')
          ? 'Waiting for fresh strokes' : 'Needs two strokes'}</span>}</dd></div>}
    {average && <div><dt>Avg · calculated</dt><dd>{average} <span>spm</span></dd></div>}
    {distance !== undefined && <div><dt>{device} total</dt><dd>{distance} <span>m</span></dd></div>}
    {pace && <div><dt>{device} pace</dt><dd>{pace} <span>/500 m</span></dd></div>}
    {level !== undefined && <div><dt>{device} resistance</dt><dd>{level} <span>raw</span></dd></div>}
    <div><dt>Scenery speed</dt><dd>{speed.toFixed(2)}×</dd></div>
  </dl>
}
