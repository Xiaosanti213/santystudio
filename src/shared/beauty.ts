import type { BeautyConfig } from './types'

// 8-bit YCbCr (Rec.601) skin gate. Kept as a colour utility only; it is NO
// LONGER used to build the beauty mask. Measured on a real selfie frame the
// face and the warm-lit background overlap almost completely (face cb p50
// 120.8 / cr 141.5, background cb p50 119.1 / cr 134.9), so a binary chroma
// gate marked 63% of the background as "skin" and applied eq pixel-by-pixel.
// The untouched 37% stayed dark next to lifted pixels -> blotchy, pitted
// background. See beautyMaskWeight for the replacement.
const CB_MIN = 95
const CB_MAX = 138
const CR_MIN = 133
const CR_MAX = 175

export function rgbToYcbcr(r: number, g: number, b: number): { y: number; cb: number; cr: number } {
  return {
    y: 0.299 * r + 0.587 * g + 0.114 * b,
    cb: 128 - 0.168736 * r - 0.331264 * g + 0.5 * b,
    cr: 128 + 0.5 * r - 0.418688 * g - 0.081312 * b
  }
}

export function isSkinRgb(r: number, g: number, b: number): boolean {
  const { cb, cr } = rgbToYcbcr(r, g, b)
  return cb >= CB_MIN && cb <= CB_MAX && cr >= CR_MIN && cr <= CR_MAX
}

function clamp(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v
}

// Continuous radial feather: full strength in the centre (where the face is,
// per the "keep your face centred in the circle" framing hint), smoothly down
// to zero at the rim. r = distance / (0.5 * min(w,h)).
// These constants are shared verbatim with the ffmpeg geq expression in
// buildBeautyGraphLines, so preview and export use the identical mask.
export const BEAUTY_MASK_INNER = 0.48
export const BEAUTY_MASK_OUTER = 0.8

export function beautyMaskWeight(x: number, y: number, w: number, h: number): number {
  if (w <= 0 || h <= 0) return 0
  const half = 0.5 * Math.min(w, h)
  const r = Math.hypot(x - w / 2, y - h / 2) / half
  const t = (BEAUTY_MASK_OUTER - r) / (BEAUTY_MASK_OUTER - BEAUTY_MASK_INNER)
  return Math.max(0, Math.min(1, t))
}

// ffmpeg geq expression producing the same 0..255 grey mask as beautyMaskWeight.
// geq's W/H are the frame dimensions; X/Y are integer pixel coordinates.
export function beautyMaskExpr(): string {
  const outer = BEAUTY_MASK_OUTER.toFixed(2)
  const span = (BEAUTY_MASK_OUTER - BEAUTY_MASK_INNER).toFixed(2)
  return `255*max(0,min(1,(${outer}-sqrt((X-W/2)^2+(Y-H/2)^2)/(0.5*min(W,H)))/${span}))`
}

// Mirrors ffmpeg eq=brightness:saturation:gamma:contrast applied on the smoothed layer.
export function eqAdjust(r: number, g: number, b: number, cfg: BeautyConfig): { r: number; g: number; b: number } {
  const luma = (cfg.brighten / 100) * 0.25
  const sat = 1 - (cfg.whitening / 100) * 0.35
  const gamma = 1 + (cfg.whitening / 100) * 0.12
  const contrast = 1.05

  let nr = (r - 128) * contrast + 128
  let ng = (g - 128) * contrast + 128
  let nb = (b - 128) * contrast + 128

  const gray = 0.299 * nr + 0.587 * ng + 0.114 * nb
  nr = gray + (nr - gray) * sat
  ng = gray + (ng - gray) * sat
  nb = gray + (nb - gray) * sat

  const inv = 1 / gamma
  nr = 255 * Math.pow(nr / 255, inv)
  ng = 255 * Math.pow(ng / 255, inv)
  nb = 255 * Math.pow(nb / 255, inv)

  nr += luma * 255
  ng += luma * 255
  nb += luma * 255

  return { r: clamp(nr), g: clamp(ng), b: clamp(nb) }
}

// Blends the smoothed+eq-adjusted layer over the base with the continuous
// radial weight. No per-pixel colour classification, so there are no hard
// edges or isolated specks in the background.
export function blendBeautyPixels(
  base: Uint8ClampedArray,
  smooth: Uint8ClampedArray,
  cfg: BeautyConfig,
  w: number,
  h: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(base.length)
  // 磨皮强度：导出侧 hqdn3d 的降噪量由 cfg.smooth 决定，预览必须同步。
  const smoothAmt = Math.max(0, Math.min(1, cfg.smooth / 100))
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      out[o + 3] = base[o + 3]
      const weight = beautyMaskWeight(x, y, w, h)
      if (weight <= 0.001) {
        out[o] = base[o]
        out[o + 1] = base[o + 1]
        out[o + 2] = base[o + 2]
        continue
      }
      const adj = eqAdjust(
        base[o] + (smooth[o] - base[o]) * smoothAmt,
        base[o + 1] + (smooth[o + 1] - base[o + 1]) * smoothAmt,
        base[o + 2] + (smooth[o + 2] - base[o + 2]) * smoothAmt,
        cfg
      )
      out[o] = base[o] + (adj.r - base[o]) * weight
      out[o + 1] = base[o + 1] + (adj.g - base[o + 1]) * weight
      out[o + 2] = base[o + 2] + (adj.b - base[o + 2]) * weight
    }
  }
  return out
}

// Builds the ffmpeg filtergraph fragment for radially feathered beauty.
export function buildBeautyGraphLines(
  input: string,
  output: string,
  cfg: BeautyConfig,
  tag: string,
  w: number,
  h: number
): string[] {
  const denoise = (cfg.smooth / 100) * 6
  const luma = (cfg.brighten / 100) * 0.25
  const sat = 1 - (cfg.whitening / 100) * 0.35
  const gamma = 1 + (cfg.whitening / 100) * 0.12

  const beaut: string[] = []
  if (denoise > 0.1) beaut.push(`hqdn3d=${denoise.toFixed(2)}`)
  beaut.push(`eq=brightness=${luma.toFixed(3)}:saturation=${sat.toFixed(3)}:gamma=${gamma.toFixed(3)}:contrast=1.05`)

  return [
    `[${input}]split=2[${tag}base][${tag}in];`,
    `[${tag}in]${beaut.join(',')}[${tag}proc];`,
    `color=c=black:s=${w}x${h}:r=1:d=1,format=gray,geq=lum='${beautyMaskExpr()}':cb=128:cr=128[${tag}mask];`,
    `[${tag}base][${tag}proc][${tag}mask]maskedmerge[${output}];`
  ]
}
