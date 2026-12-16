import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  hexToAssColor,
  assTime,
  annotationScale,
  annotationPixelRect,
  annotationActiveAt,
  arrowPolygon,
  assDrawPath,
  buildAnnotationAss,
  ANNOTATION_REF_H
} from '../src/shared/annotations.ts'
import type { Annotation } from '../src/shared/types.ts'

const ann = (over: Partial<Annotation> = {}): Annotation => ({
  id: 'a1',
  type: 'box',
  start: 1,
  end: 3,
  x: 0.1,
  y: 0.2,
  w: 0.3,
  h: 0.4,
  color: '#ff4d4f',
  lineWidth: 6,
  ...over
})

test('hexToAssColor converts #rrggbb to ASS &Hbbggrr&', () => {
  assert.equal(hexToAssColor('#ff0000'), '&H0000FF&')
  assert.equal(hexToAssColor('00ff00'), '&H00FF00&')
  assert.equal(hexToAssColor('#ff4d4f'), '&H4F4DFF&')
  assert.equal(hexToAssColor('nope'), '&HFFFFFF&')
  assert.equal(hexToAssColor(''), '&HFFFFFF&')
})

test('assTime formats seconds as H:MM:SS.cs and floors negatives to 0', () => {
  assert.equal(assTime(0), '0:00:00.00')
  assert.equal(assTime(65.5), '0:01:05.50')
  assert.equal(assTime(3661.25), '1:01:01.25')
  assert.equal(assTime(-5), '0:00:00.00')
  assert.equal(assTime(59.999), '0:00:59.99')
})

test('annotationScale scales by stage height against the 1080p reference', () => {
  assert.equal(annotationScale(1080), 1)
  assert.equal(annotationScale(540), 0.5)
  assert.equal(annotationScale(2160), 2)
  assert.equal(annotationScale(0), 0)
  assert.equal(ANNOTATION_REF_H, 1080)
})

test('annotationPixelRect maps normalized coords to pixels, rounds, and floors size at 1', () => {
  const r = annotationPixelRect(ann({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }), 1920, 1080)
  assert.deepEqual(r, { x: 192, y: 216, w: 576, h: 432 })
  // x/y clamp to [0,1]; w/h never collapse below 1px
  const r2 = annotationPixelRect(ann({ x: -1, y: 2, w: 0, h: 0.0001 }), 100, 100)
  assert.equal(r2.x, 0)
  assert.equal(r2.y, 100)
  assert.equal(r2.w, 1)
  assert.equal(r2.h, 1)
})

test('annotationActiveAt treats start/end as inclusive', () => {
  const a = ann({ start: 1, end: 3 })
  assert.equal(annotationActiveAt(a, 0.99), false)
  assert.equal(annotationActiveAt(a, 1), true)
  assert.equal(annotationActiveAt(a, 2), true)
  assert.equal(annotationActiveAt(a, 3), true)
  assert.equal(annotationActiveAt(a, 3.01), false)
})

test('arrowPolygon emits 7 points with the tip at the head and a 4-point dot when degenerate', () => {
  const pts = arrowPolygon({ x: 100, y: 50 }, { x: 200, y: 50 }, 10)
  assert.equal(pts.length, 7)
  // tip (index 3) is exactly the head
  assert.deepEqual(pts[3], { x: 200, y: 50 })
  // shaft base points straddle the tail on the normal axis (x equal to tail.x)
  assert.equal(pts[0].x, 100)
  assert.equal(pts[6].x, 100)
  assert.ok(Math.abs(pts[0].y - pts[6].y - 10) < 1e-6)

  const deg = arrowPolygon({ x: 50, y: 50 }, { x: 50, y: 50 }, 8)
  assert.equal(deg.length, 4)
})

test('assDrawPath starts with a moveto and uses l for subsequent points', () => {
  const s = assDrawPath([
    { x: 1, y: 2 },
    { x: 3, y: 4 },
    { x: 5, y: 6 }
  ])
  assert.equal(s, 'm 1 2 l 3 4 l 5 6')
  assert.equal(assDrawPath([]), '')
})

test('buildAnnotationAss returns null for empty or invalid lists', () => {
  assert.equal(buildAnnotationAss(undefined, 1920, 1080), null)
  assert.equal(buildAnnotationAss([], 1920, 1080), null)
  assert.equal(buildAnnotationAss([ann({ start: 3, end: 1 })], 1920, 1080), null)
  assert.equal(buildAnnotationAss([ann({ start: NaN, end: 3 })], 1920, 1080), null)
})

test('buildAnnotationAss writes the header and a timed outline box with the mapped color', () => {
  const out = buildAnnotationAss([ann({ type: 'box', start: 1, end: 3, color: '#ff0000', filled: false })], 1920, 1080)
  assert.ok(out)
  assert.ok(out!.includes('[Script Info]'))
  assert.ok(out!.includes('PlayResX: 1920'))
  assert.ok(out!.includes('PlayResY: 1080'))
  assert.ok(out!.includes('[Events]'))
  const line = out!.split('\n').find((l) => l.startsWith('Dialogue:'))!
  assert.ok(line.includes('0:00:01.00'))
  assert.ok(line.includes('0:00:03.00'))
  assert.ok(line.includes('\\bord6'))
  assert.ok(line.includes('\\3c&H0000FF&'))
  assert.ok(line.includes('\\1a&HFF&'))
})

test('buildAnnotationAss filled box uses primary fill and no border', () => {
  const out = buildAnnotationAss([ann({ type: 'box', filled: true, color: '#00ff00' })], 1920, 1080)
  assert.ok(out)
  const line = out!.split('\n').find((l) => l.startsWith('Dialogue:'))!
  assert.ok(line.includes('\\bord0'))
  assert.ok(line.includes('\\c&H00FF00&'))
  assert.ok(line.includes('\\1a&H00&'))
})

test('buildAnnotationAss arrow emits a vector path anchored at origin', () => {
  const out = buildAnnotationAss(
    [ann({ type: 'arrow', x: 0, y: 0, w: 0.5, h: 0.5, lineWidth: 8, color: '#ffff00' })],
    1000,
    1000
  )
  assert.ok(out)
  const line = out!.split('\n').find((l) => l.startsWith('Dialogue:'))!
  assert.ok(line.includes('\\p1'))
  assert.ok(line.includes('\\pos(0,0)'))
  assert.ok(line.includes('\\c&H00FFFF&'))
  assert.ok(/m -?\d+ -?\d+/.test(line))
})

test('buildAnnotationAss text uses an7 top-left positioning and scaled font size', () => {
  const out = buildAnnotationAss(
    [ann({ type: 'text', text: '点击这里', x: 0.25, y: 0.5, fontSize: 40, color: '#ffffff' })],
    1920,
    540
  )
  assert.ok(out)
  const line = out!.split('\n').find((l) => l.startsWith('Dialogue:'))!
  assert.ok(line.includes('\\an7'))
  // at H=540 scale=0.5 -> fs 20
  assert.ok(line.includes('\\fs20'))
  assert.ok(line.includes('点击这里'))
  assert.ok(line.includes('\\c&HFFFFFF&'))
})

test('buildAnnotationAss escapes newlines in text as ASS \\N', () => {
  const out = buildAnnotationAss([ann({ type: 'text', text: 'line1\nline2' })], 100, 100)
  assert.ok(out!.includes('line1\\Nline2'))
})