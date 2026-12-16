import type { SubtitleSegment, WordToken } from './types'

// CJK ranges (CJK Unified Ideographs + CJK Symbols/Punctuation + Halfwidth and
// Fullwidth Forms). Mirrors the regex historically embedded in ffmpeg.ts so the
// preview and export make identical separator decisions.
const CJK_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/

export function hasCjkText(text: string): boolean {
  return CJK_RE.test(text)
}

// Joins kept word texts exactly as the export ASS builder does: no separator
// when any kept word contains CJK, a single space otherwise. Returns '' for an
// empty list, which callers treat as "render nothing" — the preview must never
// fall back to the raw segment text, or deleted words would reappear.
export function joinDisplayWords(texts: string[]): string {
  if (texts.length === 0) return ''
  const hasCjk = texts.some(hasCjkText)
  return texts.join(hasCjk ? '' : ' ')
}

// Resolves the text the preview should draw for a segment, mirroring the
// export's kept-token filter. Removed segment/word ids are dropped; when
// nothing remains the result is '' so the segment is hidden (matching the
// export's `kept.length === 0 → continue` path). Wordless segments are treated
// as a single token carrying the segment id/text, exactly like remapSubs.
export function visibleSubtitleText(seg: SubtitleSegment, removedIds: Set<string>): string {
  if (removedIds.has(seg.id)) return ''
  const tokens: WordToken[] =
    seg.words && seg.words.length > 0 ? seg.words : [{ id: seg.id, text: seg.text, start: seg.start, end: seg.end }]
  const kept = tokens.filter((w) => !removedIds.has(w.id))
  return joinDisplayWords(kept.map((w) => w.text))
}