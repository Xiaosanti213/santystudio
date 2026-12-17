import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseDraft, parseFillerJudgement } from '../src/main/llm.ts'
import type { SubtitleSegment } from '../src/shared/types.ts'

const subs: SubtitleSegment[] = [
  { id: 's1', start: 1, end: 2, text: 'first' },
  { id: 's2', start: 4, end: 5, text: 'second' }
]

test('parseDraft discards suggestions outside the project duration', () => {
  const parsed = parseDraft(
    JSON.stringify({
      summary: 'draft',
      deletions: [
        { start: 1, end: 2, reason: 'valid' },
        { start: -1, end: 1, reason: 'negative' },
        { start: 9, end: 11, reason: 'past end' }
      ],
      chapters: [
        { start: 0, title: 'Start' },
        { start: 11, title: 'Past end' }
      ],
      highlights: [
        { start: 4, end: 5, label: 'Valid' },
        { start: 4, end: 12, label: 'Past end' }
      ],
      zooms: [
        { t: 4, zoom: 1.2, reason: 'valid' },
        { t: -1, zoom: 1.3, reason: 'negative' }
      ]
    }),
    'tutorial',
    subs,
    10
  )

  assert.ok(parsed)
  assert.equal(parsed.source, 'llm')
  assert.deepEqual(parsed.deletions.map((d) => [d.start, d.end]), [[1, 2]])
  assert.deepEqual(parsed.chapters.map((c) => c.start), [0])
  assert.deepEqual(parsed.highlights.map((h) => [h.start, h.end]), [[4, 5]])
  assert.deepEqual(parsed.zooms.map((z) => z.t), [4])
})

test('parseFillerJudgement preserves global indices and distinguishes valid empty results', () => {
  assert.deepEqual(
    parseFillerJudgement('{"segments":[{"index":400,"fillers":["嗯"]}]}'),
    [{ index: 400, fillers: ['嗯'] }]
  )
  assert.deepEqual(parseFillerJudgement('{"segments":[]}'), [])
  assert.equal(parseFillerJudgement('not json'), null)
})
