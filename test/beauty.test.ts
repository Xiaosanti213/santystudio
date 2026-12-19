import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isSkinRgb,
  eqAdjust,
  blendBeautyPixels,
  buildBeautyGraphLines
} from '../src/shared/beauty.ts'
import type { BeautyConfig } from '../src/shared/types.ts'

const cfg: BeautyConfig = { enabled: true, target: 'all', smooth: 60, whitening: 50, brighten: 30 }

test('isSkinRgb gates skin vs non-skin colors via YCbCr', () => {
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

test('blendBeautyPixels leaves far non-skin pixels untouched, feathers edges, alters skin', () => {
  // 4x1: [skin, blue, blue, blue] -> the 3x3 feather only reaches 1 px out,
  // so pixel index 2/3 stay pristine while index 1 (adjacent to skin) gets a light blend.
  const w = 4
  const h = 1
  const base = new Uint8ClampedArray([
    200, 150, 120, 255,
    0, 0, 255, 255,
    0, 0, 255, 255,
    0, 0, 255, 255
  ])
  const smooth = new Uint8ClampedArray([
    230, 190, 160, 255,
    10, 10, 255, 255,
    10, 10, 255, 255,
    10, 10, 255, 255
  ])
  const out = blendBeautyPixels(base, smooth, cfg, w, h)
  assert.equal(out.length, base.length)

  // far non-skin pixels (indices 2 & 3) pass through byte-for-byte
  for (const p of [8, 12]) {
    assert.equal(out[p], base[p])
    assert.equal(out[p + 1], base[p + 1])
    assert.equal(out[p + 2], base[p + 2])
  }
  // skin pixel (index 0) moves toward the smoothed layer
  assert.notEqual(out[0], base[0])
  assert.ok(out[0] > base[0] && out[0] <= smooth[0])
  // adjacent non-skin pixel (index 1) is feathered: touched by the mask blur,
  // but blend target is eqAdjust(smooth), so only assert it changed & stayed in range.
  assert.notEqual(out[4], base[4])
  assert.ok(out[4] >= 0 && out[4] <= 255)
  assert.ok(out[5] >= 0 && out[5] <= 255)
  assert.ok(out[6] >= 0 && out[6] <= 255)
  // alpha preserved everywhere
  for (let i = 3; i < out.length; i += 4) assert.equal(out[i], 255)
})

test('blendBeautyPixels honours cfg.smooth (preview matches export hqdn3d)', () => {
  const w = 1
  const h = 1
  const base = new Uint8ClampedArray([200, 150, 120, 255])
  const smooth = new Uint8ClampedArray([230, 190, 160, 255])
  const mk = (s: number): BeautyConfig => ({ enabled: true, target: 'all', smooth: s, whitening: 0, brighten: 0 })
  const low = blendBeautyPixels(base, smooth, mk(0), w, h)
  const high = blendBeautyPixels(base, smooth, mk(100), w, h)
  assert.ok(high[0] > low[0], 'stronger smooth moves skin toward the smoothed layer')
  assert.ok(high[1] >= low[1] && high[2] >= low[2])
})

test('buildBeautyGraphLines emits a maskedmerge skin-mask graph ending at the output label', () => {
  const lines = buildBeautyGraphLines('in', 'out', cfg, 't')
  assert.ok(lines.length >= 6)
  const joined = lines.join('')
  assert.match(joined, /split=4/)
  assert.match(joined, /extractplanes=u/)
  assert.match(joined, /extractplanes=v/)
  assert.match(joined, /maskedmerge/)
  assert.match(joined, /\[out\];?$/)
  // the requested input feeds the graph
  assert.ok(lines[0].startsWith('[in]'))
})