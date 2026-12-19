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

function unit(value: number): number {
  return Math.max(0, Math.min(1, value / 100))
}

export function beautyBlurRadius(cfg: BeautyConfig): number {
  return unit(cfg.smooth) > 0 ? 1.5 : 0
}

function beautyColorParams(cfg: BeautyConfig): { saturation: number; lift: number } {
  const white = unit(cfg.whitening)
  return { saturation: 1 - white * 0.08, lift: white * 0.1 + unit(cfg.brighten) * 0.3 }
}

function colorAdjust(r: number, g: number, b: number, saturation: number, lift: number): { r: number; g: number; b: number } {
  const gray = 0.299 * r + 0.587 * g + 0.114 * b
  const adjust = (v: number): number => {
    const color = gray + (v - gray) * saturation
    return clamp(color + (color * (255 - color) / 255) * lift)
  }
  return { r: adjust(r), g: adjust(g), b: adjust(b) }
}

export function eqAdjust(r: number, g: number, b: number, cfg: BeautyConfig): { r: number; g: number; b: number } {
  const { saturation, lift } = beautyColorParams(cfg)
  return colorAdjust(r, g, b, saturation, lift)
}

const EDGE_THRESHOLD = 32

function smoothChannel(base: number, blurred: number, strength: number): number {
  const difference = blurred - base
  return base + difference * strength * Math.max(0, 1 - Math.abs(difference) / EDGE_THRESHOLD)
}

export function blendBeautyPixels(
  base: Uint8ClampedArray,
  smooth: Uint8ClampedArray,
  cfg: BeautyConfig,
  w: number,
  h: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(base.length)
  const smoothAmt = unit(cfg.smooth)
  const { saturation, lift } = beautyColorParams(cfg)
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
      const adj = colorAdjust(
        smoothChannel(base[o], smooth[o], smoothAmt),
        smoothChannel(base[o + 1], smooth[o + 1], smoothAmt),
        smoothChannel(base[o + 2], smooth[o + 2], smoothAmt),
        saturation,
        lift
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
  const strength = unit(cfg.smooth)
  const { saturation, lift } = beautyColorParams(cfg)
  if (strength === 0 && saturation === 1 && lift === 0) return [`[${input}]null[${output}];`]

  const lines = [`[${input}]format=gbrp,split=2[${tag}base][${tag}in];`]
  let processed = `${tag}in`
  if (strength > 0) {
    const expr = `A+(B-A)*${strength.toFixed(4)}*max(0,1-abs(B-A)/${EDGE_THRESHOLD})`
    lines.push(`[${processed}]split=2[${tag}sharp][${tag}blurin];`)
    lines.push(`[${tag}blurin]gblur=sigma=${beautyBlurRadius(cfg).toFixed(2)}[${tag}blur];`)
    lines.push(`[${tag}sharp][${tag}blur]blend=all_expr='${expr}'[${tag}smooth];`)
    processed = `${tag}smooth`
  }
  if (saturation < 1 || lift > 0) {
    const inv = 1 - saturation
    const matrix = [
      `rr=${(saturation + inv * 0.299).toFixed(6)}`,
      `rg=${(inv * 0.587).toFixed(6)}`,
      `rb=${(inv * 0.114).toFixed(6)}`,
      `gr=${(inv * 0.299).toFixed(6)}`,
      `gg=${(saturation + inv * 0.587).toFixed(6)}`,
      `gb=${(inv * 0.114).toFixed(6)}`,
      `br=${(inv * 0.299).toFixed(6)}`,
      `bg=${(inv * 0.587).toFixed(6)}`,
      `bb=${(saturation + inv * 0.114).toFixed(6)}`
    ].join(':')
    const curve = `val+val*(255-val)/255*${lift.toFixed(4)}`
    lines.push(`[${processed}]colorchannelmixer=${matrix},lutrgb=r='${curve}':g='${curve}':b='${curve}'[${tag}color];`)
    processed = `${tag}color`
  }
  lines.push(`color=c=black:s=${w}x${h}:r=1:d=1,format=gray,geq=lum='${beautyMaskExpr()}':cb=128:cr=128[${tag}mask];`)
  lines.push(`[${tag}base][${processed}][${tag}mask]maskedmerge[${output}];`)
  return lines
}
