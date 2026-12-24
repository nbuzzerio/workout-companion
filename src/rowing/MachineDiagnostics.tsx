import { useState } from 'react'
import { browserSupport, type Machine, type MachineSnapshot } from './bluetooth-source'
import { fieldNames, fields } from './ftms'
import { captureSeconds, packetLimit } from './telemetry'

export function MachineDiagnostics({ machine, state, chooseUnlisted }: {
  machine: Machine
  state: MachineSnapshot
  chooseUnlisted: () => void
}) {
  const [{ api, secure, reason }] = useState(browserSupport)
  const [more, setMore] = useState(false)
  const [open, setOpen] = useState(false)
  const age = (ms?: number) => ms === undefined ? 'None' : (ms / 1000).toFixed(1) + ' s ago'
  const visible = fieldNames.filter(key => more || state.metrics[key].status === 'available' ||
    ['strokes', 'rateSpm', 'distanceM', 'paceSeconds', 'resistance'].includes(key))

  function download() {
    const url = URL.createObjectURL(new Blob([machine.diagnostics()], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = state.simulated ? 'simulated-rowing.json' : 'rowing-diagnostics.json'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <details className="rowing-settings rowing-diagnostics" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Machine diagnostics{state.captureLeft > 0 && ' · Capturing'}</summary>
    {open && <>
      <p>MERACH compatibility is unverified. Input is read-only. Adjust resistance on the machine.</p>
      {reason && <p>{reason}</p>}
      <dl className="rowing-checks">
        <div><dt>Secure context</dt><dd>{secure ? 'Yes' : 'No'}</dd></div>
        <div><dt>Web Bluetooth picker</dt><dd>{api ? 'Available' : 'Unavailable'}</dd></div>
        <div><dt>{state.simulated ? 'Simulated input' : 'Machine link'}</dt><dd>{state.connection}</dd></div>
        <div><dt>FTMS · 1826</dt><dd>{state.service}</dd></div>
        <div><dt>Rower Data · 2AD1</dt><dd>{state.rower}</dd></div>
        <div><dt>Notifications</dt><dd>{state.subscribed ? 'Subscribed' : 'Off'} · {state.notifications} received</dd></div>
        <div><dt>Last packet</dt><dd>{age(state.packetAgeMs)}</dd></div>
        <div><dt>Last measurement</dt><dd>{age(state.measurementAgeMs)}</dd></div>
        <div><dt>Rejected packets</dt><dd>{state.rejected}{state.lastError && ' · ' + state.lastError}</dd></div>
      </dl>
      {state.connection === 'disconnected' && !state.simulated && !reason && <>
        <p>If the standard picker is empty, show all nearby devices and select only your rower. Access stays limited to FTMS.</p>
        <button type="button" onClick={chooseUnlisted}>Show all devices</button>
      </>}
      <h3>{state.simulated ? 'Simulated measurements' : 'Device-reported measurements'}</h3>
      <dl className="rowing-checks">
        {visible.map(key => {
          const [label, unit] = fields[key]
          const reading = state.metrics[key]
          return <div key={key}><dt>{label}</dt>
            <dd>{reading.status === 'available' ? `${reading.value} ${unit}` : reading.status}</dd></div>
        })}
      </dl>
      <button type="button" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Show fewer fields' : 'Show all fields'}</button>
      <p>Unsupported comes from the machine’s feature flags. Missing means no value yet. Readings go stale after 6 seconds.
        The app measures active time, calculates session totals and estimates scenery motion. Simulation cadence is estimated.</p>
      <h3>Short local capture</h3>
      <p>Connect, start capture, then row and rest. Stops after {captureSeconds} seconds or {packetLimit} packets.
        Download before leaving Rowing. Packet bytes may include heart rate. No names or device IDs are added.</p>
      <div className="rowing-tools">
        {state.captureLeft > 0
          ? <button type="button" onClick={machine.stopCapture}>Stop capture · {state.captureLeft} s</button>
          : <button type="button" disabled={!state.subscribed || !!state.sampleCount} onClick={machine.startCapture}>Start capture</button>}
        <button type="button" onClick={download}>Download diagnostics</button>
        {!!state.sampleCount && !state.captureLeft && <button type="button" onClick={machine.clearCapture}>Clear sample</button>}
        <span>{state.sampleCount} packets saved in memory</span>
      </div>
    </>}
  </details>
}
