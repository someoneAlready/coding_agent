// Generates the app icon: a coral rounded square with a white paint-daub
// starburst. Geometry is drawn from scratch to match Claude's visual language
// (organic, hand-painted rays that merge into a soft core).
const fs = require('node:fs')
const path = require('node:path')

const SIZE = 1024
const CX = 512
const CY = 512
const CORAL_DARK = '#c9674a'
const CORAL_LIGHT = '#df8564'

// [angle°, length, halfWidth°, phase] — hand-tilted so it never looks mechanical.
const RAYS = [
  [86, 300, 6.4, 0.2],
  [112, 252, 5.8, -0.3],
  [140, 276, 6.0, 0.4],
  [168, 236, 5.6, -0.2],
  [196, 268, 6.0, 0.3],
  [224, 232, 5.8, -0.4],
  [262, 296, 6.2, 0.15],
  [292, 240, 5.6, -0.25],
  [318, 272, 6.0, 0.35],
  [346, 234, 5.6, -0.2],
  [10, 264, 6.0, 0.25],
  [46, 230, 5.6, -0.3]
]

/** Build one tapered ray as a closed polygon with a rounded tip. */
function ray(angleDeg, length, halfWidthDeg, phase) {
  const a = (angleDeg * Math.PI) / 180
  const dx = Math.cos(a)
  const dy = -Math.sin(a)
  const px = -dy
  const py = dx

  // Inner end sits at the core edge; rays read as spokes of a daub.
  const inner = 92
  const outer = inner + length
  const halfWidth = (halfWidthDeg * Math.PI) / 180
  const wInner = (outer - inner) * Math.tan(halfWidth) * 0.62 + phase * 2
  const wOuter = (outer - inner) * Math.tan(halfWidth) * 1.0

  const p = (dist, offset) => `${(CX + dx * dist + px * offset).toFixed(1)},${(CY + dy * dist + py * offset).toFixed(1)}`
  const mid = inner + length * 0.5
  const wMid = (wInner + wOuter) / 2

  return [p(inner, wInner), p(mid, wMid), p(outer, wOuter), p(outer, -wOuter), p(mid, -wMid), p(inner, -wInner)].join(' ')
}

const rays = RAYS.map(([angle, length, width, phase]) => ray(angle, length, width, phase))

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
  <defs>
    <linearGradient id="bg" x1="0.1" y1="0" x2="0.9" y2="1">
      <stop offset="0%" stop-color="${CORAL_LIGHT}"/>
      <stop offset="100%" stop-color="${CORAL_DARK}"/>
    </linearGradient>
    <radialGradient id="sheen" cx="0.32" cy="0.2" r="0.85">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
    <filter id="grain" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" seed="7" result="noise"/>
      <feColorMatrix in="noise" type="saturate" values="0" result="mono"/>
      <feComponentTransfer in="mono" result="soft">
        <feFuncA type="linear" slope="0.06"/>
      </feComponentTransfer>
      <feComposite in="soft" in2="SourceGraphic" operator="in"/>
    </filter>
    <clipPath id="squircle">
      <rect x="52" y="52" width="${SIZE - 104}" height="${SIZE - 104}" rx="212" ry="212"/>
    </clipPath>
  </defs>
  <g clip-path="url(#squircle)">
    <rect width="${SIZE}" height="${SIZE}" fill="url(#bg)"/>
    <g fill="#fdfaf3">
${rays.map((points) => `      <polygon points="${points}"/>`).join('\n')}
      <circle cx="${CX}" cy="${CY}" r="104"/>
    </g>
    <rect width="${SIZE}" height="${SIZE}" fill="url(#sheen)"/>
    <rect width="${SIZE}" height="${SIZE}" filter="url(#grain)" fill="#ffffff" opacity="0.5"/>
  </g>
</svg>
`

const out = path.join(__dirname, '..', 'build', 'icon.svg')
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, svg)

// Also emit the 1024px PNG the runtime can load as a window/dock icon in dev.
const png = path.join(__dirname, '..', 'build', 'icon.png')
if (fs.existsSync('/tmp/icon-out/icon_1024.png')) {
  fs.copyFileSync('/tmp/icon-out/icon_1024.png', png)
  console.log('copied', png)
}
console.log('wrote', out)
