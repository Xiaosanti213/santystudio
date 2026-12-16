import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildZoomKeyframes,
  sampleZoomAt,
  springEase,
  springEaseExpr,
  resolveZoomKeyframes
} from '../src/shared/zoom.ts'
import type { MousePoint } from '../src/shared/types.ts'

test('springEase anchors and produces finite values', () => {
  assert.ok(!Number.isNaN(springEase(0)))
  assert.ok(!Number.isNaN(springEase(0.5)))
  assert.ok(!Number.isNaN(springEase(1)))
  assert.ok(springEase(0) < 0.01)
  assert.ok(Math.abs(springEase(1) - 1) < 0.05, 'spring lands near 1 with controlled overshoot')
  assert.ok(springEase(0.5) > 0.9)
})

test('springEaseExpr is a safe ffmpeg expression referencing the input var', () => {
  const expr = springEaseExpr('in_time')
  assert.match(expr, /in_time/)
  assert.doesNotMatch(expr, /in_t(?![a-zA-Z_])/)
  assert.ok(expr.startsWith('(1-exp'))
})

test('buildZoomKeyframes is time-sorted and within sane zoom range', () => {
  const keys = buildZoomKeyframes([], 10)
  assert.ok(keys.length >= 2)
  for (let i = 1; i < keys.length; i++) {
    assert.ok(keys[i].t >= keys[i - 1].t)
  }
  for (const k of keys) {
    assert.ok(k.zoom >= 1 && k.zoom <= 1.3)
    assert.ok(k.cx >= 0 && k.cx <= 1)
    assert.ok(k.cy >= 0 && k.cy <= 1)
  }
  assert.equal(keys[keys.length - 1].t, 10)
})

test('click focus raises zoom and pulls center toward click', () => {
  const mouse: MousePoint[] = [
    { t: 5000, x: 0.8, y: 0.2, click: 'left' as const }
  ]
  const keys = buildZoomKeyframes(mouse, 10)
  const peak = keys.reduce((m, k) => (k.zoom > m.zoom ? k : m), keys[0])
  assert.ok(peak.zoom > 1.1, `expected zoom spike, got ${peak.zoom}`)
  assert.ok(Math.abs(peak.cx - 0.8) < 0.01)
  assert.ok(Math.abs(peak.cy - 0.2) < 0.01)
})

test('sampleZoomAt clamps out-of-range times to endpoints', () => {
  const keys = [
    { t: 0, zoom: 1, cx: 0.5, cy: 0.5 },
    { t: 10, zoom: 1.2, cx: 0.2, cy: 0.8 }
  ]
  const before = sampleZoomAt(keys, -1)
  assert.deepEqual(before, { zoom: 1, cx: 0.5, cy: 0.5 })
  const after = sampleZoomAt(keys, 999)
  assert.deepEqual(after, { zoom: 1.2, cx: 0.2, cy: 0.8 })
  const mid = sampleZoomAt(keys, 5)
  assert.ok(mid.zoom > 1 && mid.zoom < 1.25, `mid zoom overshoot allowed: ${mid.zoom}`)
})

test('sampleZoomAt with no keys returns identity', () => {
  assert.deepEqual(sampleZoomAt([], 5), { zoom: 1, cx: 0.5, cy: 0.5 })
})

test('resolveZoomKeyframes prefers stored manual keyframes', () => {
  const stored = [{ t: 1, zoom: 1.3, cx: 0.5, cy: 0.5 }]
  const resolved = resolveZoomKeyframes(stored, [], 10)
  assert.deepEqual(resolved, stored)
  const auto = resolveZoomKeyframes(undefined, [], 10)
  assert.ok(auto.length > 1)
})