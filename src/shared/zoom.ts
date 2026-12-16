import type { MousePoint, ZoomKeyframe } from './types'

export type { ZoomKeyframe }

export function easeInOutCubic(u: number): number {
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2
}

const SPRING_K = 6
const SPRING_W = 4

export function springEase(u: number): number {
  return 1 - Math.exp(-SPRING_K * u) * Math.cos(SPRING_W * u)
}

export function springEaseExpr(uExpr: string): string {
  return `(1-exp(-${SPRING_K}*(${uExpr}))*cos(${SPRING_W}*(${uExpr})))`
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

export function buildZoomKeyframes(
  mouse: MousePoint[],
  duration: number,
  maxFrames = 36
): ZoomKeyframe[] {
  const step = Math.max(0.8, duration / maxFrames)
  const keys: ZoomKeyframe[] = []
  const clicks = mouse.filter((p) => p.click)
  for (let t = 0; t <= duration + 0.001; t += step) {
    const lo = t - step / 2
    const hi = t + step / 2
    const near = mouse.filter((p) => p.t / 1000 >= lo && p.t / 1000 < hi)
    let cx = 0.5
    let cy = 0.5
    let zoom = 1.0
    if (near.length) {
      const focus = near.filter((p) => p.click).length ? near.filter((p) => p.click) : near
      cx = focus.reduce((s, p) => s + p.x, 0) / focus.length
      cy = focus.reduce((s, p) => s + p.y, 0) / focus.length
      zoom = 1.12
    }
    if (clicks.some((c) => Math.abs(c.t / 1000 - t) < step)) zoom = 1.2
    keys.push({ t, zoom, cx, cy })
  }
  if (keys.length === 0 || keys[keys.length - 1].t < duration) {
    keys.push({ t: duration, zoom: 1, cx: 0.5, cy: 0.5 })
  }
  return keys
}

export function sampleZoomAt(
  keys: ZoomKeyframe[],
  t: number
): { zoom: number; cx: number; cy: number } {
  if (keys.length === 0) return { zoom: 1, cx: 0.5, cy: 0.5 }
  if (t <= keys[0].t) return { zoom: keys[0].zoom, cx: keys[0].cx, cy: keys[0].cy }
  const last = keys[keys.length - 1]
  if (t >= last.t) return { zoom: last.zoom, cx: last.cx, cy: last.cy }
  let i = 0
  while (i < keys.length - 2 && keys[i + 1].t < t) i++
  const a = keys[i]
  const b = keys[i + 1]
  const span = Math.max(0.0001, b.t - a.t)
  const u = clamp01((t - a.t) / span)
  const ue = springEase(u)
  return {
    zoom: a.zoom + (b.zoom - a.zoom) * ue,
    cx: a.cx + (b.cx - a.cx) * ue,
    cy: a.cy + (b.cy - a.cy) * ue
  }
}

export function resolveZoomKeyframes(
  stored: ZoomKeyframe[] | undefined,
  mouse: MousePoint[],
  duration: number
): ZoomKeyframe[] {
  if (stored && stored.length > 0) return stored
  return buildZoomKeyframes(mouse, duration)
}