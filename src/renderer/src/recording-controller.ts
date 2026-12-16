// Registry that lets the global hotkey listener (mounted once at the App root,
// so it survives page switches) reach the Recorder page's start/stop/
// pause/resume handlers. App.tsx conditionally mounts <Recorder/> only on the
// recorder view, so without this indirection a "start recording" hotkey press
// on Home/Editor would have no receiver and be silently dropped.
//
// The Recorder registers itself on mount and unregisters on unmount; dispatch
// reads the live controller so toggle/pause always act on the current state.
// No React/Electron imports here so the dispatch logic is unit-testable in Node.

import type { HotkeyAction } from '../../shared/hotkeys'

export interface RecordingController {
  start: () => void
  stop: () => void
  pause: () => void
  resume: () => void
  isRecording: () => boolean
  isPaused: () => boolean
}

let active: RecordingController | null = null

export function registerRecordingController(controller: RecordingController): () => void {
  active = controller
  return () => {
    if (active === controller) active = null
  }
}

// Returns true when a mounted Recorder consumed the action. A false result lets
// the caller (App) fall back to navigating to the recorder page for a "start"
// press that would otherwise have no receiver.
export function dispatchHotkeyAction(action: HotkeyAction): boolean {
  const c = active
  if (!c) return false
  if (action === 'toggle-record') {
    if (c.isRecording()) c.stop()
    else c.start()
  } else {
    if (!c.isRecording()) return false
    if (c.isPaused()) c.resume()
    else c.pause()
  }
  return true
}