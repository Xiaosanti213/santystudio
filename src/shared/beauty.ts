import type { BeautyConfig } from './types'

// 8-bit YCbCr (Rec.601) skin gate, mirrored exactly in the ffmpeg lut expressions below.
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

// Mirrors ffmpeg eq=brightness:saturation:gamma:contrast applied on the smoothed layer.
export function eqAdjust(r: number, g: number, b: number, cfg: BeautyConfig): { r: number; g: number; b: number } {
  const luma = 0.1 + (cfg.brighten / 100) * 0.25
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

// Blends a smoothed+eq-adjusted layer over the base only on skin pixels.
// `base` and `smooth` are RGBA byte arrays of identical length.
export function blendBeautyPixels(
  base: Uint8ClampedArray,
  smooth: Uint8ClampedArray,
  cfg: BeautyConfig,
  w: number,
  h: number
): Uint8ClampedArray {
  const n = w * h
  const mask = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const o = i * 4
    mask[i] = isSkinRgb(base[o], base[o + 1], base[o + 2]) ? 1 : 0
  }

  // Feather the mask with a 3x3 box blur to approximate ffmpeg's gblur(sigma=2.5) on the mask,
  // so the beauty transition at skin edges is soft instead of a hard cutout.
  const feathered = new Float32Array(n)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0
      let count = 0
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy
        if (yy < 0 || yy >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx
          if (xx < 0 || xx >= w) continue
          sum += mask[yy * w + xx]
          count++
        }
      }
      feathered[y * w + x] = count ? sum / count : 0
    }
  }

  const out = new Uint8ClampedArray(base.length)
  const strength = 0.9
  // 磨皮强度：导出侧 hqdn3d 的降噪量由 cfg.smooth 决定，预览必须同步，
  // 否则滑块在预览里完全无效（之前固定 0.9 + 固定 blur(2px)），所见非所得。
  const smoothAmt = Math.max(0, Math.min(1, cfg.smooth / 100))
  for (let i = 0; i < n; i++) {
    const o = i * 4
    const a = feathered[i]
    out[o + 3] = base[o + 3]
    if (a <= 0.001) {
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
    const t = a * strength
    out[o] = base[o] + (adj.r - base[o]) * t
    out[o + 1] = base[o + 1] + (adj.g - base[o + 1]) * t
    out[o + 2] = base[o + 2] + (adj.b - base[o + 2]) * t
  }
  return out
}

// Builds the ffmpeg filtergraph fragment for skin-masked beauty.
// Replaces the old whole-frame hqdn3d+eq+unsharp chain: smoothing/whitening/brightening
// now apply ONLY to detected skin regions, so background text/UI stay perfectly sharp.
export function buildBeautyGraphLines(
  input: string,
  output: string,
  cfg: BeautyConfig,
  tag: string
): string[] {
  const denoise = (cfg.smooth / 100) * 6
  const luma = 0.1 + (cfg.brighten / 100) * 0.25
  const sat = 1 - (cfg.whitening / 100) * 0.35
  const gamma = 1 + (cfg.whitening / 100) * 0.12

  const beaut: string[] = []
  if (denoise > 0.1) beaut.push(`hqdn3d=${denoise.toFixed(2)}`)
  beaut.push(`eq=brightness=${luma.toFixed(3)}:saturation=${sat.toFixed(3)}:gamma=${gamma.toFixed(3)}:contrast=1.05`)

  return [
    `[${input}]split=4[${tag}base][${tag}U][${tag}V][${tag}in];`,
    `[${tag}U]format=yuv444p,extractplanes=u,lut=y='if(between(val,${CB_MIN},${CB_MAX}),255,0)'[${tag}mU];`,
    `[${tag}V]format=yuv444p,extractplanes=v,lut=y='if(between(val,${CR_MIN},${CR_MAX}),255,0)'[${tag}mV];`,
    `[${tag}mU][${tag}mV]blend=all_mode=and,erosion,dilation,gblur=sigma=2.5[${tag}mask];`,
    `[${tag}in]${beaut.join(',')}[${tag}proc];`,
    `[${tag}base][${tag}proc][${tag}mask]maskedmerge[${output}];`
  ]
}