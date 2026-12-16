// Main-process bridge between the user's configured hotkeys (stored in
// settings) and Electron's `globalShortcut`. Registration logic is deliberately
// thin: all accelerator parsing/validation lives in shared/hotkeys.ts so it is
// unit-tested; here we only translate that into globalShortcut.register calls
// and report per-binding outcomes (e.g. "taken by another app") back to the UI.

import { globalShortcut } from 'electron'
import {
  hasHotkeyConflict,
  normalizeAccelerator,
  validateAccelerator,
  type HotkeyAction,
  type HotkeyConfig
} from '../shared/hotkeys'
import type { AppSettings } from '../shared/types'

export interface HotkeyRegistrationResult {
  action: HotkeyAction
  accel: string
  ok: boolean
  error?: string
}

// Accelerators currently registered, so we can unregister exactly them on
// refresh/quit without touching bindings owned by other parts of the app.
let registered: Array<{ action: HotkeyAction; accel: string }> = []

// Snapshot of the most recent registration outcome, exposed to the UI so the
// settings page can show "taken by another app / permission needed" without
// having to re-register (which would briefly unbind a live recording shortcut).
let lastResults: HotkeyRegistrationResult[] = []

export function configFromSettings(s: AppSettings): HotkeyConfig {
  return {
    'toggle-record': s.hotkeyToggleRecord,
    'pause-record': s.hotkeyPauseRecord
  }
}

export function registerRecordHotkeys(
  cfg: HotkeyConfig,
  onAction: (action: HotkeyAction) => void
): HotkeyRegistrationResult[] {
  unregisterRecordHotkeys()
  const results: HotkeyRegistrationResult[] = []
  const actions: HotkeyAction[] = ['toggle-record', 'pause-record']
  const taken = new Set<string>()

  // If the two bindings collide (e.g. user set both to Ctrl+Shift+R) register
  // only the first and surface a clear conflict error for the second instead of
  // a silent "register failed".
  const conflict = hasHotkeyConflict(cfg)

  for (const action of actions) {
    const accel = normalizeAccelerator(cfg[action])
    const validation = validateAccelerator(accel)
    if (!validation.ok) {
      results.push({ action, accel, ok: false, error: validation.reason })
      continue
    }
    if (taken.has(accel)) {
      results.push({ action, accel, ok: false, error: '与另一个录制快捷键冲突' })
      continue
    }
    if (conflict && taken.size > 0) {
      results.push({ action, accel, ok: false, error: '与开始/停止快捷键冲突' })
      continue
    }

    let ok = false
    try {
      ok = globalShortcut.register(accel, () => onAction(action))
    } catch {
      ok = false
    }
    if (ok) {
      registered.push({ action, accel })
      taken.add(accel)
      results.push({ action, accel, ok: true })
    } else {
      results.push({ action, accel, ok: false, error: '快捷键无效或被其他程序占用（macOS 需在「系统设置 → 隐私与安全性 → 输入监控」授权）' })
    }
  }
  lastResults = results
  return results
}

export function getHotkeyStatus(): HotkeyRegistrationResult[] {
  return lastResults.map((r) => ({ ...r }))
}

export function unregisterRecordHotkeys(): void {
  for (const { accel } of registered) {
    try {
      globalShortcut.unregister(accel)
    } catch {
      /* ignore */
    }
  }
  registered = []
}

// Re-read settings and re-register. Called after the user saves a new binding
// so it takes effect without restarting the app.
export function refreshRecordHotkeys(
  cfg: HotkeyConfig,
  onAction: (action: HotkeyAction) => void
): HotkeyRegistrationResult[] {
  return registerRecordHotkeys(cfg, onAction)
}