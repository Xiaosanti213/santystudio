import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SubtitleSegment } from '../src/shared/types.ts'
import { hasCjkText, joinDisplayWords, visibleSubtitleText } from '../src/shared/subtitle-text.ts'

function seg(words: { id: string; text: string }[]): SubtitleSegment {
  return {
    id: 'seg1',
    start: 0,
    end: 1,
    text: 'RAW FULL TEXT',
    words: words.map((w, i) => ({ id: w.id, text: w.text, start: i * 0.3, end: i * 0.3 + 0.25 }))
  }
}

test('joinDisplayWords joins CJK words with no separator', () => {
  assert.equal(joinDisplayWords(['你', '好', '吗']), '你好吗')
})

test('joinDisplayWords joins non-CJK words with a single space', () => {
  assert.equal(joinDisplayWords(['hello', 'world']), 'hello world')
})

test('joinDisplayWords uses no separator when any kept word contains CJK', () => {
  assert.equal(joinDisplayWords(['你', 'ok']), '你ok')
})

test('joinDisplayWords returns empty string for an empty list (no fallback)', () => {
  assert.equal(joinDisplayWords([]), '')
})

test('hasCjkText detects ideographs and fullwidth forms', () => {
  assert.ok(hasCjkText('你好'))
  assert.ok(hasCjkText('。'))
  assert.ok(!hasCjkText('hello'))
})

test('visibleSubtitleText drops a single removed word and keeps the rest', () => {
  const s = seg([
    { id: 'w1', text: 'hello' },
    { id: 'w2', text: 'world' }
  ])
  assert.equal(visibleSubtitleText(s, new Set(['w2'])), 'hello')
})

test('visibleSubtitleText joins kept CJK words without spaces (matches export)', () => {
  const s = seg([
    { id: 'w1', text: '你' },
    { id: 'w2', text: '好' },
    { id: 'w3', text: '吗' }
  ])
  assert.equal(visibleSubtitleText(s, new Set(['w2'])), '你吗')
})

test('visibleSubtitleText returns empty when every word is removed — must NOT fall back to seg.text', () => {
  const s = seg([
    { id: 'w1', text: '你' },
    { id: 'w2', text: '好' }
  ])
  assert.equal(visibleSubtitleText(s, new Set(['w1', 'w2'])), '')
})

test('visibleSubtitleText hides the whole segment when its id is removed', () => {
  const s = seg([
    { id: 'w1', text: 'hello' },
    { id: 'w2', text: 'world' }
  ])
  assert.equal(visibleSubtitleText(s, new Set(['seg1'])), '')
})

test('visibleSubtitleText treats a wordless segment as a single token carrying the segment id', () => {
  const wordless: SubtitleSegment = { id: 'seg1', start: 0, end: 1, text: 'plain caption' }
  assert.equal(visibleSubtitleText(wordless, new Set()), 'plain caption')
  assert.equal(visibleSubtitleText(wordless, new Set(['seg1'])), '')
})