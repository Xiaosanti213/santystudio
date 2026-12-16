import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fadeFactor, clampFadeDurations } from '../src/shared/fade.ts'

test('fadeFactor returns 1 outside any fade window', () => {
  // No fades configured: always fully visible/audible.
  assert.equal(fadeFactor(0, 10, 0, 0), 1)
  assert.equal(fadeFactor(5, 10, 0, 0), 1)
  assert.equal(fadeFactor(10, 10, 0, 0), 1)
})

test('fadeFactor ramps linearly from 0 at the start with fadeIn', () => {
  assert.equal(fadeFactor(0, 10, 2, 0), 0)
  assert.equal(fadeFactor(1, 10, 2, 0), 0.5)
  assert.equal(fadeFactor(2, 10, 2, 0), 1)
  assert.equal(fadeFactor(5, 10, 2, 0), 1)
})

test('fadeFactor ramps linearly to 0 at the end with fadeOut', () => {
  assert.equal(fadeFactor(10, 10, 0, 2), 0)
  assert.equal(fadeFactor(9, 10, 0, 2), 0.5)
  assert.equal(fadeFactor(8, 10, 0, 2), 1)
  assert.equal(fadeFactor(5, 10, 0, 2), 1)
})

test('fadeFactor clamps to [0,1] when the playhead overshoots the timeline', () => {
  assert.equal(fadeFactor(-1, 10, 2, 2), 0)
  assert.equal(fadeFactor(11, 10, 2, 2), 0)
})

test('fadeFactor combines in and out fades', () => {
  // Mid-clip both fades are clear → 1. Start/end are clamped by each ramp.
  assert.equal(fadeFactor(0.5, 10, 1, 1), 0.5)
  assert.equal(fadeFactor(9.5, 10, 1, 1), 0.5)
  assert.equal(fadeFactor(5, 10, 1, 1), 1)
})

test('clampFadeDurations caps each fade at half the total so they never overlap', () => {
  // Requesting 8+8 on a 10s timeline would overlap in the middle; each is
  // clamped to 5s, leaving a 0s plateau but no inverse dip.
  const c = clampFadeDurations(10, 8, 8)
  assert.equal(c.fadeIn, 5)
  assert.equal(c.fadeOut, 5)
})

test('clampFadeDurations rejects negative durations', () => {
  const c = clampFadeDurations(10, -3, -2)
  assert.equal(c.fadeIn, 0)
  assert.equal(c.fadeOut, 0)
})

test('clampFadeDurations leaves valid durations untouched', () => {
  const c = clampFadeDurations(10, 1.5, 2.5)
  assert.equal(c.fadeIn, 1.5)
  assert.equal(c.fadeOut, 2.5)
})