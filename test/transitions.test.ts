import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  clampTransitionDuration,
  transitionCount,
  baseEditedDuration,
  transitionedDuration,
  baseToTransitioned,
  transitionedToBase,
  hitTransition,
  mapTimes,
  dissolveOffsets,
  crossfadeWeights,
  DEFAULT_TRANSITION_DURATION
} from '../src/shared/transitions.ts'
import type { Clip } from '../src/shared/types.ts'
import { normalizeProject } from '../src/shared/defaults.ts'

// Three clips: [0,5] [5,8] [8,12]. With a 1s dissolve the transitioned axis
// is [0,4] pure c0 | [4,5] dissolve 0 | [5,6] pure c1 | [6,7] dissolve 1 |
// [7,10] pure c2 — total 10s, compressed from 12s by two 1s overlaps.
function clips3(): Clip[] {
  return [
    { id: 'c0', start: 0, end: 5, sourceStart: 0 },
    { id: 'c1', start: 5, end: 8, sourceStart: 5 },
    { id: 'c2', start: 8, end: 12, sourceStart: 8 }
  ]
}

const approx = (a: number, b: number, eps = 1e-9): boolean => Math.abs(a - b) < eps

test('clampTransitionDuration returns 0 for fewer than 2 clips', () => {
  assert.equal(clampTransitionDuration([], 1), 0)
  assert.equal(clampTransitionDuration([clips3()[0]], 1), 0)
})

test('clampTransitionDuration returns 0 for zero / negative / non-finite input', () => {
  assert.equal(clampTransitionDuration(clips3(), 0), 0)
  assert.equal(clampTransitionDuration(clips3(), -0.5), 0)
  assert.equal(clampTransitionDuration(clips3(), NaN), 0)
  assert.equal(clampTransitionDuration(clips3(), undefined), 0)
})

test('clampTransitionDuration caps at half the shortest clip so no clip vanishes', () => {
  const cs = [
    { id: 'a', start: 0, end: 1, sourceStart: 0 },
    { id: 'b', start: 1, end: 10, sourceStart: 1 }
  ]
  // shortest clip is 1s → max dissolve 0.5s
  assert.equal(clampTransitionDuration(cs, 5), 0.5)
  // a request under the cap passes through unchanged
  assert.equal(clampTransitionDuration(cs, 0.3), 0.3)
})

test('clampTransitionDuration does not exceed MAX_TRANSITION_DURATION', () => {
  const long = [
    { id: 'a', start: 0, end: 100, sourceStart: 0 },
    { id: 'b', start: 100, end: 200, sourceStart: 100 }
  ]
  assert.ok(clampTransitionDuration(long, 999) <= 2.0)
})

test('transitionCount is clips minus one', () => {
  assert.equal(transitionCount([]), 0)
  assert.equal(transitionCount(clips3()), 2)
})

test('baseEditedDuration sums clip lengths unaffected by transitions', () => {
  assert.equal(baseEditedDuration(clips3()), 12)
  assert.equal(baseEditedDuration([]), 0)
})

test('transitionedDuration shrinks by (n-1)*duration', () => {
  assert.equal(transitionedDuration(clips3(), 1), 10)
  assert.equal(transitionedDuration(clips3(), 0), 12)
  assert.equal(transitionedDuration(clips3(), 0.4), 12 - 2 * 0.4)
})

test('baseToTransitioned maps sample points onto the compressed axis', () => {
  const cs = clips3()
  // pure c0 region: no compression yet
  assert.ok(approx(baseToTransitioned(0, cs, 1), 0))
  assert.ok(approx(baseToTransitioned(4, cs, 1), 4))
  // dissolve 0 window on the base axis ends at the seam; the head of c1
  // [5,6] collapses onto the transitioned seam at 5
  assert.ok(approx(baseToTransitioned(5, cs, 1), 5))
  assert.ok(approx(baseToTransitioned(5.5, cs, 1), 5))
  assert.ok(approx(baseToTransitioned(6, cs, 1), 5))
  // pure c1: one prior dissolve has compressed 1s
  assert.ok(approx(baseToTransitioned(7, cs, 1), 6))
  // seam 1 / dissolve 1
  assert.ok(approx(baseToTransitioned(8, cs, 1), 7))
  assert.ok(approx(baseToTransitioned(9, cs, 1), 7))
  // pure c2: two prior dissolves
  assert.ok(approx(baseToTransitioned(10, cs, 1), 8))
  assert.ok(approx(baseToTransitioned(12, cs, 1), 10))
})

test('transitionedToBase is the inverse of baseToTransitioned on single-clip regions', () => {
  const cs = clips3()
  // round-trip a sweep of pure-region transitioned times
  for (const T of [0, 1, 2, 3, 3.9, 5.1, 6, 6.9, 8.1, 9, 10]) {
    const b = transitionedToBase(T, cs, 1)
    assert.ok(approx(baseToTransitioned(b, cs, 1), T), `T=${T} base=${b}`)
  }
})

test('hitTransition returns null outside dissolve windows', () => {
  const cs = clips3()
  // pure regions on the transitioned axis: [0,4) c0, [5,6) c1, [7,10] c2
  assert.equal(hitTransition(2, cs, 1), null)
  assert.equal(hitTransition(5.5, cs, 1), null)
  assert.equal(hitTransition(9, cs, 1), null)
})

test('hitTransition locates dissolve 0 with correct progress and frame samples', () => {
  const cs = clips3()
  const h = hitTransition(4.5, cs, 1)
  assert.ok(h)
  assert.equal(h!.fromIndex, 0)
  assert.equal(h!.toIndex, 1)
  assert.ok(approx(h!.progress, 0.5))
  // from-clip tail advances 0→1s across the window; to-clip head does too
  assert.ok(approx(h!.fromBaseT, 4.5))
  assert.ok(approx(h!.toBaseT, 5.5))
  assert.ok(approx(h!.windowStart, 4))
  assert.ok(approx(h!.windowEnd, 5))
})

test('hitTransition locates dissolve 1 (the second seam)', () => {
  const cs = clips3()
  const h = hitTransition(6.5, cs, 1)
  assert.ok(h)
  assert.equal(h!.fromIndex, 1)
  assert.equal(h!.toIndex, 2)
  assert.ok(approx(h!.progress, 0.5))
  assert.ok(approx(h!.fromBaseT, 7.5))
  assert.ok(approx(h!.toBaseT, 8.5))
  assert.ok(approx(h!.windowStart, 6))
  assert.ok(approx(h!.windowEnd, 7))
})

test('hitTransition progress is 0 at window start and 1 at window end', () => {
  const cs = clips3()
  assert.ok(approx(hitTransition(4, cs, 1)!.progress, 0))
  assert.ok(approx(hitTransition(5, cs, 1)!.progress, 1))
})

test('all functions are identity when duration is 0 (backward compatible)', () => {
  const cs = clips3()
  for (const t of [0, 1.5, 5, 8.7, 12]) {
    assert.equal(baseToTransitioned(t, cs, 0), t)
    assert.equal(transitionedToBase(t, cs, 0), t)
  }
  assert.equal(hitTransition(5, cs, 0), null)
  assert.equal(transitionedDuration(cs, 0), 12)
})

test('mapTimes remaps the named numeric fields and leaves the rest untouched', () => {
  const cs = clips3()
  const items = [
    { id: 'a', start: 6, end: 7, label: 'keep' },
    { id: 'b', start: 10, end: 11, label: 'keep' }
  ]
  const out = mapTimes(items, ['start', 'end'], cs, 1)
  assert.ok(approx(out[0].start, 5))  // base 6 → transitioned 5
  assert.ok(approx(out[0].end, 6))    // base 7 → transitioned 6
  assert.ok(approx(out[1].start, 8))  // base 10 → transitioned 8
  assert.equal(out[0].label, 'keep')
  assert.equal(out[1].label, 'keep')
})

test('mapTimes is identity when duration is 0', () => {
  const cs = clips3()
  const items = [{ id: 'a', start: 6, end: 7 }]
  const out = mapTimes(items, ['start', 'end'], cs, 0)
  assert.equal(out[0].start, 6)
  assert.equal(out[0].end, 7)
})

test('DEFAULT_TRANSITION_DURATION is a sane default dissolve length', () => {
  assert.ok(DEFAULT_TRANSITION_DURATION > 0 && DEFAULT_TRANSITION_DURATION <= 1)
})

test('dissolveOffsets returns the xfade offset for each seam on the transitioned axis', () => {
  const cs = clips3()
  // seam 0 window starts at transitioned 4, seam 1 at transitioned 6
  assert.deepEqual(dissolveOffsets(cs, 1).map(v => Math.round(v * 1e9) / 1e9), [4, 6])
})

test('dissolveOffsets is empty when duration is 0 or fewer than 2 clips', () => {
  const cs = clips3()
  assert.deepEqual(dissolveOffsets(cs, 0), [])
  assert.deepEqual(dissolveOffsets([cs[0]], 1), [])
})

test('dissolveOffsets length equals transitionCount', () => {
  const cs = clips3()
  assert.equal(dissolveOffsets(cs, 0.4).length, transitionCount(cs))
})

test('dissolveOffsets matches hitTransition windowStart for every seam', () => {
  const cs = clips3()
  const D = 0.4
  const offsets = dissolveOffsets(cs, D)
  offsets.forEach((off, i) => {
    const h = hitTransition(off + D / 2, cs, D)
    assert.ok(h, `seam ${i} should hit inside its window`)
    assert.ok(Math.abs(h!.windowStart - off) < 1e-9, `seam ${i} windowStart mismatch`)
  })
})

test('normalizeProject preserves a stored transitionDuration on reload', () => {
  const n = normalizeProject({ transitionDuration: 0.7 } as never)
  assert.equal(n.transitionDuration, 0.7)
})

test('normalizeProject defaults transitionDuration to 0 (hard-cut, backward compatible)', () => {
  assert.equal(normalizeProject({} as never).transitionDuration, 0)
  assert.equal(normalizeProject({ transitionDuration: undefined } as never).transitionDuration, 0)
})

test('normalizeProject default matches transitionedDuration identity for an unedited project', () => {
  // A project with no clips and the default 0 transition must keep its full
  // duration as the output length — this is the contract the editor relies on
  // for its editedDuration fallback when nothing has been cut.
  const n = normalizeProject({ duration: 12 } as never)
  assert.equal(n.transitionDuration, 0)
  assert.equal(transitionedDuration([], 0), 0)
})

// crossfadeWeights is the single source of truth for the dissolve mix in BOTH
// pipelines: the export's xfade=transition=fade (video) and acrossfade=c1=tri:
// c2=tri (audio), and the preview's buffer blend + voice gains. Locking it here
// guards the WYSIWYG contract — a future change that compounds two alpha layers
// or ducks the outgoing to silence (out+inc < 1 at mid-dissolve) would fail.

test('crossfadeWeights is constant-power: out + inc always equals 1', () => {
  for (const p of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
    const w = crossfadeWeights(p)
    assert.ok(approx(w.out + w.inc, 1), `progress ${p}: out+inc = ${w.out + w.inc}`)
  }
})

test('crossfadeWeights endpoints and midpoint match a linear (tri) fade', () => {
  assert.deepEqual(crossfadeWeights(0), { out: 1, inc: 0 })
  assert.deepEqual(crossfadeWeights(1), { out: 0, inc: 1 })
  assert.deepEqual(crossfadeWeights(0.5), { out: 0.5, inc: 0.5 })
})

test('crossfadeWeights clamps out-of-range and non-finite progress to [0,1]', () => {
  assert.deepEqual(crossfadeWeights(-0.5), { out: 1, inc: 0 })
  assert.deepEqual(crossfadeWeights(1.5), { out: 0, inc: 1 })
  assert.deepEqual(crossfadeWeights(NaN), { out: 1, inc: 0 })
  assert.deepEqual(crossfadeWeights(Infinity), { out: 0, inc: 1 })
})

test('crossfadeWeights stays constant-power across a real dissolve window', () => {
  // Sample the actual transitioned-axis hit and feed its progress through the
  // shared weights — this is exactly what the preview does (Preview.tsx) and
  // mirrors the implicit linear mix of ffmpeg xfade/acrossfade. The sum must
  // never dip below 1, otherwise the mid-dissolve frame would be darker / quieter
  // than either source (the classic "preview looked fine, export dipped" bug).
  const cs = clips3()
  const D = 1
  const seam0Start = 4
  for (let i = 0; i <= 10; i++) {
    const T = seam0Start + (D * i) / 10
    const h = hitTransition(T, cs, D)
    assert.ok(h, `expected a hit at T=${T}`)
    const w = crossfadeWeights(h!.progress)
    assert.ok(approx(w.out + w.inc, 1), `T=${T} progress=${h!.progress} sum=${w.out + w.inc}`)
  }
})