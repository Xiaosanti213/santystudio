import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyTimelineOffset,
  computeStartupOffset,
  createPauseState,
  isPaused,
  pauseRecording,
  recordingElapsed,
  resumeRecording
} from '../src/shared/recording-time.ts'

test('recordingElapsed advances with wall time while recording', () => {
  const startedAt = 1000
  const st = createPauseState()
  assert.equal(recordingElapsed(startedAt, st, 1000), 0)
  assert.equal(recordingElapsed(startedAt, st, 1050), 50)
})

test('recordingElapsed freezes during a pause and resumes without counting the gap', () => {
  const startedAt = 1000
  const st = createPauseState()
  assert.equal(recordingElapsed(startedAt, st, 1050), 50)

  pauseRecording(st, 1050)
  assert.ok(isPaused(st))
  // Wall clock keeps advancing (1100), but the media timeline is frozen at the
  // pause instant — this is what keeps the cursor/clicks aligned with media.
  assert.equal(recordingElapsed(startedAt, st, 1100), 50)

  const added = resumeRecording(st, 1100)
  assert.equal(added, 50, 'the 50ms pause must be folded into the offset')
  assert.equal(isPaused(st), false)

  // 2ms after resume the elapsed only advanced by 2ms, NOT by 52ms — the
  // paused gap never enters the timeline.
  assert.equal(recordingElapsed(startedAt, st, 1102), 52)
})

test('multiple pause/resume intervals accumulate into the offset', () => {
  const startedAt = 0
  const st = createPauseState()
  // record 100ms
  assert.equal(recordingElapsed(startedAt, st, 100), 100)
  pauseRecording(st, 100)
  resumeRecording(st, 200) // +100 paused
  assert.equal(recordingElapsed(startedAt, st, 250), 150) // 250-0-100
  pauseRecording(st, 250)
  resumeRecording(st, 300) // +50 paused (total 150)
  assert.equal(recordingElapsed(startedAt, st, 400), 250) // 400-0-150
})

test('pause is idempotent and preserves the original pause start', () => {
  const startedAt = 0
  const st = createPauseState()
  pauseRecording(st, 100)
  pauseRecording(st, 500) // second pause is a no-op
  const added = resumeRecording(st, 200)
  assert.equal(added, 100, 'pause start must remain 100, not reset to 500')
  assert.equal(recordingElapsed(startedAt, st, 200), 100)
})

test('resume while not paused is a no-op returning 0', () => {
  const st = createPauseState()
  assert.equal(resumeRecording(st, 1000), 0)
  assert.equal(st.pausedOffset, 0)
  assert.equal(isPaused(st), false)
})

test('isPaused reflects pause/resume transitions', () => {
  const st = createPauseState()
  assert.equal(isPaused(st), false)
  pauseRecording(st, 10)
  assert.equal(isPaused(st), true)
  resumeRecording(st, 20)
  assert.equal(isPaused(st), false)
})

test('computeStartupOffset is videoStartTs minus the tracker anchor', () => {
  // Main-process tracker anchor set when startSession returns; renderer reports
  // its encoder origin (PTS=0) a few ms later. Both on the Unix-epoch clock.
  assert.equal(computeStartupOffset(1000, 1000), 0)
  assert.equal(computeStartupOffset(1000, 1120), 120)
  assert.equal(computeStartupOffset(1000, 980), -20)
})

test('applyTimelineOffset shifts every t back by the offset and clamps negatives to 0', () => {
  type Ev = { t: number; x: number; click?: string }
  const events: Ev[] = [
    { t: 0, x: 0.5 },            // initial anchor sample
    { t: 200, x: 0.6 },
    { t: 500, x: 0.7, click: 'left' }
  ]
  const out = applyTimelineOffset(events, 120)
  assert.deepEqual(out, [
    { t: 0, x: 0.5 },            // 0 - 120 clamps to 0
    { t: 80, x: 0.6 },           // 200 - 120
    { t: 380, x: 0.7, click: 'left' }
  ])
  // Untouched fields survive the shift verbatim.
  assert.equal(out[2].click, 'left')
})

test('applyTimelineOffset is a no-op (identity) when the offset is 0', () => {
  const events = [{ t: 100, x: 0.5 }]
  assert.equal(applyTimelineOffset(events, 0), events)
  assert.deepEqual(applyTimelineOffset(events, 0), events)
})

test('startup offset correction introduces zero drift across a pause/resume cycle', () => {
  // Simulate the real wiring: the tracker stamps each event with
  // recordingElapsed(startedAt, pauseState, wallNow); at finalize the whole
  // timeline is shifted back by the startup offset. Because the offset is a
  // constant and the pause offset was already folded into each t by
  // recordingElapsed, the gap between any two events is unchanged by the
  // correction — i.e. pausing never causes the cursor/clicks to slip relative
  // to the picture.
  const startedAt = 10000
  const videoStartTs = 10050
  const offset = computeStartupOffset(startedAt, videoStartTs)
  assert.equal(offset, 50)

  const st = createPauseState()
  type Ev = { t: number; wall: number }
  const stamp = (wall: number): Ev => ({ t: recordingElapsed(startedAt, st, wall), wall })

  const e1 = stamp(10200)               // t = 200, before the pause
  pauseRecording(st, 10300)
  resumeRecording(st, 10450)            // 150ms paused, folded into the offset
  const e2 = stamp(10600)               // t = 450 (600 - 150 paused)

  const raw: Ev[] = [e1, e2]
  const corrected = applyTimelineOffset(raw, offset)
  // Each event moved back by exactly the offset (the tracker anchor gap).
  assert.equal(corrected[0].t, e1.t - offset)
  assert.equal(corrected[1].t, e2.t - offset)
  // The inter-event gap is preserved exactly — wall delta minus paused time,
  // unchanged by the correction. This is the zero-drift guarantee.
  const wallDelta = e2.wall - e1.wall
  const paused = 150
  assert.equal(corrected[1].t - corrected[0].t, wallDelta - paused)
  assert.equal(raw[1].t - raw[0].t, wallDelta - paused)
})

test('multiple pause/resume cycles stay drift-free after offset correction', () => {
  const startedAt = 0
  const videoStartTs = 80
  const offset = computeStartupOffset(startedAt, videoStartTs)
  assert.equal(offset, 80)

  const st = createPauseState()
  const at = (wall: number): number => recordingElapsed(startedAt, st, wall)
  const e1 = at(100)                     // t = 100
  pauseRecording(st, 150); resumeRecording(st, 250)  // +100 paused
  const e2 = at(350)                     // t = 350 - 100 = 250
  pauseRecording(st, 400); resumeRecording(st, 430)  // +30 paused (total 130)
  const e3 = at(600)                     // t = 600 - 130 = 470

  const [c1, c2, c3] = applyTimelineOffset([
    { t: e1 }, { t: e2 }, { t: e3 }
  ], offset)
  // Uniform shift, no per-event drift.
  assert.equal(c1.t, e1 - offset)
  assert.equal(c2.t, e2 - offset)
  assert.equal(c3.t, e3 - offset)
  // Gaps are the wall deltas minus the paused intervals that fell in them,
  // identical before and after correction.
  assert.equal(c2.t - c1.t, (350 - 100) - 100)
  assert.equal(c3.t - c2.t, (600 - 350) - 30)
})