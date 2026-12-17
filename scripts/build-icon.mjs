// Generate app icons from scratch: white background + paper airplane.
// Output: build/icon.png (1024), build/icon.icns, build/icon.ico
// Zero third-party deps (Node built-ins only). Supersampled for smooth edges.
//
// Re-run to regenerate after editing the geometry/colors below.
//   node scripts/build-icon.mjs

import { writeFileSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { encodePNG } from './icon-lib.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const BUILD_DIR = join(__dirname, '..', 'build')
mkdirSync(BUILD_DIR, { recursive: true })

// ---------------- Design (normalized 0..1, origin top-left) ----------------
// Paper airplane pointing up-right. Nose at top-right, tail at bottom-left.
const N = [0.80, 0.20]   // nose
const T = [0.30, 0.72]   // tail (fold line end)
const A = [0.19, 0.43]   // upper wing tip
const B = [0.64, 0.86]   // lower wing tip

// Triangles (farthest first so nearer overdraws).
const FACES = [
  { pts: [N, B, T], color: [41, 110, 180] },   // lower (darker)
  { pts: [N, A, T], color: [74, 144, 226] }    // upper (lighter)
]

const BG = [255, 255, 255]

// Supersampling factor for anti-aliased edges.
const SS = 4

// ---------------- Rasterization ----------------
function makeBuffer(w, h) {
  const buf = Buffer.alloc(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = BG[0]
    buf[i * 4 + 1] = BG[1]
    buf[i * 4 + 2] = BG[2]
    buf[i * 4 + 3] = 255
  }
  return buf
}

// Barycentric inside test for triangle (p0,p1,p2) at point (px,py).
function fillTriangle(buf, w, h, p0, p1, p2, color) {
  const minX = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0])))
  const maxX = Math.min(w - 1, Math.ceil(Math.max(p0[0], p1[0], p2[0])))
  const minY = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1])))
  const maxY = Math.min(h - 1, Math.ceil(Math.max(p0[1], p1[1], p2[1])))
  const x0 = p0[0], y0 = p0[1], x1 = p1[0], y1 = p1[1], x2 = p2[0], y2 = p2[1]
  const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
  if (area === 0) return
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5, py = y + 0.5
      const w0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) / area
      const w1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) / area
      const w2 = 1 - w0 - w1
      if (w0 >= 0 && w1 >= 0 && w2 >= 0) {
        const i = (y * w + x) * 4
        buf[i] = color[0]; buf[i + 1] = color[1]; buf[i + 2] = color[2]; buf[i + 3] = 255
      }
    }
  }
}

// Box-downsample a SS*w x SS*h buffer to w x h.
function downsample(buf, w, h) {
  const out = Buffer.alloc(w * h * 4)
  const sw = w * SS, sh = h * SS
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const sx = x * SS + dx, sy = y * SS + dy
          const i = (sy * sw + sx) * 4
          r += buf[i]; g += buf[i + 1]; b += buf[i + 2]; a += buf[i + 3]
        }
      }
      const n = SS * SS
      const o = (y * w + x) * 4
      out[o] = Math.round(r / n); out[o + 1] = Math.round(g / n)
      out[o + 2] = Math.round(b / n); out[o + 3] = Math.round(a / n)
    }
  }
  return out
}

function render(size) {
  const w = size * SS, h = size * SS
  const buf = makeBuffer(w, h)
  for (const face of FACES) {
    const pts = face.pts.map(([nx, ny]) => [nx * w, ny * h])
    fillTriangle(buf, w, h, pts[0], pts[1], pts[2], face.color)
  }
  return downsample(buf, size, size)
}

// ---------------- ICNS container (PNG entries, macOS 10.7+) ----------------
function buildIcns(pngs) {
  // OSType -> pixel size. Include both 1x and 2x (@2x) for completeness.
  const entries = [
    { type: 'icp4', size: 16 },
    { type: 'icp5', size: 32 },
    { type: 'icp6', size: 64 },
    { type: 'ic07', size: 128 },
    { type: 'ic08', size: 256 },
    { type: 'ic09', size: 512 },
    { type: 'ic10', size: 1024 }
  ]
  const parts = []
  for (const e of entries) {
    const png = pngs[e.size]
    if (!png) continue
    const type = Buffer.from(e.type, 'ascii')
    const len = Buffer.alloc(4)
    len.writeUInt32BE(png.length + 8, 0)
    parts.push(type, len, png)
  }
  const body = Buffer.concat(parts)
  const magic = Buffer.from('icns', 'ascii')
  const fileLen = Buffer.alloc(4)
  fileLen.writeUInt32BE(body.length + 8, 0)
  return Buffer.concat([magic, fileLen, body])
}

// ---------------- ICO container (PNG entries, Vista+) ----------------
function buildIco(pngs) {
  const sizes = [16, 24, 32, 48, 64, 128, 256]
  const present = sizes.filter((s) => pngs[s])
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)      // reserved
  header.writeUInt16LE(1, 2)      // type: icon
  header.writeUInt16LE(present.length, 4)

  const dirEntries = []
  const imageData = []
  let offset = 6 + 16 * present.length
  for (const s of present) {
    const png = pngs[s]
    const e = Buffer.alloc(16)
    e[0] = s === 256 ? 0 : s      // width (0 means 256)
    e[1] = s === 256 ? 0 : s      // height
    e[2] = 0                      // color count
    e[3] = 0                      // reserved
    e.writeUInt16LE(1, 4)         // planes
    e.writeUInt16LE(32, 6)        // bpp
    e.writeUInt32LE(png.length, 8)
    e.writeUInt32LE(offset, 12)
    offset += png.length
    dirEntries.push(e)
    imageData.push(png)
  }
  return Buffer.concat([header, ...dirEntries, ...imageData])
}

// ---------------- Main ----------------
const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024]
const pngs = {}
for (const s of sizes) {
  pngs[s] = encodePNG(render(s), s, s)
}

writeFileSync(join(BUILD_DIR, 'icon.png'), pngs[1024])
writeFileSync(join(BUILD_DIR, 'icon.icns'), buildIcns(pngs))
writeFileSync(join(BUILD_DIR, 'icon.ico'), buildIco(pngs))

console.log('Icons written to build/:')
console.log('  icon.png   1024x1024')
console.log('  icon.icns  (macOS)')
console.log('  icon.ico   (Windows)')