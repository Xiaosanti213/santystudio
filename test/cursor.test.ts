import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sampleCursorAt } from '../src/shared/cursor.ts'
import type { MousePoint } from '../src/shared/types.ts'

const pts = (arr: Array<[number, number, number]>): MousePoint[] =>
  arr.map(([t, x, y]) => ({ t, x, y }))

test('sampleCursorAt returns null for empty input', () => {
  assert.equal(sampleCursorAt([], 0), null)
})

test('sampleCursorAt returns the exact sample when t lands on it', () => {
  const s = sampleCursorAt(pts([[0, 0.2, 0.3], [1000, 0.8, 0.7]]), 0)
  assert.ok(s)
  assert.ok(Math.abs(s.x - 0.2) < 1e-6)
  assert.ok(Math.abs(s.y - 0.3) < 1e-6)
})

test('sampleCursorAt interpolates linearly between two equidistant samples', () => {
  // With a wide smoothing sigma the midpoint is a simple average (equal weights).
  const s = sampleCursorAt(pts([[0, 0.0, 0.0], [1000, 1.0, 1.0]]), 0.5, 1.0)
  assert.ok(s)
  assert.ok(Math.abs(s.x - 0.5) < 1e-6)
  assert.ok(Math.abs(s.y - 0.5) < 1e-6)
})

test('sampleCursorAt smooths away high-frequency jitter', () => {
  // Raw samples alternate +/- 0.1 around 0.5 every 16 ms within a 200 ms
  // window. The smoothed read at the centre should be much closer to 0.5 than
  // the raw nearest sample's deviation.
  const raw: Array<[number, number, number]> = []
  for (let i = 0; i < 25; i++) {
    raw.push([i * 16, 0.5 + (i % 2 === 0 ? 0.1 : -0.1), 0.5])
  }
  const s = sampleCursorAt(pts(raw), 0.2, 0.08)
  assert.ok(s)
  assert.ok(Math.abs(s.x - 0.5) < 0.02, `smoothed x=${s.x} not centred`)
})

test('sampleCursorAt tracks the true mean of a moving cloud', () => {
  // Samples move linearly from x=0→1 over 1s with ±0.05 noise; the smoothed
  // read at t=0.5 should be near 0.5 (not biased by noise).
  const raw: Array<[number, number, number]> = []
  for (let i = 0; i < 60; i++) {
    const t = i * 16.67
    const noise = ((i * 37) % 11) / 110 - 0.05
    raw.push([t, t / 1000 + noise, 0.5])
  }
  const s = sampleCursorAt(pts(raw), 0.5, 0.08)
  assert.ok(s)
  assert.ok(Math.abs(s.x - 0.5) < 0.06, `tracked x=${s.x}`)
})

test('sampleCursorAt clamps coordinates into [0,1]', () => {
  const s = sampleCursorAt(pts([[0, 1.5, -0.5]]), 0)
  assert.ok(s)
  assert.equal(s.x, 1)
  assert.equal(s.y, 0)
})

test('sampleCursorAt falls back to the nearest sample outside the window', () => {
  const s = sampleCursorAt(pts([[5000, 0.3, 0.4]]), 10, 0.06)
  assert.ok(s)
  assert.ok(Math.abs(s.x - 0.3) < 1e-6)
})

test('sampleCursorAt hides the cursor when no sample is within maxAge', () => {
  assert.equal(sampleCursorAt(pts([[0, 0.5, 0.5]]), 5, 0.06, 2), null)
  // Just inside the maxAge window it should still appear.
  assert.ok(sampleCursorAt(pts([[0, 0.5, 0.5]]), 1.9, 0.06, 2))
})

test('sampleCursorAt picks the closer of two neighbours for the nearest fallback', () => {
  const s = sampleCursorAt(pts([[0, 0.0, 0.0], [10000, 1.0, 1.0]]), 1, 0.06)
  assert.ok(s)
  // t=1s is far from both (both > window), nearest is the first (1s away vs 9s).
  assert.ok(Math.abs(s.x - 0.0) < 1e-6)
})

test('sampleCursorAt does not overshoot beyond the data range on a linear path', () => {
  const raw: Array<[number, number, number]> = []
  for (let i = 0; i <= 100; i++) raw.push([i * 10, i / 100, 0.5])
  for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
    const s = sampleCursorAt(pts(raw), t, 0.05)
    assert.ok(s)
    assert.ok(s.x >= 0 && s.x <= 1, `x out of range at t=${t}: ${s.x}`)
    assert.ok(Math.abs(s.x - t) < 0.05, `x=${s.x} far from t=${t}`)
  }
})