import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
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