import { test } from 'node:test'
import assert from 'node:assert/strict'
import { computeKeepClips, fmtTime, findSilentGaps, editedToSourceTime, sourceToEditedTime, keepClipAtSource, nextKeepStartAfter } from '../src/renderer/src/lib/clips.ts'
import type { Clip, SubtitleSegment } from '../src/shared/types.ts'

function seg(id: string, start: number, end: number, text = 'x'): SubtitleSegment {
  return { id, text, start, end }
}

test('fmtTime formats minutes/seconds/tenths', () => {
  assert.equal(fmtTime(0), '00:00.0')
  assert.equal(fmtTime(65.4), '01:05.4')
  assert.equal(fmtTime(59.99), '00:59.9')
})

test('no removals keeps the whole timeline as one clip', () => {
  const clips = computeKeepClips(10, [seg('a', 0, 2), seg('b', 3, 5)], [])
  assert.equal(clips.length, 1)
  assert.deepEqual(clips[0], { id: 'clip-0', sourceStart: 0, start: 0, end: 10 })
})

test('removed subtitle segment is excised and timeline remapped', () => {
  const clips = computeKeepClips(5, [seg('a', 0, 1), seg('b', 2, 3)], ['b'])
  assert.equal(clips.length, 2)
  assert.deepEqual(clips[0], { id: 'clip-0', sourceStart: 0, start: 0, end: 2 })
  assert.deepEqual(clips[1], { id: 'clip-1', sourceStart: 3, start: 2, end: 4 })
})

test('adjacent removals merge into one cut', () => {
  const clips = computeKeepClips(10, [seg('a', 0, 1), seg('b', 1, 2)], ['a', 'b'])
  assert.equal(clips.length, 1)
  assert.equal(clips[0].sourceStart, 2)
  assert.equal(clips[0].start, 0)
  assert.equal(clips[0].end, 8)
})

test('manual cuts are merged with subtitle cuts', () => {
  const clips = computeKeepClips(10, [seg('a', 0, 1)], ['a'], [{ id: 'm', start: 5, end: 6 }])
  assert.equal(clips.length, 2)
  assert.equal(clips[0].sourceStart, 1)
  assert.equal(clips[0].end, 4)
  assert.equal(clips[1].sourceStart, 6)
  assert.equal(clips[1].start, 4)
  assert.equal(clips[1].end, 8)
})

test('keep gaps shorter than 0.05s are dropped', () => {
  const clips = computeKeepClips(3, [seg('a', 0, 1), seg('b', 1.02, 2)], ['a', 'b'])
  assert.equal(clips.length, 1)
  assert.equal(clips[0].sourceStart, 2)
  assert.equal(clips[0].end, 1)
})

test('word-level removals are honored', () => {
  const s: SubtitleSegment = {
    id: 's',
    text: 'hello world',
    start: 0,
    end: 2,
    words: [
      { id: 'w1', text: 'hello', start: 0, end: 1 },
      { id: 'w2', text: 'world', start: 1, end: 2 }
    ]
  }
  const clips = computeKeepClips(3, [s], ['w1'])
  assert.equal(clips.length, 1)
  assert.equal(clips[0].sourceStart, 1)
  assert.equal(clips[0].start, 0)
  assert.equal(clips[0].end, 2)
})

test('findSilentGaps finds a long gap between voiced segments and trims padding', () => {
  const gaps = findSilentGaps(10, [seg('a', 0, 2), seg('b', 5, 7)])
  // middle gap [2, 5] → [2.2, 4.8]; trailing silence [7, 10] → [7.2, 9.8]
  assert.equal(gaps.length, 2)
  assert.deepEqual(gaps[0], { id: 'silence-1', start: 2.2, end: 4.8 })
  assert.deepEqual(gaps[1], { id: 'silence-2', start: 7.2, end: 9.8 })
})

test('findSilentGaps ignores gaps shorter than minGapSeconds', () => {
  // duration ends exactly at the last voiced interval, so there is no trailing silence
  const gaps = findSilentGaps(4, [seg('a', 0, 2), seg('b', 2.5, 4)], { minGapSeconds: 1 })
  // gap [2, 2.5] = 0.5s, after padding even smaller → no cut
  assert.equal(gaps.length, 0)
})

test('findSilentGaps cuts leading and trailing silence', () => {
  const gaps = findSilentGaps(10, [seg('a', 3, 5)])
  // leading [0, 3] → [0.2, 2.8] = 2.6s, trailing [5, 10] → [5.2, 9.8] = 4.6s
  assert.equal(gaps.length, 2)
  assert.deepEqual(gaps[0], { id: 'silence-0', start: 0.2, end: 2.8 })
  assert.deepEqual(gaps[1], { id: 'silence-1', start: 5.2, end: 9.8 })
})

test('findSilentGaps merges overlapping word timings', () => {
  const s: SubtitleSegment = {
    id: 's',
    text: 'hi there',
    start: 0,
    end: 4,
    words: [
      { id: 'w1', text: 'hi', start: 0, end: 1 },
      { id: 'w2', text: 'there', start: 0.9, end: 2 }
    ]
  }
  const gaps = findSilentGaps(8, [s, seg('b', 6, 7)])
  // w1/w2 merge to [0, 2]; gap [2, 6] → [2.2, 5.8] = 3.6s (leading silence [0,0] consumes index 0)
  assert.equal(gaps.length, 1)
  assert.deepEqual(gaps[0], { id: 'silence-1', start: 2.2, end: 5.8 })
})

test('findSilentGaps returns empty for a fully voiced timeline', () => {
  const gaps = findSilentGaps(5, [seg('a', 0, 5)])
  assert.equal(gaps.length, 0)
})

function clip(sourceStart: number, start: number, end: number): Clip {
  return { id: `c${sourceStart}-${start}`, sourceStart, start, end }
}

test('editedToSourceTime is identity when nothing was cut', () => {
  const clips = [clip(0, 0, 10)]
  assert.equal(editedToSourceTime(0, clips), 0)
  assert.equal(editedToSourceTime(4.2, clips), 4.2)
  assert.equal(editedToSourceTime(10, clips), 10)
})

test('editedToSourceTime skips a removed middle span', () => {
  // source [0..2] kept as edited [0..2]; source [2..5] removed; source [5..10] kept as edited [2..7]
  const clips = [clip(0, 0, 2), clip(5, 2, 7)]
  assert.equal(editedToSourceTime(1, clips), 1)
  assert.equal(editedToSourceTime(2, clips), 5)
  assert.equal(editedToSourceTime(3, clips), 6)
  assert.equal(editedToSourceTime(6.5, clips), 9.5)
  assert.equal(editedToSourceTime(7, clips), 10)
})

test('editedToSourceTime maps a leading cut so edited 0 lands on the first kept source frame', () => {
  // source [0..3] removed; source [3..10] kept as edited [0..7]
  const clips = [clip(3, 0, 7)]
  assert.equal(editedToSourceTime(0, clips), 3)
  assert.equal(editedToSourceTime(2, clips), 5)
  assert.equal(editedToSourceTime(7, clips), 10)
})

test('editedToSourceTime clamps to the last source frame past the edited end', () => {
  const clips = [clip(0, 0, 2), clip(5, 2, 7)]
  assert.equal(editedToSourceTime(99, clips), 10)
})

test('editedToSourceTime returns null when there are no keep clips', () => {
  assert.equal(editedToSourceTime(0, []), null)
})

test('sourceToEditedTime maps source instants onto the edited timeline and freezes across removed spans', () => {
  // source [0..2] kept as edited [0..2]; source [2..5] removed; source [5..10] kept as edited [2..7]
  const clips = [clip(0, 0, 2), clip(5, 2, 7)]
  assert.equal(sourceToEditedTime(1, clips), 1)
  // every instant inside the removed [2..5] collapses onto the seam at edited 2
  assert.equal(sourceToEditedTime(2.5, clips), 2)
  assert.equal(sourceToEditedTime(4.9, clips), 2)
  assert.equal(sourceToEditedTime(6, clips), 3)
  assert.equal(sourceToEditedTime(10, clips), 7)
})

test('sourceToEditedTime is identity with no clips', () => {
  assert.equal(sourceToEditedTime(3.3, []), 3.3)
})

test('editedToSourceTime and sourceToEditedTime round-trip on kept footage', () => {
  const clips = [clip(0, 0, 2), clip(5, 2, 7), clip(12, 7, 9)]
  for (const t of [0, 0.5, 2, 3, 6.5, 7, 8, 9]) {
    const src = editedToSourceTime(t, clips)
    assert.notEqual(src, null)
    assert.equal(sourceToEditedTime(src as number, clips), t)
  }
})

test('keepClipAtSource finds the containing clip and returns null inside removed spans', () => {
  const clips = [clip(0, 0, 2), clip(5, 2, 7)]
  assert.equal(keepClipAtSource(1, clips)?.sourceStart, 0)
  assert.equal(keepClipAtSource(2, clips)?.sourceStart, 0)
  assert.equal(keepClipAtSource(3, clips), null)
  assert.equal(keepClipAtSource(6, clips)?.sourceStart, 5)
  assert.equal(keepClipAtSource(99, clips), null)
})

test('nextKeepStartAfter jumps out of a removed span and returns null past the end', () => {
  const clips = [clip(0, 0, 2), clip(5, 2, 7)]
  assert.equal(nextKeepStartAfter(1, clips), 5)
  assert.equal(nextKeepStartAfter(3, clips), 5)
  assert.equal(nextKeepStartAfter(4.99, clips), 5)
  assert.equal(nextKeepStartAfter(6, clips), null)
  assert.equal(nextKeepStartAfter(99, clips), null)
})