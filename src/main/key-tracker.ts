import type { KeyPressEvent } from '../shared/types'
import { startGlobalKeys, stopGlobalKeys, type GlobalKeyEvent } from './global-hook'
import { buildKeyEvent, type KeyDedupState } from '../shared/key-display'
import {
  createPauseState,
  isPaused,
  pauseRecording,
  recordingElapsed,
  resumeRecording,
  type PauseState
} from '../shared/recording-time'

interface Tracker {
  sessionId: string
  keys: KeyPressEvent[]
  startedAt: number
  dedup: KeyDedupState | null
  globalCb?: (e: GlobalKeyEvent) => void
  pause: PauseState
}

const trackers = new Map<string, Tracker>()

export function startKeyTracking(sessionId: string, startedAt: number): void {
  const tracker: Tracker = {
    sessionId,
    keys: [],
    startedAt,
    dedup: null,
    pause: createPauseState()
  }
  const globalCb = (e: GlobalKeyEvent): void => {
    if (isPaused(tracker.pause)) return
    const t = recordingElapsed(tracker.startedAt, tracker.pause, e.t)
    const { event, state } = buildKeyEvent(
      { keycode: e.keycode, ctrl: e.ctrl, alt: e.alt, shift: e.shift, meta: e.meta, t },
      tracker.dedup
    )
    tracker.dedup = state
    if (event) tracker.keys.push(event)
  }
  tracker.globalCb = globalCb
  trackers.set(sessionId, tracker)
  startGlobalKeys(globalCb)
}

export function pauseKeyTracking(sessionId: string): void {
  const tracker = trackers.get(sessionId)
  if (!tracker) return
  pauseRecording(tracker.pause, Date.now())
}

export function resumeKeyTracking(sessionId: string): void {
  const tracker = trackers.get(sessionId)
  if (!tracker) return
  resumeRecording(tracker.pause, Date.now())
}

export function stopKeyTracking(sessionId: string): KeyPressEvent[] {
  const tracker = trackers.get(sessionId)
  if (!tracker) return []
  if (tracker.globalCb) stopGlobalKeys(tracker.globalCb)
  trackers.delete(sessionId)
  return tracker.keys
}

export function stopAllKeyTracking(): void {
  for (const sessionId of trackers.keys()) {
    stopKeyTracking(sessionId)
  }
}