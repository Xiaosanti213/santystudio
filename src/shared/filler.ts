import type { SubtitleSegment, WordToken } from './types'

// Single-character / single-word fillers. These are almost always discourse
// markers rather than content words, so rule-based matching is safe even
// without semantic context.
export const FILLER_SINGLE: string[] = [
  '嗯', '啊', '呃', '哦', '额', '哎', '诶', '欸', '唉', '嘛', '呗', '哈', '呀', '哇', '啦', '喽', '哟', '喔', '噢', '呵', '嘿',
  'um', 'uh', 'er', 'ah', 'oh', 'hmm', 'mmm', 'yeah', 'yep', 'nope'
]

// Multi-word / multi-character fillers. These can also be real content words
// ("那个" = "that one"), so the LLM path is preferred; the rule path still
// matches them but the UI warns that accuracy is lower without an LLM.
export const FILLER_PHRASE: string[] = [
  '那个', '这个', '就是', '然后', '其实', '对吧', '你知道', '我觉得', '基本上', '反正', '总之', '就是说', '怎么说呢',
  '那么', '所以说', '也就是说', '然后呢', '因为所以', '你懂的', '我的意思是', '说白了', '换句话讲',
  'you know', 'i mean', 'basically', 'actually', 'kind of', 'sort of', 'a little bit', 'in my opinion',
  'to be honest', 'at the end of the day', 'you know what'
]

export const ALL_FILLER_TERMS: string[] = [...FILLER_SINGLE, ...FILLER_PHRASE]

export interface FillerItem {
  segmentId: string
  wordIds: string[]
  text: string
  start: number
  end: number
  reason: string
}

export interface FillerResult {
  items: FillerItem[]
  wordIds: string[]
  source: 'rule' | 'llm'
}

// Normalize a token for matching: lowercase, strip punctuation and whitespace,
// full-width -> half-width. " 嗯，" -> "嗯", "You know," -> "youknow".
export function normalizeToken(t: string): string {
  return (t || '')
    .toLowerCase()
    .replace(/[\s，。、！？；：,.!?;:~…""''\-—_()（）\x5B\x5D【】]/g, '')
    .trim()
}

function wordsOf(seg: SubtitleSegment): WordToken[] {
  if (seg.words && seg.words.length > 0) return seg.words
  return [{ id: seg.id, text: seg.text, start: seg.start, end: seg.end }]
}

/**
 * Slide a window over the segment's word tokens and match any of `phrases`.
 * Works whether words are real tokens or single CJK characters (evenSplit):
 * "那" + "个" concatenate to "那个" and match the phrase, marking both word
 * ids so the deletion is exact at the word level. A matched span is consumed
 * so it cannot re-match from the middle.
 */
export function matchFillersInSegment(seg: SubtitleSegment, phrases: string[]): FillerItem[] {
  const words = wordsOf(seg)
  const normWords = words.map((w) => ({ w, n: normalizeToken(w.text) }))
  const targets = phrases.map(normalizeToken).filter(Boolean)
  if (targets.length === 0) return []
  const maxLen = Math.max(...targets.map((p) => p.length))

  const items: FillerItem[] = []
  for (let i = 0; i < normWords.length; i++) {
    let acc = ''
    for (let j = i; j < normWords.length && acc.length <= maxLen; j++) {
      acc += normWords[j].n
      if (acc.length > maxLen) break
      if (targets.includes(acc)) {
        const span = words.slice(i, j + 1)
        items.push({
          segmentId: seg.id,
          wordIds: span.map((w) => w.id),
          text: span.map((w) => w.text).join(''),
          start: span[0].start,
          end: span[span.length - 1].end,
          reason: '语气词 / 口头禅'
        })
        i = j // consume the matched span; outer loop i++ moves past it
        break
      }
    }
  }
  return items
}

/** Rule-based detection using the built-in filler dictionary. */
export function ruleBasedFillerWords(subs: SubtitleSegment[]): FillerResult {
  const items: FillerItem[] = []
  const seen = new Set<string>()
  for (const seg of subs) {
    for (const it of matchFillersInSegment(seg, ALL_FILLER_TERMS)) {
      for (const id of it.wordIds) if (!seen.has(id)) seen.add(id)
      items.push(it)
    }
  }
  return { items, wordIds: Array.from(seen), source: 'rule' }
}

/**
 * Apply LLM-judged filler phrases (per-segment) to the transcript. The LLM
 * decides *which* phrases are fillers semantically; we map them back to exact
 * word ids via the same sliding matcher, guaranteeing valid ids regardless of
 * token granularity (single CJK char vs real word tokens).
 */
export function applyLlmFillers(
  subs: SubtitleSegment[],
  judged: Array<{ index: number; fillers: string[] }>
): FillerResult {
  const items: FillerItem[] = []
  const seen = new Set<string>()
  for (const { index, fillers } of judged) {
    const seg = subs[index]
    if (!seg || !fillers || fillers.length === 0) continue
    for (const it of matchFillersInSegment(seg, fillers)) {
      it.reason = 'AI 识别为语气词'
      for (const id of it.wordIds) if (!seen.has(id)) seen.add(id)
      items.push(it)
    }
  }
  return { items, wordIds: Array.from(seen), source: 'llm' }
}