import type { MousePoint } from './types'

export interface CursorSample {
  x: number
  y: number
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

// Stateless cursor position at time `t` (seconds) from a list of mouse samples.
// Applies a Gaussian-weighted local average over samples near `t` to suppress
// the jitter of raw 16 ms polling while still tracking the true path. Because
// it is a pure function of (points, t) with no hidden state, both the Canvas
// preview (per frame) and the burned-in ASS export (per frame) call it with the
// same remapped timeline and obtain a pixel-identical cursor every frame → the
// preview is WYSIWYG with the export, exactly like sampleZoomAt.
//
// `smoothing` is the Gaussian sigma in seconds; 0.06 (~2 frames at 30 fps)
// removes jitter without visibly lagging the cursor.
// `maxAge` (seconds): if the nearest sample is farther away than this, returns
// null so the cursor is hidden instead of freezing at the first/last sample
// when the user isn't moving the mouse.
export function sampleCursorAt(points: MousePoint[], t: number, smoothing = 0.06, maxAge?: number): CursorSample | null {
  if (points.length === 0) return null
  const ms = t * 1000
  const sigma = smoothing * 1000
  const sigma2 = sigma * sigma
  const window = 3 * sigma

  // Binary-search the first sample with t >= ms so we only average a local
  // window (O(window) per frame instead of O(n) — matters for long recordings).
  let lo = 0
  let hi = points.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (points[mid].t < ms) lo = mid + 1
    else hi = mid
  }
  const idx = lo
  const before = idx > 0 ? points[idx - 1] : null
  const after = idx < points.length ? points[idx] : null

  const nearest: MousePoint = before && after
    ? ms - before.t <= after.t - ms
      ? before
      : after
    : (before ?? after ?? points[0])
  const nearestDist = Math.abs(nearest.t - ms)

  if (maxAge !== undefined && nearestDist > maxAge * 1000) {
    return null
  }

  let sx = 0
  let sy = 0
  let sw = 0
  for (let i = idx - 1; i >= 0 && ms - points[i].t <= window; i--) {
    const dt = points[i].t - ms
    const w = Math.exp(-(dt * dt) / (2 * sigma2))
    sx += points[i].x * w
    sy += points[i].y * w
    sw += w
  }
  for (let i = idx; i < points.length && points[i].t - ms <= window; i++) {
    const dt = points[i].t - ms
    const w = Math.exp(-(dt * dt) / (2 * sigma2))
    sx += points[i].x * w
    sy += points[i].y * w
    sw += w
  }

  if (sw === 0) {
    return { x: clamp01(nearest.x), y: clamp01(nearest.y) }
  }

  return { x: clamp01(sx / sw), y: clamp01(sy / sw) }
}