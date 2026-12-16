import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  clampCrop,
  cropToDisplay,
  displayToCrop,
  MIN_CROP,
  normalizeRect,
  scaleFactor
} from '../src/shared/region-mapping.ts'

const BOUNDS = { x: 100, y: 50, w: 1920, h: 1080 }

test('scaleFactor is the display-to-source width ratio', () => {
  assert.equal(scaleFactor(BOUNDS, { w: 960, h: 540 }), 0.5)
  assert.equal(scaleFactor(BOUNDS, { w: 1920, h: 1080 }), 1)
})

test('cropToDisplay scales position and size by the factor', () => {
  const d = cropToDisplay({ x: 192, y: 108, w: 960, h: 540 }, BOUNDS, { w: 960, h: 540 })
  assert.deepEqual(d, { x: 96, y: 54, w: 480, h: 270 })
})

test('displayToCrop round-trips cropToDisplay at integer scale', () => {
  const crop = { x: 200, y: 100, w: 800, h: 400 }
  const display = { w: 1920, h: 1080 } // scale 1
  const back = displayToCrop(cropToDisplay(crop, BOUNDS, display), BOUNDS, display)
  assert.deepEqual(back, crop)
})

test('displayToCrop round-trips at fractional scale (sub-pixel rounds back)', () => {
  const crop = { x: 192, y: 108, w: 960, h: 540 }
  const display = { w: 960, h: 540 } // scale 0.5
  const back = displayToCrop(cropToDisplay(crop, BOUNDS, display), BOUNDS, display)
  assert.deepEqual(back, crop)
})

test('clampCrop rejects negative position and enforces min size', () => {
  assert.deepEqual(clampCrop({ x: -50, y: -10, w: 5, h: 5 }, BOUNDS), {
    x: 0,
    y: 0,
    w: MIN_CROP,
    h: MIN_CROP
  })
})

test('clampCrop caps size to bounds and keeps rect inside', () => {
  // width larger than the source, positioned so it would overflow
  assert.deepEqual(clampCrop({ x: 1900, y: 1000, w: 2000, h: 2000 }, BOUNDS), {
    x: 0,
    y: 0,
    w: 1920,
    h: 1080
  })
  // a rect pushed past the right edge slides back in
  assert.deepEqual(clampCrop({ x: 1900, y: 0, w: 100, h: 100 }, BOUNDS), {
    x: 1820,
    y: 0,
    w: 100,
    h: 100
  })
})

test('normalizeRect handles drawing in any direction', () => {
  // top-left to bottom-right
  assert.deepEqual(normalizeRect({ x: 10, y: 20, w: 0, h: 0 }, { x: 50, y: 80 }), {
    x: 10,
    y: 20,
    w: 40,
    h: 60
  })
  // bottom-right to top-left (negative drag)
  assert.deepEqual(normalizeRect({ x: 50, y: 80, w: 0, h: 0 }, { x: 10, y: 20 }), {
    x: 10,
    y: 20,
    w: 40,
    h: 60
  })
})