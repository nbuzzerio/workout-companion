import { fitnessFeature, fitnessMachine, rowerData } from './ftms'
import type { RowingSource, RowingSourceSnapshot } from './rowing-source'
import { createTelemetry } from './telemetry'

// Narrow Web Bluetooth surface. No control point, characteristic writes or
// device identity are needed, even when an optional feature read is available.
export interface Characteristic extends EventTarget {
  value?: DataView
  properties: { notify: boolean }
  startNotifications(): Promise<unknown>
  stopNotifications(): Promise<unknown>
  readValue?(): Promise<DataView>
}
export interface RowerDevice extends EventTarget {
  gatt?: {
    connected: boolean
    connect(): Promise<{ getPrimaryService(uuid: number): Promise<{
      getCharacteristic(uuid: number): Promise<Characteristic>
    }> }>
    disconnect(): void
  }
}
export interface BluetoothPort {
  simulated?: boolean
  requestDevice(options: { filters: { services: number[] }[] } |
    { acceptAllDevices: true; optionalServices: number[] }): Promise<RowerDevice>
}

export function browserSupport() {
  const port = (navigator as Navigator & { bluetooth?: BluetoothPort }).bluetooth
  const policy = (document as Document & { featurePolicy?: {
    allowsFeature(name: string): boolean; features?(): string[]
  } }).featurePolicy
  const secure = window.isSecureContext === true
  const api = typeof port?.requestDevice === 'function'
  const blocked = policy?.features?.().includes('bluetooth') && !policy.allowsFeature('bluetooth')
  const reason = !secure ? 'Bluetooth requires HTTPS or a trusted localhost page.'
    : blocked ? 'Bluetooth is blocked by this page’s Permissions Policy. Open Workout directly or check the host policy.'
    : !api ? 'Web Bluetooth is unavailable here. Try Chrome on Windows or Android with Bluetooth enabled.' : undefined
  return { secure, api, reason, port: reason ? undefined : port }
}

type Discovery = 'unchecked' | 'found' | 'missing'
type Stage = 'chooser' | 'link' | 'service' | 'rower' | 'notifications'

function explain(stage: Stage, error: unknown) {
  const name = error instanceof Error || error instanceof DOMException ? error.name : ''
  if (name === 'SecurityError' || name === 'NotAllowedError') return 'Bluetooth access denied. Check site permissions and Permissions Policy.'
  if (stage === 'chooser') return name === 'NotFoundError'
    ? 'No machine selected. Wake the console, check Bluetooth or try the alternate picker in diagnostics.'
    : 'Could not open Bluetooth selection. Check browser and Bluetooth permissions.'
  if (stage === 'link') return 'Could not connect. Wake the console and disconnect other apps using the rower.'
  if (stage === 'service') return 'Fitness Machine Service (1826) unavailable. This model may use another protocol.'
  if (stage === 'rower') return 'Rower Data (2AD1) unavailable. This fitness device may lack standard rowing telemetry.'
  return 'Rower Data notifications unavailable. Check the device and reconnect.'
}

export function createBluetoothSource(port?: BluetoothPort, now = () => performance.now()) {
  const telemetry = createTelemetry(now)
  const listeners = new Set<() => void>()
  const publish = () => listeners.forEach(listener => listener())
  const simulated = port?.simulated === true
  let connection: RowingSourceSnapshot['connection'] = 'disconnected'
  let service: Discovery = 'unchecked'
  let rower: Discovery = 'unchecked'
  let features: number | undefined
  let issue: string | undefined
  let selected: RowerDevice | undefined
  let selection = 0
  let attempt = 0
  let release: (() => void) | undefined
  let subscribed = false

  function getSnapshot() {
    return {
      source: {
        id: (simulated ? 'synthetic-ftms-' : 'ftms-') + selection,
        origin: simulated ? 'simulator' as const : 'machine' as const,
      },
      simulated, connection, service, rower, features, issue, subscribed, canReconnect: !!selected,
      ...telemetry.snapshot(connection === 'connected', features),
    }
  }

  function disconnect(message?: string) {
    attempt++
    connection = 'disconnected'
    issue = message
    telemetry.stopCapture()
    subscribed = false
    release?.()
    release = undefined
    publish()
  }

  async function connect(mode: 'choose' | 'reconnect' | 'unlisted' = 'choose') {
    if (!port || connection !== 'disconnected') return
    const token = ++attempt
    const active = () => token === attempt
    let stage: Stage = 'chooser'
    connection = 'connecting'
    issue = undefined
    publish()
    try {
      const device = mode === 'reconnect' && selected ? selected : await port.requestDevice(mode === 'unlisted'
        ? { acceptAllDevices: true, optionalServices: [fitnessMachine] }
        : { filters: [{ services: [fitnessMachine] }] })
      if (!active()) return
      if (device !== selected) {
        // Local sequence only. Keep reconnects continuous without linking two
        // different consoles or retaining a Bluetooth identifier.
        selection++
        telemetry.clear()
      }
      selected = device
      telemetry.newConnection()
      service = rower = 'unchecked'
      features = undefined
      stage = 'link'
      const gatt = device.gatt
      if (!gatt) throw new Error()
      const lost = () => {
        if (active()) disconnect('Connection lost. Wake the console and reconnect.')
      }
      device.addEventListener('gattserverdisconnected', lost)
      const closeLink = () => {
        device.removeEventListener('gattserverdisconnected', lost)
        gatt.disconnect()
      }
      release = closeLink
      const server = await gatt.connect()
      if (!active()) {
        // A cancelled connect may resolve after teardown. Respect a newer
        // attempt which already owns the same browser device.
        if (!release || selected !== device) gatt.disconnect()
        return
      }
      stage = 'service'
      const ftms = await server.getPrimaryService(fitnessMachine)
      if (!active()) return
      service = 'found'
      stage = 'rower'
      const data = await ftms.getCharacteristic(rowerData)
      if (!active()) return
      rower = 'found'
      stage = 'notifications'
      if (!data.properties.notify) throw new Error()
      const receive = () => {
        if (!active() || !data.value) return
        telemetry.receive(data.value)
        publish()
      }
      release = () => {
        data.removeEventListener('characteristicvaluechanged', receive)
        if (gatt.connected) void data.stopNotifications().catch(() => {})
        closeLink()
      }
      data.addEventListener('characteristicvaluechanged', receive)
      await data.startNotifications()
      if (!active()) return
      subscribed = true
      connection = 'connected'
      publish()

      // Feature support informs missing vs unsupported. Never require it for streaming.
      try {
        const feature = await ftms.getCharacteristic(fitnessFeature)
        if (!active()) return
        const value = await feature.readValue?.()
        if (active() && value?.byteLength === 8) {
          features = value.getUint32(0, true)
          publish()
        }
      } catch { /* Optional diagnostic information unavailable. */ }
    } catch (error) {
      if (!active()) return
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        if (stage === 'service') service = 'missing'
        if (stage === 'rower') rower = 'missing'
      }
      disconnect(explain(stage, error))
    }
  }

  const source = {
    getSnapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    connect, disconnect,
    rebase: telemetry.rebase,
    startCapture() {
      if (!subscribed) return
      telemetry.startCapture()
      publish()
    },
    stopCapture() { telemetry.stopCapture(); publish() },
    clearCapture() { telemetry.clear(); publish() },
    diagnostics() {
      const { secure, api, reason } = browserSupport()
      const status = getSnapshot()
      return JSON.stringify({
        source: simulated ? 'Simulated FTMS' : 'Web Bluetooth', secure, api, reason,
        serviceId: '0x1826', characteristicId: '0x2AD1', featureId: '0x2ACC',
        status, samples: telemetry.samples(),
      }, null, 2)
    },
    dispose() {
      listeners.clear()
      disconnect()
      telemetry.clear()
      selected = undefined
    },
  }
  return source satisfies RowingSource
}

export type Machine = ReturnType<typeof createBluetoothSource>
export type MachineSnapshot = ReturnType<Machine['getSnapshot']>
