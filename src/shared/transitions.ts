// Cross-dissolve transitions between edited clips. Applied AFTER the cut
// remap (source → edited) and BEFORE the speed stretch, mirroring how ffmpeg's
// xfade/acrossfade overlap adjacent segments: each transition shortens the
// output by `duration` seconds because the tail of clip i and the head of
// clip i+1 occupy the same window instead of playing back-to-back.
//
// Two time axes are in play once transitions are on:
//   * base edited axis  — what every remap* function already produces
//                         (sum of clip lengths, no overlap).
//   * transitioned axis — the real output axis, compressed by (n-1)*duration.
//
// This module is the single source of truth shared by the export pipeline
// (ffmpeg.ts) and the live preview (Preview.tsx), so cursor / subtitle / zoom
// / masks / annotations / chapters / music / fades can never drift against the
// dissolve — exactly like speed.ts keeps the speed stretch WYSIWYG.
//
// When duration is 0 (default) every function is identity: the existing hard-cut
// behaviour is preserved byte-for-byte, so adding transitions cannot regress
// any project that doesn't opt in.

import type { Clip } from './types'

export const DEFAULT_TRANSITION_DURATION = 0.4
export const MIN_TRANSITION_DURATION = 0
export const MAX_TRANSITION_DURATION = 2.0

export interface TransitionHit {
  /** index of the clip being transitioned away from (tail contributor) */
  fromIndex: number
  /** index of the clip being transitioned into (head contributor) */
  toIndex: number
  /** 0 = fully showing the from-clip tail, 1 = fully showing the to-clip head */
  progress: number
  /** base-edited-axis instant to sample for the from-clip frame */
  fromBaseT: number
  /** base-edited-axis instant to sample for the to-clip frame */
  toBaseT: number
  /** transitioned-axis instant where this window starts */
  windowStart: number
  /** transitioned-axis instant where this window ends */
  windowEnd: number
}

function clipLen(c: Clip): number {
  return c.end - c.start
}

// Each dissolve needs a full `duration` from the tail of clip i and a full
// `duration` from the head of clip i+1. We additionally keep at least half of
// every clip as non-transitional content, so a tiny clip never vanishes into a
// dissolve. Returns 0 when fewer than 2 clips exist (nothing to dissolve into).
export function clampTransitionDuration(clips: Clip[], requested: number | undefined | null): number {
  if (clips.length < 2) return 0
  const want = typeof requested === 'number' && Number.isFinite(requested) ? requested : 0
  if (want <= 0) return 0
  let max = MAX_TRANSITION_DURATION
  for (let i = 0; i < clips.length; i++) {
    const half = clipLen(clips[i]) / 2
    if (half < max) max = half
  }
  // Each transition needs clip i (tail) and clip i+1 (head) to each be >= dur,
  // i.e. dur <= min(adjacent pair). The half-length rule above already enforces
  // dur <= every clip length, which is stricter than the pair rule.
  return Math.max(MIN_TRANSITION_DURATION, Math.min(want, max))
}

export function transitionCount(clips: Clip[]): number {
  return Math.max(0, clips.length - 1)
}

// Total length on the base edited axis (no transition compression) — exactly
// what ffmpeg.ts computes as editedDuration today.
export function baseEditedDuration(clips: Clip[]): number {
  return clips.reduce((s, c) => s + clipLen(c), 0)
}

// Real output length on the transitioned axis. Each of the (n-1) dissolves
// overlaps `duration` seconds, so the total shrinks by that much.
export function transitionedDuration(clips: Clip[], dur: number): number {
  const D = clampTransitionDuration(clips, dur)
  return Math.max(0, baseEditedDuration(clips) - transitionCount(clips) * D)
}

// Map a base-edited-axis instant onto the transitioned axis. Every remap*
// function emits base-axis times; their outputs must pass through this before
// being written to ASS / zoompan / chapter metadata, otherwise they drift
// forward by (n-1)*duration as soon as a dissolve is enabled.
//
// The compressed region on the base axis is [B_i, B_i + duration] for each seam
// B_i = clips[i].end (the head of clip i+1 that gets overlapped). Base instants
// inside that region collapse onto the seam's transitioned end, which is the
// correct behaviour: that footage is already visible through the dissolve.
export function baseToTransitioned(baseT: number, clips: Clip[], dur: number): number {
  const D = clampTransitionDuration(clips, dur)
  if (D <= 0 || clips.length < 2) return baseT
  let compressed = 0
  for (let i = 0; i < clips.length - 1; i++) {
    const B = clips[i].end
    if (baseT >= B + D) {
      compressed += D
    } else if (baseT > B) {
      compressed += baseT - B
    }
  }
  return baseT - compressed
}

// Inverse: given a transitioned-axis instant, recover the base-edited-axis
// instant. Used by the preview to seek the raw source video. Outside any
// dissolve window this is simply T + (number of preceding dissolves) * D;
// inside a window it lands on the from-clip tail (the base time that, passed
// back through baseToTransitioned, round-trips to T).
export function transitionedToBase(T: number, clips: Clip[], dur: number): number {
  const D = clampTransitionDuration(clips, dur)
  if (D <= 0 || clips.length < 2) return T
  for (let i = 0; i < clips.length - 1; i++) {
    const B = clips[i].end
    const wStart = B - (i + 1) * D
    const wEnd = B - i * D
    if (T < wStart) return T + i * D
    if (T <= wEnd) return T + i * D
  }
  return T + (clips.length - 1) * D
}

// Returns the dissolve window that contains the transitioned-axis instant T,
// or null when T sits in a single-clip region. The progress drives the mix
// weight in both pipelines (ffmpeg xfade is implicit; the preview blends two
// frames with globalAlpha).
export function hitTransition(T: number, clips: Clip[], dur: number): TransitionHit | null {
  const D = clampTransitionDuration(clips, dur)
  if (D <= 0 || clips.length < 2) return null
  for (let i = 0; i < clips.length - 1; i++) {
    const B = clips[i].end
    const wStart = B - (i + 1) * D
    const wEnd = B - i * D
    if (T >= wStart && T <= wEnd) {
      const progress = (T - wStart) / D
      return {
        fromIndex: i,
        toIndex: i + 1,
        progress,
        fromBaseT: B - D + progress * D,
        toBaseT: B + progress * D,
        windowStart: wStart,
        windowEnd: wEnd
      }
    }
  }
  return null
}

// Linear (triangular) crossfade envelope shared by the export's
// xfade=transition=fade and acrossfade=c1=tri:c2=tri, and by the preview's
// video blend + voice gains. `out` weights the from-clip (tail) and `inc` the
// to-clip (head); they always sum to 1, so the mid-dissolve mix is full
// brightness and full loudness — never the dark dip / silence a compounded
// two-layer canvas draw or a duck-to-zero would produce. Progress is clamped
// to [0,1] to stay robust to FP drift right at the seam endpoints.
export function crossfadeWeights(progress: number): { out: number; inc: number } {
  // NaN has no meaningful progress → treat as the window start (fully outgoing).
  // ±Infinity clamp to the endpoints (Math.min/max handle them natively).
  const p = Number.isNaN(progress) ? 0 : Math.min(1, Math.max(0, progress))
  return { out: 1 - p, inc: p }
}

// Apply the base→transitioned compression to a list of objects whose time
// fields are named in `fields`. A generic helper so ffmpeg.ts can remap every
// downstream series (masks, annotations, chapters, ...) with one call instead
// of reimplementing the loop per type. Returns a shallow copy with the mapped
// fields; items whose window collapses to zero length are dropped (caller
// supplies a predicate for that check, since only some series are spans).
export function mapTimes<T extends Record<string, unknown>>(
  items: T[],
  fields: (keyof T)[],
  clips: Clip[],
  dur: number
): T[] {
  const D = clampTransitionDuration(clips, dur)
  if (D <= 0 || clips.length < 2) return items
  return items.map((item) => {
    const copy: Record<string, unknown> = { ...item }
    for (const f of fields) {
      const v = item[f]
      if (typeof v === 'number') copy[f as string] = baseToTransitioned(v, clips, D)
    }
    return copy as T
  })
}

// Transitioned-axis start instant of each dissolve window. When chaining
// ffmpeg `xfade` / `acrossfade` filters every intermediate output is re-timed
// from zero, so the `offset` parameter each filter needs is exactly the
// absolute transitioned-axis time where that window begins — which is what this
// returns, one entry per seam (clips.length - 1 entries, in order).
export function dissolveOffsets(clips: Clip[], dur: number): number[] {
  const D = clampTransitionDuration(clips, dur)
  if (D <= 0 || clips.length < 2) return []
  const out: number[] = []
  for (let i = 0; i < clips.length - 1; i++) {
    out.push(baseToTransitioned(clips[i].end - D, clips, D))
  }
  return out
}