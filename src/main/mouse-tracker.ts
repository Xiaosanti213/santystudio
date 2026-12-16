import { screen } from 'electron'
import type { MousePoint, SourceBounds } from '../shared/types'
import {
  createPauseState,
  isPaused,
  pauseRecording,
  recordingElapsed,
  resumeRecording,
  type PauseState
} from '../shared/recording-time'
import { startGlobalClicks, stopGlobalClicks, type GlobalClickButton } from './global-hook'

interface Tracker {
  sessionId: string
  points: MousePoint[]
  startedAt: number
  interval: NodeJS.Timeout | null
  bounds: SourceBounds
  lastX: number
  lastY: number
  globalCb?: (btn: GlobalClickButton) => void
  pause: PauseState
}

const trackers = new Map<string, Tracker>()

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

function normalizePoint(bounds: SourceBounds, px: number, py: number): { x: number; y: number } {
  const w = Math.max(1, bounds.w)
  const h = Math.max(1, bounds.h)
  return { x: clamp01((px - bounds.x) / w), y: clamp01((py - bounds.y) / h) }
}

export function resolveBounds(raw?: SourceBounds): SourceBounds {
  if (raw && raw.w > 0 && raw.h > 0) return raw
  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const b = display.workArea
  return { x: b.x, y: b.y, w: b.width, h: b.height }
}

export function startMouseTracking(sessionId: string, bounds?: SourceBounds, startedAt?: number): void {
  const resolved = resolveBounds(bounds)
  const cursor = screen.getCursorScreenPoint()
  const first = normalizePoint(resolved, cursor.x, cursor.y)
  const tracker: Tracker = {
    sessionId,
    points: [{ t: 0, x: first.x, y: first.y }],
    // Anchor on the session's wall-clock start (same instant key-tracking and
    // the startup-offset computation use) so a single `offset` correction
    // applies uniformly to the whole tracked timeline. Falls back to now() if
    // a caller starts tracking outside a session.
    startedAt: startedAt ?? Date.now(),
    interval: null,
    bounds: resolved,
    lastX: cursor.x,
    lastY: cursor.y,
    pause: createPauseState()
  }

  tracker.interval = setInterval(() => {
    if (isPaused(tracker.pause)) return
    const c = screen.getCursorScreenPoint()
    const t = recordingElapsed(tracker.startedAt, tracker.pause, Date.now())
    const moved = c.x !== tracker.lastX || c.y !== tracker.lastY
    if (moved) {
      const p = normalizePoint(tracker.bounds, c.x, c.y)
      tracker.points.push({ t, x: p.x, y: p.y })
      tracker.lastX = c.x
      tracker.lastY = c.y
    }
  }, 16)

  trackers.set(sessionId, tracker)

  const globalCb = (btn: GlobalClickButton): void => markClick(sessionId, btn)
  tracker.globalCb = globalCb
  startGlobalClicks(globalCb)
}

export function markClick(sessionId: string, button: 'left' | 'right' | 'double'): void {
  const tracker = trackers.get(sessionId)
  if (!tracker || isPaused(tracker.pause)) return
  const c = screen.getCursorScreenPoint()
  const p = normalizePoint(tracker.bounds, c.x, c.y)
  tracker.points.push({
    t: recordingElapsed(tracker.startedAt, tracker.pause, Date.now()),
    x: p.x,
    y: p.y,
    click: button
  })
}

export function pauseMouseTracking(sessionId: string): void {
  const tracker = trackers.get(sessionId)
  if (!tracker) return
  pauseRecording(tracker.pause, Date.now())
}

export function resumeMouseTracking(sessionId: string): void {
  const tracker = trackers.get(sessionId)
  if (!tracker) return
  resumeRecording(tracker.pause, Date.now())
}

export function stopMouseTracking(sessionId: string): MousePoint[] {
  const tracker = trackers.get(sessionId)
  if (!tracker) return []
  if (tracker.interval) clearInterval(tracker.interval)
  if (tracker.globalCb) stopGlobalClicks(tracker.globalCb)
  trackers.delete(sessionId)
  return tracker.points
}

export function stopAllMouseTracking(): void {
  for (const sessionId of trackers.keys()) {
    stopMouseTracking(sessionId)
  }
}