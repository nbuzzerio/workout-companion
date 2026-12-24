export const lakeWidth = 800
export const lakeHeight = 320
const horizon = 125
const center = lakeWidth / 2

const fraction = (value: number) => value - Math.floor(value)
const noise = (seed: number) => fraction(Math.sin(seed * 127.1 + 78.2) * 43758.5453)

const ripples = Array.from({ length: 148 }, (_, index) => {
  const side = index % 2 === 0 ? -1 : 1
  return {
    offset: noise(index + 42),
    lateral: side * (0.22 + 1.5 * noise(index + 233)),
    width: 10 + noise(index + 367) * 78,
    light: noise(index + 923) > 0.32,
  }
})

function landscape(context: CanvasRenderingContext2D) {
  const sky = context.createLinearGradient(0, 0, 0, horizon)
  sky.addColorStop(0, '#799fa7')
  sky.addColorStop(0.66, '#c0c9b5')
  sky.addColorStop(1, '#efd6ad')
  context.fillStyle = sky
  context.fillRect(0, 0, lakeWidth, horizon + 1)

  const light = context.createRadialGradient(515, 74, 4, 515, 74, 88)
  light.addColorStop(0, '#ffefba')
  light.addColorStop(1, '#ffefba00')
  context.fillStyle = light
  context.fillRect(420, 0, 190, horizon)
  context.fillStyle = '#fff2cc'
  context.beginPath()
  context.arc(515, 74, 15, 0, 2 * Math.PI)
  context.fill()

  const ridges = [
    { color: '#789395', points: [[0, 93], [98, 56], [182, 85], [256, 76], [373, 111], [487, 98], [546, 83], [623, 91], [711, 53], [800, 81]] },
    { color: '#527778', points: [[0, 75], [88, 86], [148, 77], [249, 101], [311, 104], [384, 121], [499, 119], [570, 105], [634, 102], [700, 80], [800, 94]] },
    { color: '#315b60', points: [[0, 99], [82, 102], [175, 113], [231, 113], [322, 125], [533, 125], [612, 117], [705, 115], [800, 98]] },
  ]
  for (const { color, points } of ridges) {
    context.fillStyle = color
    context.beginPath()
    context.moveTo(0, horizon + 1)
    for (const [x, y] of points) context.lineTo(x, y)
    context.lineTo(lakeWidth, horizon + 1)
    context.fill()
  }

  // Small silhouettes keep detail at the sides and the channel ahead open.
  for (let index = 0; index < 85; index++) {
    const reach = noise(index + 410)
    const x = index % 2 === 0 ? 255 * reach : lakeWidth - 220 * reach
    const base = horizon - 13 * (1 - reach)
    const height = (4 + 14 * noise(index + 189)) * (1 - 0.72 * reach)
    context.fillStyle = index % 3 === 0 ? '#31595b' : '#244e54'
    context.beginPath()
    context.moveTo(x, base - height)
    context.lineTo(x + height * 0.32, base)
    context.lineTo(x - height * 0.32, base)
    context.fill()
  }
}

export function createLakePainter(canvas: HTMLCanvasElement) {
  if (typeof CanvasRenderingContext2D === 'undefined') return
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) return
  landscape(context)

  const water = context.createLinearGradient(0, horizon, 0, lakeHeight)
  water.addColorStop(0, '#829c97')
  water.addColorStop(0.23, '#4d7e83')
  water.addColorStop(1, '#174552')

  return (positionSeconds: number) => {
    context.fillStyle = water
    context.fillRect(0, horizon, lakeWidth, lakeHeight - horizon)

    for (const ripple of ripples) {
      // Project fixed surface marks from the vanishing point toward the viewer.
      const depth = 1 - fraction(ripple.offset + positionSeconds * 0.19)
      const perspective = 0.13 / (0.13 + depth)
      const y = horizon + perspective ** 2 * (lakeHeight - horizon + 22)
      if (y > lakeHeight) continue
      const x = center + ripple.lateral * perspective * center
      const width = ripple.width * perspective
      context.globalAlpha = Math.min(1, depth * 38) * (0.07 + perspective * 0.46)
      context.strokeStyle = ripple.light ? '#c6ddd1' : '#043443'
      context.lineWidth = 0.65 + perspective * 1.5
      context.beginPath()
      context.moveTo(x - width / 2, y)
      context.quadraticCurveTo(x, y - 2 * perspective, x + width / 2, y)
      context.stroke()
    }
    context.globalAlpha = 1
  }
}
