import type { AppSettings } from './types'
import { DEFAULT_HOTKEYS, normalizeAccelerator } from './hotkeys'

export function defaultSettings(): AppSettings {
  return {
    whisperBin: '',
    whisperModel: 'base',
    llmApiKey: '',
    llmBaseUrl: 'https://api.openai.com/v1',
    llmModel: 'gpt-4o-mini',
    defaultExportWidth: 1920,
    defaultFps: 30,
    defaultHardwareEncode: true,
    defaultAutoZoom: true,
    defaultCursorEffects: true,
    hotkeyToggleRecord: DEFAULT_HOTKEYS['toggle-record'],
    hotkeyPauseRecord: DEFAULT_HOTKEYS['pause-record']
  }
}

export function normalizeSettings(raw: Partial<AppSettings> | null | undefined): AppSettings {
  const d = defaultSettings()
  if (!raw) return d
  return {
    whisperBin: raw.whisperBin ?? d.whisperBin,
    whisperModel: raw.whisperModel ?? d.whisperModel,
    llmApiKey: raw.llmApiKey ?? d.llmApiKey,
    llmBaseUrl: raw.llmBaseUrl ?? d.llmBaseUrl,
    llmModel: raw.llmModel ?? d.llmModel,
    defaultExportWidth: raw.defaultExportWidth ?? d.defaultExportWidth,
    defaultFps: raw.defaultFps ?? d.defaultFps,
    defaultHardwareEncode: raw.defaultHardwareEncode ?? d.defaultHardwareEncode,
    defaultAutoZoom: raw.defaultAutoZoom ?? d.defaultAutoZoom,
    defaultCursorEffects: raw.defaultCursorEffects ?? d.defaultCursorEffects,
    // Normalize so stored values are always registerable; an invalid custom
    // binding falls back to the default rather than registering a dead shortcut.
    hotkeyToggleRecord: normalizeAccelerator(raw.hotkeyToggleRecord ?? d.hotkeyToggleRecord) || d.hotkeyToggleRecord,
    hotkeyPauseRecord: normalizeAccelerator(raw.hotkeyPauseRecord ?? d.hotkeyPauseRecord) || d.hotkeyPauseRecord
  }
}