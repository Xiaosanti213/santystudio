import { create } from 'zustand'
import type { AppSettings } from '../../../shared/types'
import { defaultSettings } from '../../../shared/settings'

interface WhisperStatus {
  bin: boolean
  model: boolean
  modelPath: string
  ready: boolean
}

interface LLMStatus {
  configured: boolean
  model: string
}

interface SettingsState {
  settings: AppSettings
  whisper: WhisperStatus | null
  llm: LLMStatus | null
  encryptionAvailable: boolean
  loaded: boolean
  load: () => Promise<void>
  refreshStatus: () => Promise<void>
  update: (patch: Partial<AppSettings>) => Promise<void>
}

export const useSettings = create<SettingsState>((set, get) => ({
  settings: defaultSettings(),
  whisper: null,
  llm: null,
  encryptionAvailable: true,
  loaded: false,
  load: async () => {
    try {
      const [s, enc] = await Promise.all([
        window.api.getSettings(),
        window.api.encryptionAvailable().catch(() => true)
      ])
      set({ settings: s, encryptionAvailable: enc, loaded: true })
    } catch {
      set({ loaded: true })
    }
    await get().refreshStatus()
  },
  refreshStatus: async () => {
    try {
      const [w, l] = await Promise.all([window.api.whisperStatus(), window.api.llmStatus()])
      set({ whisper: w, llm: l })
    } catch {
      /* ignore */
    }
  },
  update: async (patch) => {
    try {
      const next = await window.api.saveSettings(patch)
      set({ settings: next })
      await get().refreshStatus()
    } catch {
      /* ignore */
    }
  }
}))