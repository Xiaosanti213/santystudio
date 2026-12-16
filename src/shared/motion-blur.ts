// Motion blur is a 3-frame temporal blend. The renderer preview (Canvas) and
// the main-process export (ffmpeg `tmix`) MUST share identical weights, or the
// on-screen preview stops being WYSIWYG with the exported file. This module is
// the single source of truth imported by both sides.
export const MOTION_BLUR_FRAMES = 3
export const MOTION_BLUR_WEIGHTS = [0.25, 0.35, 0.4] as const

export function motionBlurWeightsStr(): string {
  return MOTION_BLUR_WEIGHTS.join(' ')
}