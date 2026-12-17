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

// Which renderer MediaRecorder is reporting its encoder start. `screen` is the
// output timeline anchor; `camera`, `mic` and `system` are aligned relative to
// it (each may start a few ms later, so their PTS is shifted forward at finalize).
export type EncoderSource = 'screen' | 'camera' | 'mic' | 'system'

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

// Wall-clock gap (ms) between the main-process tracker anchor (`startedAt`, set
// the moment startSession returns) and the renderer encoder origin
// (`videoStartTs`, sampled in the renderer immediately after rec.start()). The
// trackers stamp every event against the earlier `startedAt`, while the encoded
// picture's PTS=0 lands at the later `videoStartTs`, so every cursor/click/key
// event sits this far ahead of the frame it belongs to. Both timestamps are
// sampled on the same Unix-epoch clock (Date.now() in each process), so the
// difference is directly comparable and free of cross-process clock skew.
export function computeStartupOffset(startedAt: number, videoStartTs: number): number {
  return videoStartTs - startedAt
}

// Shift a timeline of `{ t }` events back by the startup offset so `t` is
// re-anchored to the video's PTS=0 origin (the instant of rec.start()) rather
// than the earlier tracker anchor. `t` is in milliseconds, matching the units
// `recordingElapsed` produces. Events captured before the first encoded frame
// (and the initial t=0 sample) clamp to 0 — nothing can render before the
// video starts — which also guarantees no negative timestamps reach the
// exporter/preview.
//
// The pause offset is intentionally NOT touched here: it was already folded
// into each `t` by `recordingElapsed` before this shift. Because both the
// startup offset and the paused offset are expressed on the same wall-clock
// scale against the same `startedAt` anchor, the anchor cancels exactly and a
// pause/resume cycle introduces zero drift after the correction.
export function applyTimelineOffset<T extends { t: number }>(events: T[], offset: number): T[] {
  if (!offset) return events
  return events.map((e) => ({ ...e, t: Math.max(0, e.t - offset) }))
}