import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { safeStorage } from 'electron'
import { userDataDir } from './paths'
import { normalizeSettings } from '../shared/settings'
import type { AppSettings } from '../shared/types'

function settingsFile(): string {
  return join(userDataDir(), 'settings.json')
}

// Keep the LLM API key out of settings.json in plaintext. Encrypted values are
// stored as "enc:<base64>"; anything without the prefix (e.g. legacy data, or
// when safeStorage is unavailable on a headless Linux box) is left as-is.
const ENC_PREFIX = 'enc:'

function canEncrypt(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

// Exposed to the renderer so the settings UI can warn when the API key will be
// stored in plaintext (e.g. headless Linux without a keyring).
export function isEncryptionAvailable(): boolean {
  return canEncrypt()
}

function toDisk(plain: string): string {
  if (!plain) return ''
  if (canEncrypt()) {
    try {
      return ENC_PREFIX + safeStorage.encryptString(plain).toString('base64')
    } catch {
      /* fall back to plaintext */
    }
  }
  return plain
}

function fromDisk(stored: string): string {
  if (!stored) return ''
  if (stored.startsWith(ENC_PREFIX) && canEncrypt()) {
    try {
      return safeStorage.decryptString(Buffer.from(stored.slice(ENC_PREFIX.length), 'base64'))
    } catch {
      /* fall back to returning the stored value */
    }
  }
  return stored
}

function setEnv(key: string, val: string | undefined): void {
  // An empty value must clear any previously-set env var, otherwise a cleared
  // API key keeps working for the rest of the process lifetime and the UI
  // state (showing "not configured") drifts from reality.
  if (val) process.env[key] = val
  else delete process.env[key]
}

function applyEnv(s: AppSettings): void {
  setEnv('SANTY_WHISPER_BIN', s.whisperBin)
  setEnv('SANTY_LLM_API_KEY', s.llmApiKey)
  setEnv('SANTY_LLM_BASE_URL', s.llmBaseUrl)
  setEnv('SANTY_LLM_MODEL', s.llmModel)
}

let cached: AppSettings | null = null

export function loadSettings(): AppSettings {
  if (cached) return cached
  const file = settingsFile()
  let raw: Partial<AppSettings> | null = null
  if (existsSync(file)) {
    try {
      raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<AppSettings>
      if (raw && typeof raw.llmApiKey === 'string') raw.llmApiKey = fromDisk(raw.llmApiKey)
    } catch {
      raw = null
    }
  }
  cached = normalizeSettings(raw)
  applyEnv(cached)
  return cached
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const next = normalizeSettings({ ...loadSettings(), ...patch })
  cached = next
  applyEnv(next)
  const dir = userDataDir()
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const onDisk = { ...next, llmApiKey: toDisk(next.llmApiKey) }
  writeFileSync(settingsFile(), JSON.stringify(onDisk, null, 2), 'utf8')
  return next
}