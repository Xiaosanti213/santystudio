import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sampleCursorAt } from '../src/shared/cursor'
import { spotlightAt, spotlightRings, DEFAULT_SPOTLIGHT } from '../src/shared/spotlight'
import type { MousePoint } from '../src/shared/types'

const pts = (n: number, x = 0.5, y = 0.5): MousePoint[] =>
  Array.from({ length: n }, (_, i) => ({ t: i * 100, x, y }))

test('spotlightRings honours the requested ring count and default shape', () => {
  assert.equal(spotlightRings(0).length, DEFAULT_SPOTLIGHT.rings)
  assert.equal(spotlightRings(0, { rings: 3 }).length, 3)
  assert.equal(spotlightRings(0, { rings: 1 }).length, 1)
})

test('spotlightRings emits outer→inner with alpha increasing toward the core', () => {
  const rings = spotlightRings(0, { rings: 8 })
  // outer ring first = largest radius
  for (let i = 1; i < rings.length; i++) {
    assert.ok(rings[i - 1].r >= rings[i].r, 'radii must decrease outer→inner')
  }
  // alpha must be in [0,1] and increase toward the inner core
  for (const ring of rings) {
    assert.ok(ring.alpha >= 0 && ring.alpha <= 1)
  }
  assert.ok(rings.at(-1)!.alpha > rings[0].alpha, 'core must be brighter than edge')
  // innermost ring ≈ baseAlpha (f=0 → exp(0) = 1)
  assert.ok(Math.abs(rings.at(-1)!.alpha - DEFAULT_SPOTLIGHT.baseAlpha) < 1e-9)
  // outermost ring is nearly transparent
  assert.ok(rings[0].alpha < DEFAULT_SPOTLIGHT.baseAlpha * 0.15)
})

test('spotlightRings breathing scales every ring by the pulse factor', () => {
  const opts = { radius: 0.1, amount: 0.2, speed: 1, rings: 5 }
  const rest = spotlightRings(0, opts)
  // speed=1 → sin peaks at t=0.25 (2π·1·0.25 = π/2), pulse = 1 + 0.2 = 1.2
  const peak = spotlightRings(0.25, opts)
  assert.equal(rest.length, peak.length)
  for (let i = 0; i < rest.length; i++) {
    assert.ok(Math.abs(peak[i].r - rest[i].r * 1.2) < 1e-9)
    // alpha depends only on ring index (not pulse), so it must be unchanged
    assert.ok(Math.abs(peak[i].alpha - rest[i].alpha) < 1e-12)
  }
})

test('spotlightRings is a pure function of its inputs', () => {
  const a = spotlightRings(1.7, { rings: 6, radius: 0.08, baseAlpha: 0.6 })
  const b = spotlightRings(1.7, { rings: 6, radius: 0.08, baseAlpha: 0.6 })
  assert.deepEqual(a, b)
})

test('spotlightAt returns null when there is no mouse data', () => {
  assert.equal(spotlightAt([], 1), null)
})

test('spotlightAt pins the glow to the smoothed cursor sample', () => {
  const mouse = [{ t: 0, x: 0.25, y: 0.75 }]
  const sp = spotlightAt(mouse, 0)
  const cur = sampleCursorAt(mouse, 0, 0.06, 2)
  assert.ok(sp)
  assert.equal(sp.x, cur!.x)
  assert.equal(sp.y, cur!.y)
  assert.equal(sp.rings.length, DEFAULT_SPOTLIGHT.rings)
})

test('spotlightAt hides the glow when the cursor is idle beyond maxAge', () => {
  const mouse = [{ t: 0, x: 0.5, y: 0.5 }]
  assert.equal(spotlightAt(mouse, 5, {}, 0.06, 2), null)
  assert.ok(spotlightAt(mouse, 1, {}, 0.06, 2))
})

test('spotlightAt ring geometry equals spotlightRings at the same time', () => {
  const mouse = pts(20, 0.3, 0.4)
  const t = 0.5
  const sp = spotlightAt(mouse, t, { rings: 4 })!
  assert.deepEqual(sp.rings, spotlightRings(t, { rings: 4 }))
})