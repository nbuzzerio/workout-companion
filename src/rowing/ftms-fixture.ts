import { fitnessFeature, fitnessMachine, rowerData } from './ftms'
import type { BluetoothPort, Characteristic, RowerDevice } from './bluetooth-source'

// Deterministic test peripheral. Vite only enables the timed replay in development.
export function createFixture(timed = false) {
  let timer: number | undefined
  let frame = 0
  function stop() {
    window.clearInterval(timer)
    timer = undefined
  }
  function send(...bytes: number[]) {
    data.value = new DataView(Uint8Array.from(bytes).buffer)
    data.dispatchEvent(new Event('characteristicvaluechanged'))
  }
  function replay() {
    const second = frame++
    // 5, 3, 2 seconds per stroke, then stationary, silence and link loss.
    const period = second < 10 ? 5 : second < 19 ? 3 : second < 27 ? 2 : 0
    if (second === 38) { drop(); return }
    if (second >= 30) return
    const count = second < 10 ? Math.floor(second / 5) : second < 19 ? 2 + Math.floor((second - 10) / 3)
      : second < 27 ? 5 + Math.floor((second - 19) / 2) : 9
    send(0x8c, 0, period ? 120 / period : 0, count, 0, count * 9, 0, 0, period * 50, 0, 4)
  }
  const data: Characteristic = Object.assign(new EventTarget(), {
    properties: { notify: true },
    async startNotifications() {
      frame = 0
      if (timed) timer = window.setInterval(replay, 1000)
    },
    async stopNotifications() { stop() },
  })
  const feature = Object.assign(new EventTarget(), {
    properties: { notify: false },
    async readValue() { return new DataView(Uint8Array.of(0xa4, 0, 0, 0, 0, 0, 0, 0).buffer) },
    async startNotifications() { throw new Error() },
    async stopNotifications() { throw new Error() },
  })
  const service = {
    async getCharacteristic(uuid: number) {
      if (uuid === rowerData) return data
      if (uuid === fitnessFeature) return feature
      throw new DOMException('Unknown characteristic', 'NotFoundError')
    },
  }
  const gatt = {
    connected: false,
    async connect() {
      gatt.connected = true
      return {
        async getPrimaryService(uuid: number) {
          if (uuid !== fitnessMachine) throw new DOMException('Unknown service', 'NotFoundError')
          return service
        },
      }
    },
    disconnect() { gatt.connected = false; stop() },
  }
  const device: RowerDevice = Object.assign(new EventTarget(), { gatt })
  function drop() {
    gatt.disconnect()
    device.dispatchEvent(new Event('gattserverdisconnected'))
  }
  const port: BluetoothPort = { simulated: true, async requestDevice() { return device } }
  return { port, device, service, gatt, data, feature, send, drop }
}
