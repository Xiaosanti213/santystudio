import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  remapTime,
  remapPoints,
  remapSubs,
  remapMasks,
  remapZoomKeys,
  remapChapters,
  buildChapterMetadata,
  srtFromSubtitles
} from '../src/main/ffmpeg.ts'
import type { Chapter, Clip, MaskRegion, MousePoint, SubtitleSegment, WordToken } from '../src/shared/types.ts'
import type { ZoomKeyframe } from '../src/shared/zoom.ts'

function clip(sourceStart: number, start: number, end: number): Clip {
  return { id: `c${sourceStart}-${start}`, sourceStart, start, end }
}

// source [0..2] kept as edited [0..2]; source [2..5] removed; source [5..10] kept as edited [2..7]
const TWO = [clip(0, 0, 2), clip(5, 2, 7)]

test('remapTime maps instants inside kept spans and returns null inside removed spans', () => {
  assert.equal(remapTime(1, TWO), 1)
  assert.equal(remapTime(2, TWO), 2)
  assert.equal(remapTime(5, TWO), 2)
  assert.equal(remapTime(7, TWO), 4)
  assert.equal(remapTime(10, TWO), 7)
  assert.equal(remapTime(3, TWO), null)
  assert.equal(remapTime(99, TWO), null)
})

test('remapPoints retimes kept mouse points (ms) and drops points inside removed spans', () => {
  const pts: MousePoint[] = [
    { t: 1000, x: 0.1, y: 0.1 },
    { t: 3000, x: 0.5, y: 0.5 },
    { t: 6000, x: 0.9, y: 0.9, click: 'left' }
  ]
  const out = remapPoints(pts, TWO)
  assert.equal(out.length, 2)
  assert.equal(out[0].t, 1000)
  assert.equal(out[1].t, 3000)
  assert.equal(out[1].click, 'left')
  assert.deepEqual(out.map((p) => p.x), [0.1, 0.9])
})

function sub(id: string, start: number, end: number, text: string, words?: WordToken[]): SubtitleSegment {
  return { id, start, end, text, words }
}

test('remapSubs keeps only words overlapping kept spans and rebuilds the segment range', () => {
  const subs = [
    sub('a', 1, 2, 'hello world', [
      { id: 'a-w0', text: 'hello', start: 1, end: 1.5 },
      { id: 'a-w1', text: 'world', start: 1.5, end: 2 }
    ]),
    sub('b', 5, 7, 'after cut', [
      { id: 'b-w0', text: 'after', start: 5, end: 6 },
      { id: 'b-w1', text: 'cut', start: 6, end: 7 }
    ])
  ]
  const out = remapSubs(subs, TWO)
  assert.equal(out.length, 2)
  // 'b' originally at source 5..7 maps to edited 2..4 and must sort first by start
  assert.equal(out[0].text, 'hello world')
  assert.equal(out[0].start, 1)
  assert.equal(out[0].end, 2)
  assert.equal(out[1].text, 'after cut')
  assert.equal(out[1].start, 2)
  assert.equal(out[1].end, 4)
  assert.equal(out[1].words?.[0].start, 2)
  assert.equal(out[1].words?.[1].end, 4)
})

test('remapSubs drops a subtitle fully inside a removed span', () => {
  const subs = [sub('gone', 3, 4.5, 'removed', [{ id: 'gone-w0', text: 'removed', start: 3, end: 4.5 }])]
  assert.equal(remapSubs(subs, TWO).length, 0)
})

test('remapSubs joins CJK words without spaces and latin words with spaces', () => {
  const cjk = sub('c', 1, 2, '你好世界', [
    { id: 'c-w0', text: '你好', start: 1, end: 1.5 },
    { id: 'c-w1', text: '世界', start: 1.5, end: 2 }
  ])
  assert.equal(remapSubs([cjk], TWO)[0].text, '你好世界')
  const lat = sub('l', 1, 2, 'a b', [
    { id: 'l-w0', text: 'a', start: 1, end: 1.5 },
    { id: 'l-w1', text: 'b', start: 1.5, end: 2 }
  ])
  assert.equal(remapSubs([lat], TWO)[0].text, 'a b')
})

test('remapMasks drops masks wholly inside a removed span and retimes kept masks', () => {
  const masks: MaskRegion[] = [
    { id: 'm1', x: 0, y: 0, w: 0.5, h: 0.5, type: 'blur', start: 1, end: 2 },
    { id: 'm2', x: 0, y: 0, w: 0.5, h: 0.5, type: 'blur', start: 3, end: 4 },
    { id: 'm3', x: 0, y: 0, w: 0.5, h: 0.5, type: 'blur', start: 6, end: 8 }
  ]
  const out = remapMasks(masks, TWO)
  assert.equal(out.length, 2)
  assert.equal(out[0].id, 'm1')
  assert.equal(out[0].start, 1)
  assert.equal(out[0].end, 2)
  assert.equal(out[1].id, 'm3')
  assert.equal(out[1].start, 3)
  assert.equal(out[1].end, 5)
})

test('remapZoomKeys drops keyframes in removed spans, retimes and re-sorts the rest', () => {
  const keys: ZoomKeyframe[] = [
    { t: 6, zoom: 1.5, cx: 0.5, cy: 0.5 },
    { t: 1, zoom: 1.1, cx: 0.2, cy: 0.2 },
    { t: 3, zoom: 2, cx: 0.9, cy: 0.1 }
  ]
  const out = remapZoomKeys(keys, TWO)
  assert.equal(out.length, 2)
  assert.equal(out[0].t, 1)
  assert.equal(out[1].t, 3)
  assert.equal(out[1].zoom, 1.5)
})

test('remapZoomKeys returns empty for undefined/empty input', () => {
  assert.deepEqual(remapZoomKeys(undefined, TWO), [])
  assert.deepEqual(remapZoomKeys([], TWO), [])
})

test('srtFromSubtitles emits a parseable SRT with sequential indices and HH:MM:SS,mmm timestamps', () => {
  const srt = srtFromSubtitles([
    sub('a', 0, 1.5, '第一句'),
    sub('b', 2.25, 3, 'second')
  ])
  const lines = srt.split(/\r?\n/)
  assert.ok(lines.includes('1'))
  assert.ok(lines.includes('2'))
  assert.ok(lines.some((l) => l.includes('00:00:00,000 --> 00:00:01,500')))
  assert.ok(lines.some((l) => l.includes('00:00:02,250 --> 00:00:03,000')))
  assert.ok(srt.includes('第一句'))
  assert.ok(srt.includes('second'))
})

function chapter(start: number, title: string): Chapter {
  return { id: `ch-${start}`, start, title }
}

test('remapChapters keeps source times when nothing was cut', () => {
  const all = [clip(0, 0, 10)]
  const out = remapChapters([chapter(0, 'Intro'), chapter(5, 'Mid')], all)
  assert.equal(out.length, 2)
  assert.equal(out[0].start, 0)
  assert.equal(out[1].start, 5)
})

test('remapChapters retimes kept chapters and re-sorts by edited start', () => {
  const out = remapChapters([chapter(6, 'B'), chapter(1, 'A')], TWO)
  assert.equal(out.length, 2)
  assert.equal(out[0].title, 'A')
  assert.equal(out[0].start, 1)
  assert.equal(out[1].title, 'B')
  assert.equal(out[1].start, 3)
})

test('remapChapters snaps a marker inside a removed span to the next kept start', () => {
  const out = remapChapters([chapter(3, 'snapped')], TWO)
  assert.equal(out.length, 1)
  assert.equal(out[0].start, 2)
})

test('remapChapters drops a marker past the last kept span with nothing after it', () => {
  assert.equal(remapChapters([chapter(99, 'gone')], TWO).length, 0)
})

test('buildChapterMetadata emits a valid ffmetadata file with millisecond ranges', () => {
  const meta = buildChapterMetadata([chapter(0, 'Intro'), chapter(2, 'Main')], 5)
  assert.ok(meta.startsWith(';FFMETADATA1'))
  assert.equal(meta.split('[CHAPTER]').length - 1, 2)
  assert.ok(meta.includes('START=0'))
  assert.ok(meta.includes('START=2000'))
  assert.ok(meta.includes('END=5000'))
  assert.ok(meta.includes('title=Intro'))
  assert.ok(meta.includes('title=Main'))
  const firstEnd = meta.match(/START=0\nEND=(\d+)/)
  assert.ok(firstEnd)
  assert.equal(firstEnd![1], '2000')
})