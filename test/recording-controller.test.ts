import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  dispatchHotkeyAction,
  registerRecordingController,
  type RecordingController
} from '../src/renderer/src/recording-controller.ts'

const fakeController = (state: { recording: boolean; paused: boolean }): {
  c: RecordingController
  calls: Record<'start' | 'stop' | 'pause' | 'resume', number>
} => {
  const calls = { start: 0, stop: 0, pause: 0, resume: 0 }
  const c: RecordingController = {
    start: () => {
      calls.start++
    },
    stop: () => {
      calls.stop++
    },
    pause: () => {
      calls.pause++
    },
    resume: () => {
      calls.resume++
    },
    isRecording: () => state.recording,
    isPaused: () => state.paused
  }
  return { c, calls }
}

test('dispatchHotkeyAction returns false when no controller is registered', () => {
  // Ensure a clean slate: no controller should be registered in this isolate.
  assert.equal(dispatchHotkeyAction('toggle-record'), false)
  assert.equal(dispatchHotkeyAction('pause-record'), false)
})

test('toggle-record starts when idle and stops when recording', () => {
  const { c, calls } = fakeController({ recording: false, paused: false })
  const unregister = registerRecordingController(c)
  try {
    assert.equal(dispatchHotkeyAction('toggle-record'), true)
    assert.equal(calls.start, 1)
    assert.equal(calls.stop, 0)

    c.isRecording = () => true
    assert.equal(dispatchHotkeyAction('toggle-record'), true)
    assert.equal(calls.start, 1)
    assert.equal(calls.stop, 1)
  } finally {
    unregister()
  }
})

test('pause-record is ignored when not recording', () => {
  const { c, calls } = fakeController({ recording: false, paused: false })
  const unregister = registerRecordingController(c)
  try {
    assert.equal(dispatchHotkeyAction('pause-record'), false)
    assert.equal(calls.pause, 0)
    assert.equal(calls.resume, 0)
  } finally {
    unregister()
  }
})

test('pause-record pauses when active and resumes when paused', () => {
  const { c, calls } = fakeController({ recording: true, paused: false })
  const unregister = registerRecordingController(c)
  try {
    assert.equal(dispatchHotkeyAction('pause-record'), true)
    assert.equal(calls.pause, 1)
    assert.equal(calls.resume, 0)

    c.isPaused = () => true
    assert.equal(dispatchHotkeyAction('pause-record'), true)
    assert.equal(calls.pause, 1)
    assert.equal(calls.resume, 1)
  } finally {
    unregister()
  }
})

test('unregistering clears the controller so dispatch falls through', () => {
  const { c, calls } = fakeController({ recording: true, paused: false })
  const unregister = registerRecordingController(c)
  unregister()
  assert.equal(dispatchHotkeyAction('pause-record'), false)
  assert.equal(calls.pause, 0)
})

test('unregistering a stale controller does not clear the current one', () => {
  const first = fakeController({ recording: true, paused: false })
  const second = fakeController({ recording: true, paused: false })
  const unregisterFirst = registerRecordingController(first.c)
  registerRecordingController(second.c)
  // Unregistering the (already replaced) first controller must leave second active.
  unregisterFirst()
  assert.equal(dispatchHotkeyAction('pause-record'), true)
  assert.equal(first.calls.pause, 0)
  assert.equal(second.calls.pause, 1)
  // Clean up so the module-level singleton does not leak into other tests.
  registerRecordingController(second.c)()
})