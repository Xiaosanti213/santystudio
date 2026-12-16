import type { MousePoint } from './types'
import { sampleCursorAt } from './cursor'

export interface TrailSample {
  x: number
  y: number
  // 0..1 opacity at this sample: 1 at the head (current cursor), fading toward
  // the tail. The preview canvas and the export ASS both read this exact value
  // → the trail matches pixel-for-pixel between the two renderers.
  alpha: number
  // Radius in canvas-relative units (0..1 of min(width, height)), tapering
  // from `maxWidth` at the head to `minWidth` at the tail.
  r: number
}

export interface TrailOptions {
  // Seconds of cursor history shown behind the cursor.
  length: number
  // Seconds between sampled trail points. Smaller = smoother comet, more work.
  spacing: number
  // Relative radius (0..1 of minDim) at the tail / head of the trail.
  minWidth: number
  maxWidth: number
  // Tail alpha: the oldest sample is this opaque; the head is 1.
  tailAlpha: number
}

export const DEFAULT_TRAIL: TrailOptions = {
  length: 0.28,
  spacing: 0.018,
  minWidth: 0.004,
  maxWidth: 0.02,
  tailAlpha: 0.12
}

// Pure function: the comet trail of the smoothed cursor at time `t`.
// Returns samples ordered tail → head (oldest first, current cursor last), so
// callers can stroke/fill from back to front. Returns null when the cursor is
// idle (no smoothed sample within maxAge) — no trail is drawn for a still
// cursor, matching how the spotlight also hides on idle.
//
// Both the Canvas preview and the burned-in ASS export call this with the same
// remapped timeline every frame; because it is a pure function of (points, t)
// with no hidden state, the trail is identical in both → WYSIWYG.
export function cursorTrailAt(
  points: MousePoint[],
  t: number,
  opts: Partial<TrailOptions> = {},
  smoothing = 0.06,
  maxAge = 2
): TrailSample[] | null {
  const o = { ...DEFAULT_TRAIL, ...opts }
  if (o.length <= 0 || o.spacing <= 0) return []

  const steps = Math.max(1, Math.floor(o.length / o.spacing))
  const out: TrailSample[] = []

  for (let i = 0; i <= steps; i++) {
    const tt = t - o.length + (i / steps) * o.length
    if (tt < 0) continue
    const s = sampleCursorAt(points, tt, smoothing, maxAge)
    if (!s) continue
    const f = i / steps // 0 = tail, 1 = head
    const alpha = o.tailAlpha + (1 - o.tailAlpha) * f
    const r = o.minWidth + (o.maxWidth - o.minWidth) * f
    out.push({ x: s.x, y: s.y, alpha, r })
  }

  // Require a real trail: more than one distinct sample, and the cursor must be
  // present *now* (the head). If the head sample is missing the cursor is idle.
  if (out.length < 2) return null
  const head = out[out.length - 1]
  // Head should correspond to t (within one spacing step). If sampleCursorAt
  // returned null at t, the last pushed sample is stale → no trail.
  const atT = sampleCursorAt(points, t, smoothing, maxAge)
  if (!atT) return null
  // Snap the head to the exact current cursor so the trail always terminates
  // precisely under the cursor in both renderers.
  out[out.length - 1] = { ...head, x: atT.x, y: atT.y, alpha: 1, r: o.maxWidth }
  return out
}