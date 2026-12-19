import type { Clip, ManualCut, SubtitleSegment } from './types'

export function computeKeepClips(
  duration: number,
  subtitles: SubtitleSegment[],
  removedSubIds: string[],
  manualCuts?: ManualCut[]
): Clip[] {
  const removed = new Set(removedSubIds)
  const cuts: [number, number][] = []
  for (const s of subtitles) {
    if (removed.has(s.id)) {
      cuts.push([s.start, s.end])
      continue
    }
    if (s.words) {
      for (const w of s.words) {
        if (removed.has(w.id)) cuts.push([w.start, w.end])
      }
    }
  }
  for (const c of manualCuts || []) cuts.push([c.start, c.end])
  cuts.sort((a, b) => a[0] - b[0])

  const merged: [number, number][] = []
  for (const c of cuts) {
    const last = merged[merged.length - 1]
    if (last && c[0] <= last[1]) last[1] = Math.max(last[1], c[1])
    else merged.push([c[0], c[1]])
  }

  const keep: [number, number][] = []
  let cursor = 0
  for (const [s, e] of merged) {
    if (s > cursor) keep.push([cursor, s])
    cursor = Math.max(cursor, e)
  }
  if (cursor < duration) keep.push([cursor, duration])

  let outCursor = 0
  return keep
    .filter(([s, e]) => e - s > 0.05)
    .map(([s, e], i) => {
      const clip: Clip = {
        id: `clip-${i}`,
        sourceStart: s,
        start: outCursor,
        end: outCursor + (e - s)
      }
      outCursor += e - s
      return clip
    })
}
