import type { Clip, SubtitleSegment } from '../../../shared/types'

export function computeKeepClips(
  duration: number,
  subtitles: SubtitleSegment[],
  removedSubIds: string[]
): Clip[] {
  const removed = new Set(removedSubIds)
  const cuts: [number, number][] = subtitles
    .filter((s) => removed.has(s.id))
    .map((s) => [s.start, s.end] as [number, number])
    .sort((a, b) => a[0] - b[0])

  const merged: [number, number][] = []
  for (const c of cuts) {
    const last = merged[merged.length - 1]
    if (last && c[0] <= last[1]) {
      last[1] = Math.max(last[1], c[1])
    } else {
      merged.push([c[0], c[1]])
    }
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

export function fmtTime(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  const ms = Math.floor((sec - Math.floor(sec)) * 10)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${ms}`
}