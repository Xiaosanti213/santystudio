// Playback speed (slow-motion / fast-forward) is applied as a uniform
// time-axis stretch at the very end of both pipelines:
//   - preview:  <video>.playbackRate = speed
//   - export:   setpts=PTS/speed on the fully-composited video frame,
//               atempo chain on the final mixed audio.
// Because every effect (zoom, cursor, subtitles, fades, ...) is already baked
// into the frames / mix before the stretch, speeding the whole timeline up or
// down keeps the preview WYSIWYG with the export — exactly like nudging the
// playhead rate. This module is the single source of truth imported by both
// sides, so the stretch factor can never drift.

export const DEFAULT_SPEED = 1
export const MIN_SPEED = 0.25
export const MAX_SPEED = 4

export function clampSpeed(speed: number | undefined | null): number {
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed <= 0) return DEFAULT_SPEED
  return Math.max(MIN_SPEED, Math.min(MAX_SPEED, speed))
}

// ffmpeg's setpts: a speed of 2 compresses the timeline to half length, so the
// new PTS is the old PTS divided by speed.
export function speedVideoFilter(speed: number): string {
  const s = clampSpeed(speed)
  return `setpts=PTS/${s}`
}

// ffmpeg's `atempo` only accepts a single factor in [0.5, 2.0]. For speeds
// outside that range we chain multiple atempo filters whose product equals the
// requested speed (e.g. 4× → atempo=2,atempo=2; 0.25× → atempo=0.5,atempo=0.5).
// Returns an empty string at speed 1 so no audio filter is inserted at all.
export function speedAudioFilters(speed: number): string {
  const s = clampSpeed(speed)
  if (Math.abs(s - 1) < 1e-9) return ''
  const factors: number[] = []
  let remaining = s
  while (remaining > 2 + 1e-9) {
    factors.push(2)
    remaining /= 2
  }
  while (remaining < 0.5 - 1e-9) {
    factors.push(0.5)
    remaining /= 0.5
  }
  if (Math.abs(remaining - 1) > 1e-9) factors.push(remaining)
  return factors.map((f) => `atempo=${f}`).join(',')
}

// Output timeline length after stretching. Used to rescale progress reporting
// and chapter metadata so neither overshoots nor truncates the real file.
export function outputDuration(editedDuration: number, speed: number): number {
  const s = clampSpeed(speed)
  return editedDuration / s
}