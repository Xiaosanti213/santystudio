import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cursorTrailAt, DEFAULT_TRAIL } from '../src/shared/cursor-trail'
import { sampleCursorAt } from '../src/shared/cursor'
import type { MousePoint } from '../src/shared/types'

const pts = (n: number, x0 = 0.5, y0 = 0.5): MousePoint[] =>
  Array.from({ length: n }, (_, i) => ({ t: i * 33, x: x0 + (i / n) * 0.4, y: y0 }))

test('cursorTrailAt returns null when there is no cursor at time t', () => {
  // A stationary single point older than maxAge → cursor hidden, no trail.
  assert.equal(cursorTrailAt([{ t: 0, x: 0.5, y: 0.5 }], 5), null)
  assert.equal(cursorTrailAt([], 1), null)
})

test('cursorTrailAt emits samples ordered tail → head', () => {
  const p = pts(60)
  const trail = cursorTrailAt(p, 1)
  assert.ok(trail && trail.length >= 2)
  // x increases over time in the fixture, so the tail (oldest) must be left of
  // the head (newest).
  assert.ok(trail[0].x < trail[trail.length - 1].x, 'tail must precede head in x')
})

test('cursorTrailAt head is exactly the current cursor sample with full alpha and max radius', () => {
  const p = pts(60)
  const t = 1
  const trail = cursorTrailAt(p, t)!
  const cur = sampleCursorAt(p, t, 0.06, 2)!
  const head = trail[trail.length - 1]
  assert.ok(Math.abs(head.x - cur.x) < 1e-9)
  assert.ok(Math.abs(head.y - cur.y) < 1e-9)
  assert.equal(head.alpha, 1)
  assert.equal(head.r, DEFAULT_TRAIL.maxWidth)
})

test('cursorTrailAt alpha and radius taper from tail to head', () => {
  const trail = cursorTrailAt(pts(60), 1)!
  for (let i = 1; i < trail.length; i++) {
    assert.ok(trail[i].alpha >= trail[i - 1].alpha - 1e-12, 'alpha must increase toward head')
    assert.ok(trail[i].r >= trail[i - 1].r - 1e-12, 'radius must increase toward head')
  }
  assert.ok(trail[0].alpha < trail[trail.length - 1].alpha)
  assert.equal(trail[0].r, DEFAULT_TRAIL.minWidth)
  // Tail alpha honours the configured floor.
  assert.ok(Math.abs(trail[0].alpha - DEFAULT_TRAIL.tailAlpha) < 1e-9)
})

test('cursorTrailAt is a pure function of its inputs', () => {
  const p = pts(40)
  const a = cursorTrailAt(p, 0.8, { length: 0.4, spacing: 0.04 })
  const b = cursorTrailAt(p, 0.8, { length: 0.4, spacing: 0.04 })
  assert.deepEqual(a, b)
})

test('cursorTrailAt honours overridden length and spacing', () => {
  const p = pts(90)
  const coarse = cursorTrailAt(p, 2, { length: 0.3, spacing: 0.1 })!
  const fine = cursorTrailAt(p, 2, { length: 0.3, spacing: 0.02 })!
  // length 0.3 / spacing 0.1 → floor(30) + 1 = 4 samples (minus any skipped);
  // length 0.3 / spacing 0.02 → 16 samples. Finer spacing → more samples.
  assert.ok(fine.length > coarse.length, 'finer spacing should yield more samples')
})