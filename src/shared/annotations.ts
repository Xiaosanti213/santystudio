import type { Annotation } from './types'

// Single source of truth for on-screen annotation geometry. The renderer
// preview (Canvas) and the main-process export (ffmpeg ASS vector drawing)
// both import these pure helpers, so a highlight box / arrow / text callout
// lands on the exact same pixels in the preview and the rendered file.

export const ANNOTATION_REF_H = 1080

export function clamp01(v: number): number {
  if (!isFinite(v)) return 0
  return Math.max(0, Math.min(1, v))
}

// All line widths / font sizes are authored against a 1080p reference frame
// and scaled by the actual stage height — same convention the subtitle burner
// uses, so annotations keep their visual weight at any export resolution.
export function annotationScale(H: number): number {
  return Math.max(0, H) / ANNOTATION_REF_H
}

// #rrggbb -> ASS &Hbbggrr& (ASS stores BGR, alpha omitted = opaque).
export function hexToAssColor(hex: string): string {
  const m = /^#?([0-9a-fA-F]{6})$/.exec((hex || '').trim())
  if (!m) return '&HFFFFFF&'
  const r = m[1].slice(0, 2).toUpperCase()
  const g = m[1].slice(2, 4).toUpperCase()
  const b = m[1].slice(4, 6).toUpperCase()
  return `&H${b}${g}${r}&`
}

export function assTime(sec: number): string {
  const s = Math.max(0, sec)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const secPart = Math.floor(s % 60)
  const cs = Math.floor((s - Math.floor(s)) * 100)
  return `${h}:${String(m).padStart(2, '0')}:${String(secPart).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

export interface PixelRect {
  x: number
  y: number
  w: number
  h: number
}

export function annotationPixelRect(a: Annotation, W: number, H: number): PixelRect {
  return {
    x: Math.round(clamp01(a.x) * W),
    y: Math.round(clamp01(a.y) * H),
    w: Math.max(1, Math.round(a.w * W)),
    h: Math.max(1, Math.round(a.h * H))
  }
}

export function annotationActiveAt(a: Annotation, t: number): boolean {
  return isFinite(t) && t >= a.start && t <= a.end
}

export interface Pt {
  x: number
  y: number
}

// Arrow shape as a closed polygon (7 points): shaft rectangle + triangular
// head. Pure geometry shared by the Canvas preview and the ASS path builder,
// so the arrow points the same way and has the same proportions on both sides.
export function arrowPolygon(tail: Pt, head: Pt, thickness: number): Pt[] {
  const dx = head.x - tail.x
  const dy = head.y - tail.y
  const len = Math.hypot(dx, dy)
  const t2 = Math.max(1, thickness)
  if (len < 1e-6) {
    // Degenerate (zero-length): draw a small square dot at the tail.
    const h2 = t2 / 2
    return [
      { x: tail.x - h2, y: tail.y - h2 },
      { x: tail.x + h2, y: tail.y - h2 },
      { x: tail.x + h2, y: tail.y + h2 },
      { x: tail.x - h2, y: tail.y + h2 }
    ]
  }
  const ux = dx / len
  const uy = dy / len
  const nx = -uy
  const ny = ux
  const half = t2 / 2
  const headLen = Math.min(len * 0.45, t2 * 3.5)
  const headHalfW = Math.max(t2, t2 * 1.1)
  const baseX = head.x - ux * headLen
  const baseY = head.y - uy * headLen
  return [
    { x: tail.x + nx * half, y: tail.y + ny * half },
    { x: baseX + nx * half, y: baseY + ny * half },
    { x: baseX + nx * headHalfW, y: baseY + ny * headHalfW },
    { x: head.x, y: head.y },
    { x: baseX - nx * headHalfW, y: baseY - ny * headHalfW },
    { x: baseX - nx * half, y: baseY - ny * half },
    { x: tail.x - nx * half, y: tail.y - ny * half }
  ]
}

// ASS \p1 vector path from polygon points (absolute coords, origin at \pos).
export function assDrawPath(points: Pt[]): string {
  if (points.length === 0) return ''
  const parts: string[] = []
  points.forEach((p, i) => {
    parts.push(`${i === 0 ? 'm' : 'l'} ${Math.round(p.x)} ${Math.round(p.y)}`)
  })
  return parts.join(' ')
}

const ASS_HEADER = (W: number, H: number): string[] => [
  '[Script Info]',
  'ScriptType: v4.00+',
  `PlayResX: ${W}`,
  `PlayResY: ${H}`,
  'WrapStyle: 0',
  'ScaledBorderAndShadow: yes',
  '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1',
  '',
  '[Events]',
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
]

// Build the full .ass file content for a list of (already clip-remapped)
// annotations. Returns null when there is nothing to draw. Pure: no file IO,
// so it is unit-testable; ffmpeg.ts writes the returned string to disk.
export function buildAnnotationAss(annotations: Annotation[] | undefined, W: number, H: number): string | null {
  const list = (annotations || []).filter(
    (a) => a && isFinite(a.start) && isFinite(a.end) && a.end > a.start
  )
  if (list.length === 0) return null

  const scale = annotationScale(H)
  const lines = ASS_HEADER(W, H)

  for (const a of list) {
    const start = assTime(Math.max(0, a.start))
    const end = assTime(Math.max(a.start + 0.01, a.end))
    const col = hexToAssColor(a.color)
    const lw = Math.max(0, Math.round(a.lineWidth * scale))

    if (a.type === 'text') {
      const r = annotationPixelRect(a, W, H)
      const fs = Math.max(4, Math.round((a.fontSize ?? 28) * scale))
      const txt = (a.text ?? '').replace(/\r/g, '').replace(/\n/g, '\\N')
      lines.push(
        `Dialogue: 0,${start},${end},Default,,0,0,0,,{\\an7\\pos(${r.x},${r.y})\\fs${fs}\\c${col}\\bord2\\shad0\\3c&H000000&\\1a&H00&}${txt}`
      )
    } else if (a.type === 'arrow') {
      const tail: Pt = { x: clamp01(a.x) * W, y: clamp01(a.y) * H }
      const head: Pt = { x: clamp01(a.x + a.w) * W, y: clamp01(a.y + a.h) * H }
      const thick = Math.max(1, Math.round(a.lineWidth * scale))
      const path = assDrawPath(arrowPolygon(tail, head, thick))
      lines.push(
        `Dialogue: 0,${start},${end},Default,,0,0,0,,{\\an7\\pos(0,0)\\p1\\bord0\\shad0\\1a&H00&\\c${col}}${path}`
      )
    } else {
      const r = annotationPixelRect(a, W, H)
      const path = `m 0 0 l ${r.w} 0 l ${r.w} ${r.h} l 0 ${r.h}`
      if (a.filled) {
        lines.push(
          `Dialogue: 0,${start},${end},Default,,0,0,0,,{\\an7\\pos(${r.x},${r.y})\\p1\\bord0\\shad0\\1a&H00&\\c${col}}${path}`
        )
      } else {
        lines.push(
          `Dialogue: 0,${start},${end},Default,,0,0,0,,{\\an7\\pos(${r.x},${r.y})\\p1\\bord${lw}\\shad0\\1a&HFF&\\3c${col}}${path}`
        )
      }
    }
  }
  return lines.join('\n')
}