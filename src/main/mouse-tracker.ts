import { screen } from 'electron'
import type { MousePoint } from '../shared/types'

interface Tracker {
  sessionId: string
  points: MousePoint[]
  startedAt: number
  interval: NodeJS.Timeout | null
  lastX: number
  lastY: number
}

const trackers = new Map<string, Tracker>()

export function startMouseTracking(sessionId: string): void {
  const cursor = screen.getCursorScreenPoint()
  const tracker: Tracker = {
    sessionId,
    points: [],
    startedAt: Date.now(),
    interval: null,
    lastX: cursor.x,
    lastY: cursor.y
  }

  tracker.interval = setInterval(() => {
    const c = screen.getCursorScreenPoint()
    const t = Date.now() - tracker.startedAt
    const moved = c.x !== tracker.lastX || c.y !== tracker.lastY
    if (moved || tracker.points.length === 0) {
      tracker.points.push({ t, x: c.x, y: c.y })
      tracker.lastX = c.x
      tracker.lastY = c.y
    }
  }, 16)

  trackers.set(sessionId, tracker)
}

export function markClick(sessionId: string, button: 'left' | 'right' | 'double'): void {
  const tracker = trackers.get(sessionId)
  if (!tracker) return
  const c = screen.getCursorScreenPoint()
  tracker.points.push({
    t: Date.now() - tracker.startedAt,
    x: c.x,
    y: c.y,
    click: button
  })
}

export function stopMouseTracking(sessionId: string): MousePoint[] {
  const tracker = trackers.get(sessionId)
  if (!tracker) return []
  if (tracker.interval) clearInterval(tracker.interval)
  trackers.delete(sessionId)
  return tracker.points
}

export function stopAllMouseTracking(): void {
  for (const sessionId of trackers.keys()) {
    stopMouseTracking(sessionId)
  }
}