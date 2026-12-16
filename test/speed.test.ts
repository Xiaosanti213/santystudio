import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_SPEED,
  MIN_SPEED,
  MAX_SPEED,
  clampSpeed,
  speedVideoFilter,
  speedAudioFilters,
  outputDuration
} from '../src/shared/speed.ts'

test('clampSpeed returns default for invalid input', () => {
  assert.equal(clampSpeed(undefined), DEFAULT_SPEED)
  assert.equal(clampSpeed(null), DEFAULT_SPEED)
  assert.equal(clampSpeed(NaN), DEFAULT_SPEED)
  assert.equal(clampSpeed(Infinity), DEFAULT_SPEED)
  assert.equal(clampSpeed(0), 1)
})

test('clampSpeed clamps to the supported range and passes through valid values', () => {
  assert.equal(clampSpeed(MIN_SPEED), 0.25)
  assert.equal(clampSpeed(MAX_SPEED), 4)
  assert.equal(clampSpeed(0.1), MIN_SPEED)
  assert.equal(clampSpeed(10), MAX_SPEED)
  assert.equal(clampSpeed(1.5), 1.5)
  assert.equal(clampSpeed(1), 1)
})

test('speedVideoFilter divides PTS by speed', () => {
  assert.equal(speedVideoFilter(1), 'setpts=PTS/1')
  assert.equal(speedVideoFilter(2), 'setpts=PTS/2')
  assert.equal(speedVideoFilter(0.5), 'setpts=PTS/0.5')
  assert.equal(speedVideoFilter(0.1), `setpts=PTS/${MIN_SPEED}`)
})

test('speedAudioFilters is empty at 1x (no-op chain)', () => {
  assert.equal(speedAudioFilters(1), '')
  assert.equal(speedAudioFilters(undefined as unknown as number), '')
})

test('speedAudioFilters stays within a single atempo for [0.5, 2.0]', () => {
  assert.equal(speedAudioFilters(0.5), 'atempo=0.5')
  assert.equal(speedAudioFilters(2), 'atempo=2')
  assert.equal(speedAudioFilters(1.5), 'atempo=1.5')
  assert.equal(speedAudioFilters(0.75), 'atempo=0.75')
})

test('speedAudioFilters chains factors whose product equals the speed for out-of-range values', () => {
  const parse = (s: string) => s.split(',').map((f) => parseFloat(f.replace('atempo=', '')))
  const product = (arr: number[]) => arr.reduce((a, b) => a * b, 1)

  let factors = parse(speedAudioFilters(4))
  assert.ok(factors.every((f) => f >= 0.5 && f <= 2), 'every factor must be in [0.5, 2]')
  assert.ok(Math.abs(product(factors) - 4) < 1e-9, `product should be 4, got ${product(factors)}`)

  factors = parse(speedAudioFilters(0.25))
  assert.ok(factors.every((f) => f >= 0.5 && f <= 2))
  assert.ok(Math.abs(product(factors) - 0.25) < 1e-9)

  factors = parse(speedAudioFilters(3))
  assert.ok(factors.every((f) => f >= 0.5 && f <= 2))
  assert.ok(Math.abs(product(factors) - 3) < 1e-9)

  factors = parse(speedAudioFilters(0.333))
  assert.ok(factors.every((f) => f >= 0.5 && f <= 2))
  assert.ok(Math.abs(product(factors) - 0.333) < 1e-6)
})

test('outputDuration divides edited duration by speed', () => {
  assert.equal(outputDuration(10, 1), 10)
  assert.equal(outputDuration(10, 2), 5)
  assert.equal(outputDuration(10, 0.5), 20)
  assert.equal(outputDuration(0, 4), 0)
})

test('speed helpers are pure: repeated calls return identical results', () => {
  assert.equal(speedVideoFilter(2), speedVideoFilter(2))
  assert.equal(speedAudioFilters(4), speedAudioFilters(4))
  assert.equal(outputDuration(8, 0.5), outputDuration(8, 0.5))
})