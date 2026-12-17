import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ALL_FILLER_TERMS,
  applyLlmFillers,
  matchFillersInSegment,
  normalizeToken,
  ruleBasedFillerWords
} from '../src/shared/filler.ts'
import type { SubtitleSegment } from '../src/shared/types.ts'

// Build a segment whose words are single CJK characters — exactly what
// evenSplitWords produces when whisper.cpp yields no token timestamps.
function cjkSeg(id: string, start: number, end: number, text: string): SubtitleSegment {
  const chars = Array.from(text).filter((c) => /\S/.test(c))
  const per = (end - start) / chars.length
  return {
    id,
    text,
    start,
    end,
    words: chars.map((c, i) => ({
      id: `${id}-w${i}`,
      text: c,
      start: +(start + i * per).toFixed(3),
      end: +(start + (i + 1) * per).toFixed(3)
    }))
  }
}

function wordSeg(id: string, start: number, end: number, words: string[]): SubtitleSegment {
  const per = (end - start) / words.length
  return {
    id,
    text: words.join(' '),
    start,
    end,
    words: words.map((w, i) => ({
      id: `${id}-w${i}`,
      text: w,
      start: +(start + i * per).toFixed(3),
      end: +(start + (i + 1) * per).toFixed(3)
    }))
  }
}

test('normalizeToken strips punctuation, case and whitespace', () => {
  assert.equal(normalizeToken(' 嗯，'), '嗯')
  assert.equal(normalizeToken('You know,'), 'youknow')
  assert.equal(normalizeToken('um.'), 'um')
  assert.equal(normalizeToken(''), '')
})

test('matchFillersInSegment marks each CJK char word id for a multi-char phrase', () => {
  const seg = cjkSeg('s0', 0, 6, '嗯我觉得那个功能好用')
  const items = matchFillersInSegment(seg, ALL_FILLER_TERMS)
  const ids = items.flatMap((i) => i.wordIds)
  // "嗯" -> w0 ; "我觉得" -> w1,w2,w3 ; "那个" -> w4,w5
  assert.deepEqual(ids, ['s0-w0', 's0-w1', 's0-w2', 's0-w3', 's0-w4', 's0-w5'])
  // content words "功能好用" (w6..w9) must survive
  for (const k of ['s0-w6', 's0-w7', 's0-w8', 's0-w9']) assert.ok(!ids.includes(k))
  // matched text should reconstruct the phrase
  assert.ok(items.some((i) => i.text === '我觉得'))
  assert.ok(items.some((i) => i.text === '那个'))
})

test('matchFillersInSegment does not double-count overlapping spans', () => {
  const seg = cjkSeg('s1', 0, 2, '嗯嗯嗯')
  const items = matchFillersInSegment(seg, ALL_FILLER_TERMS)
  const ids = items.flatMap((i) => i.wordIds)
  assert.deepEqual(ids, ['s1-w0', 's1-w1', 's1-w2'])
})

test('matchFillersInSegment matches english word tokens including two-word phrases', () => {
  const seg = wordSeg('s2', 0, 4, ['um', 'i', 'think', 'this', 'is', 'great', 'you', 'know'])
  const items = matchFillersInSegment(seg, ALL_FILLER_TERMS)
  const ids = items.flatMap((i) => i.wordIds)
  assert.ok(ids.includes('s2-w0')) // um
  assert.ok(ids.includes('s2-w6')) // you
  assert.ok(ids.includes('s2-w7')) // know
  // content words survive
  for (const k of ['s2-w1', 's2-w2', 's2-w3', 's2-w4', 's2-w5']) assert.ok(!ids.includes(k))
})

test('ruleBasedFillerWords aggregates across segments and dedupes word ids', () => {
  const subs = [cjkSeg('a', 0, 2, '嗯好'), cjkSeg('b', 3, 5, '那个')]
  const res = ruleBasedFillerWords(subs)
  assert.equal(res.source, 'rule')
  assert.deepEqual(res.wordIds, ['a-w0', 'b-w0', 'b-w1'])
  assert.equal(res.items.length, 2)
})

test('applyLlmFillers only removes phrases the LLM judged, by segment index', () => {
  const subs = [cjkSeg('a', 0, 3, '那个东西很好'), cjkSeg('b', 4, 7, '嗯我觉得行')]
  // LLM says segment 0 has NO filler ("那个" is a real word here), segment 1 has 嗯 + 我觉得
  const res = applyLlmFillers(subs, [
    { index: 0, fillers: [] },
    { index: 1, fillers: ['嗯', '我觉得'] }
  ])
  assert.equal(res.source, 'llm')
  // nothing from segment a
  assert.ok(!res.wordIds.some((id) => id.startsWith('a-')))
  // segment b: 嗯(w0) + 我觉得(w1,w2,w3)
  assert.deepEqual(res.wordIds, ['b-w0', 'b-w1', 'b-w2', 'b-w3'])
})

test('applyLlmFillers ignores out-of-range or empty judgements', () => {
  const subs = [cjkSeg('a', 0, 2, '嗯')]
  const res = applyLlmFillers(subs, [{ index: 5, fillers: ['嗯'] }, { index: 0, fillers: [] }])
  assert.equal(res.wordIds.length, 0)
})

test('matchFillersInSegment handles a segment with no words (falls back to whole segment)', () => {
  const seg: SubtitleSegment = { id: 's', text: 'um', start: 0, end: 1 }
  const items = matchFillersInSegment(seg, ALL_FILLER_TERMS)
  assert.equal(items.length, 1)
  assert.equal(items[0].wordIds[0], 's')
})