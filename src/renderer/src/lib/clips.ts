import type { Clip, ManualCut, SubtitleSegment } from '../../../shared/types'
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
  for (const c of manualCuts || []) {
    cuts.push([c.start, c.end])
  }
  cuts.sort((a, b) => a[0] - b[0])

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

// Inverse of the main-process remapTime: maps a position on the *edited*
// (post-cut) timeline back to the *source* timeline. The preview composites
// from the raw source video, so to be WYSIWYG with the export it must seek the
// raw video to the source instant that corresponds to the current edited playhead,
// skipping over any removed spans. Returns null when there are no keep clips at all.
export function editedToSourceTime(editedT: number, clips: Clip[]): number | null {
  if (clips.length === 0) return null
  if (editedT <= clips[0].start) return clips[0].sourceStart
  const last = clips[clips.length - 1]
  const lastSrcEnd = last.sourceStart + (last.end - last.start)
  if (editedT >= last.end) return lastSrcEnd
  for (const c of clips) {
    if (editedT >= c.start && editedT < c.end) {
      return c.sourceStart + (editedT - c.start)
    }
  }
  // editedT falls inside a removed gap between two keep clips: snap to the start
  // of the next keep clip so playback never shows removed footage.
  const next = clips.find((c) => c.start > editedT)
  return next ? next.sourceStart : lastSrcEnd
}

function clipSourceEnd(c: Clip): number {
  return c.sourceStart + (c.end - c.start)
}

export { clipSourceEnd }

// Inverse direction: maps a raw *source* instant onto the *edited* timeline.
// This is the renderer-side equivalent of the main-process remapTime. Source
// instants that fall inside a removed span are frozen onto the seam (the start
// of the following keep clip) so the edited playhead never reports time inside
// removed footage while the raw video scans across it.
export function sourceToEditedTime(sourceT: number, clips: Clip[]): number {
  if (clips.length === 0) return sourceT
  for (const c of clips) {
    if (sourceT < c.sourceStart) return c.start
    if (sourceT <= clipSourceEnd(c)) return c.start + (sourceT - c.sourceStart)
  }
  return clips[clips.length - 1].end
}

// Relative seek (arrow keys / ±5s buttons). Playback state is intentionally not
// touched by the caller. When the target lands in a removed span, seek backwards
// to the end of the previous kept span (for delta<0) or forwards to the start of
// the next kept span (for delta>0), so the playhead never jumps the wrong way.
export function relativeSeekSourceTime(
  t: number,
  delta: number,
  duration: number,
  clips: Clip[]
): number {
  const next = Math.max(0, Math.min(duration, t + delta))
  if (clips.length === 0 || keepClipAtSource(next, clips)) return next
  if (delta < 0) {
    const prev = [...clips].reverse().find((c) => c.sourceStart <= next - 1e-6)
    return prev ? Math.max(prev.sourceStart, clipSourceEnd(prev) - 0.001) : clips[0].sourceStart
  }
  const nxt = nextKeepStartAfter(next, clips)
  return nxt != null ? nxt : clipSourceEnd(clips[clips.length - 1])
}

// Returns the keep clip whose source span contains sourceT, or null when sourceT
// lands inside a removed region or past the end of the footage. The preview uses
// this to detect that the raw video is playing removed footage and seek it forward.
export function keepClipAtSource(sourceT: number, clips: Clip[]): Clip | null {
  for (const c of clips) {
    if (sourceT >= c.sourceStart && sourceT <= clipSourceEnd(c)) return c
  }
  return null
}

// Source instant of the first keep clip that begins strictly after sourceT, or
// null when sourceT is already at/past the last kept frame. Used to skip the raw
// video out of a removed span and to clamp scrubbing onto kept footage.
export function nextKeepStartAfter(sourceT: number, clips: Clip[]): number | null {
  const c = clips.find((c) => c.sourceStart > sourceT + 1e-6)
  return c ? c.sourceStart : null
}

export interface SilenceOptions {
  minGapSeconds?: number
  padding?: number
}

export function findSilentGaps(
  duration: number,
  subtitles: SubtitleSegment[],
  opts: SilenceOptions = {}
): ManualCut[] {
  const minGap = opts.minGapSeconds ?? 1.0
  const padding = opts.padding ?? 0.2

  const voiced: [number, number][] = []
  for (const s of subtitles) {
    if (s.words && s.words.length > 0) {
      for (const w of s.words) voiced.push([w.start, w.end])
    } else {
      voiced.push([s.start, s.end])
    }
  }
  voiced.sort((a, b) => a[0] - b[0])

  const merged: [number, number][] = []
  for (const v of voiced) {
    const last = merged[merged.length - 1]
    if (last && v[0] <= last[1]) last[1] = Math.max(last[1], v[1])
    else merged.push([v[0], v[1]])
  }

  const gaps: ManualCut[] = []
  const pushGap = (gapStart: number, gapEnd: number, idx: number): void => {
    const cutStart = Math.min(gapStart + padding, gapEnd)
    const cutEnd = Math.max(gapEnd - padding, cutStart)
    if (cutEnd - cutStart >= minGap) {
      gaps.push({ id: `silence-${idx}`, start: cutStart, end: cutEnd })
    }
  }

  let cursor = 0
  let idx = 0
  for (const [s, e] of merged) {
    pushGap(cursor, Math.min(s, duration), idx++)
    cursor = Math.max(cursor, e)
  }
  // trailing silence after the last voiced interval
  pushGap(cursor, duration, idx)
  return gaps
}

export function fmtTime(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  const ms = Math.floor((sec - Math.floor(sec)) * 10)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${ms}`
}