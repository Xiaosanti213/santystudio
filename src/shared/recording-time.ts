// Shared pause/resume time bookkeeping for recordings. The renderer's
// MediaRecorder emits no media timestamps while paused, so every other
// timeline that is keyed to wall-clock time (mouse points, global clicks, key
// presses, and the on-screen record timer) must subtract the accumulated paused
// duration — otherwise the cursor/clicks/zoom drift forward by the total time
// spent paused the moment recording resumes.
//
// This module is intentionally free of Electron/DOM dependencies so the offset
// arithmetic is unit-testable; the main-process trackers and the renderer timer
// both call into the same functions.

export interface PauseState {
  // Wall-clock time the current paused interval started, or null when recording.
  pausedAt: number | null
  // Accumulated paused milliseconds, subtracted from wall time to get the media
  // timeline position.
  pausedOffset: number
}

export function createPauseState(): PauseState {
  return { pausedAt: null, pausedOffset: 0 }
}

// Marks the start of a paused interval. Idempotent: pausing while already
// paused is a no-op (the original pause start is preserved).
export function pauseRecording(state: PauseState, now: number): void {
  if (state.pausedAt !== null) return
  state.pausedAt = now
}

// Closes the current paused interval, folding its duration into the offset.
// Idempotent: resuming while not paused is a no-op. Returns the number of
// milliseconds added to the offset (0 when not paused).
export function resumeRecording(state: PauseState, now: number): number {
  if (state.pausedAt === null) return 0
  const dur = now - state.pausedAt
  state.pausedOffset += dur
  state.pausedAt = null
  return dur
}

export function isPaused(state: PauseState): boolean {
  return state.pausedAt !== null
}

// Recording-elapsed milliseconds on the media timeline: wall time minus the
// session start, minus every completed paused interval. While paused the value
// is frozen at the instant pause began (pausedAt is used in place of now, and
// the in-flight pause is excluded from the offset until resume settles it), so
// the on-screen timer and any paused-time reads never advance during a pause.
export function recordingElapsed(startedAt: number, state: PauseState, now: number): number {
  const effectiveNow = state.pausedAt !== null ? state.pausedAt : now
  return effectiveNow - startedAt - state.pausedOffset
}