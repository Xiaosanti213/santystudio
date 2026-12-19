import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isSkinRgb,
  eqAdjust,
  beautyMaskWeight,
  beautyMaskExpr,
  BEAUTY_MASK_INNER,
  BEAUTY_MASK_OUTER,
  blendBeautyPixels,
  buildBeautyGraphLines
} from '../src/shared/beauty.ts'
import type { BeautyConfig } from '../src/shared/types.ts'

const cfg: BeautyConfig = { enabled: true, target: 'all', smooth: 60, whitening: 50, brighten: 30 }

test('isSkinRgb gates skin vs non-skin colors via YCbCr (utility only, not the beauty mask)', () => {
  assert.ok(isSkinRgb(200, 150, 120), 'warm skin tone detected')
  assert.ok(!isSkinRgb(0, 0, 255), 'pure blue is not skin')
  assert.ok(!isSkinRgb(0, 128, 0), 'green is not skin')
  assert.ok(!isSkinRgb(128, 128, 128), 'neutral gray is not skin')
})

test('eqAdjust stays within 0..255 and shifts toward brighter/whiter', () => {
  const out = eqAdjust(120, 80, 60, cfg)
  assert.ok(out.r >= 0 && out.r <= 255)
  assert.ok(out.g >= 0 && out.g <= 255)
  assert.ok(out.b >= 0 && out.b <= 255)
  assert.ok(out.r >= 120, 'brighten lifts luminance')
})

test('beautyMaskWeight is continuous, centred and zero at the rim', () => {
  const w = 64
  const h = 64
  assert.equal(beautyMaskWeight(32, 32, w, h), 1, 'centre is full strength')
  assert.equal(beautyMaskWeight(0, 0, w, h), 0, 'corner is untouched')
  assert.equal(beautyMaskWeight(63, 32, w, h), 0, 'right rim is untouched')
  // No isolated specks or hard steps: neighbouring weights never jump.
  let maxJump = 0
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w - 1; x++) {
      maxJump = Math.max(maxJump, Math.abs(beautyMaskWeight(x, y, w, h) - beautyMaskWeight(x + 1, y, w, h)))
    }
  }
  // For a 64px frame one pixel changes r by 1/32, i.e. ~0.098 of the weight.
  assert.ok(maxJump < 0.11, `adjacent weight jump ${maxJump} must be gradual (no binary gate)`)
  assert.ok(BEAUTY_MASK_INNER < BEAUTY_MASK_OUTER)
})

test('blendBeautyPixels applies beauty by radial weight, not by colour classification', () => {
  const w = 16
  const h = 16
  // Uniform colour everywhere. Under the old skin gate the whole frame would
  // flip on/off together; under the radial mask only the centre is lifted,
  // gradually, with no hard cutout or speckles.
  const base = new Uint8ClampedArray(w * h * 4)
  const smooth = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    base.set([200, 150, 120, 255], i * 4)
    smooth.set([230, 190, 160, 255], i * 4)
  }
  const out = blendBeautyPixels(base, smooth, cfg, w, h)
  assert.equal(out.length, base.length)
  const at = (x: number, y: number): number => (y * w + x) * 4
  const centre = at(8, 8)
  const corner = at(0, 0)
  assert.equal(out[corner], base[corner], 'rim is byte-for-byte untouched')
  assert.ok(out[centre] > base[centre], 'centre is beautified')
  // Radially symmetric: mirrored pixels get identical treatment.
  assert.equal(out[at(7, 8)], out[at(9, 8)])
  // No hard edge: adjacent output differences stay small on the middle row.
  let maxStep = 0
  for (let x = 1; x < w; x++) maxStep = Math.max(maxStep, Math.abs(out[at(x, 8)] - out[at(x - 1, 8)]))
  assert.ok(maxStep < 30, `adjacent output step ${maxStep} must not be a binary cutout`)
  for (let i = 3; i < out.length; i += 4) assert.equal(out[i], 255)
})

test('blendBeautyPixels honours cfg.smooth (preview matches export hqdn3d)', () => {
  const w = 3
  const h = 3
  const base = new Uint8ClampedArray(w * h * 4)
  const smooth = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    base.set([200, 150, 120, 255], i * 4)
    smooth.set([230, 190, 160, 255], i * 4)
  }
  const mk = (s: number): BeautyConfig => ({ enabled: true, target: 'all', smooth: s, whitening: 0, brighten: 0 })
  const low = blendBeautyPixels(base, smooth, mk(0), w, h)
  const high = blendBeautyPixels(base, smooth, mk(100), w, h)
  const c = (1 * w + 1) * 4 // centre pixel has full mask weight
  assert.ok(high[c] > low[c], 'stronger smooth moves the frame toward the smoothed layer')
  assert.ok(high[c + 1] >= low[c + 1] && high[c + 2] >= low[c + 2])
})

test('buildBeautyGraphLines emits a continuous radial geq mask into maskedmerge', () => {
  const lines = buildBeautyGraphLines('in', 'out', cfg, 't', 320, 180)
  assert.ok(lines.length >= 4)
  const joined = lines.join('')
  assert.match(joined, /split=2/)
  assert.match(joined, /geq=lum=/)
  assert.match(joined, /maskedmerge/)
  assert.match(joined, /color=c=black:s=320x180/)
  assert.match(joined, /\[out\];?$/)
  assert.ok(lines[0].startsWith('[in]'))
  // The mask expression must use the same constants as the JS preview mask.
  const expr = beautyMaskExpr()
  assert.ok(expr.includes(BEAUTY_MASK_OUTER.toFixed(2)))
  assert.ok(expr.includes((BEAUTY_MASK_OUTER - BEAUTY_MASK_INNER).toFixed(2)))
  assert.ok(joined.includes(expr))
  // No binary chroma gate left in the export path.
  assert.doesNotMatch(joined, /extractplanes|between\(val/)
})
