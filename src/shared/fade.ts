// Fade envelope shared by the live preview (canvas black overlay + element
// volume) and the export (ffmpeg fade / afade). Returns a [0,1] factor where 1
// means fully visible/audible and 0 means fully faded to black / silence.
// Durations are clamped against half the total so the in/out fades can never
// overlap (which would otherwise punch a hole through the middle of the clip).
export function fadeFactor(t: number, total: number, fadeIn: number, fadeOut: number): number {
  const { fadeIn: fi, fadeOut: fo } = clampFadeDurations(total, fadeIn, fadeOut)
  let f = 1
  if (fi > 0) f = Math.min(f, t / fi)
  if (fo > 0 && total > 0) f = Math.min(f, (total - t) / fo)
  return Math.max(0, Math.min(1, f))
}

export function clampFadeDurations(
  total: number,
  fadeIn: number,
  fadeOut: number
): { fadeIn: number; fadeOut: number } {
  const half = Math.max(0, total / 2)
  return {
    fadeIn: Math.min(Math.max(0, fadeIn), half),
    fadeOut: Math.min(Math.max(0, fadeOut), half)
  }
}