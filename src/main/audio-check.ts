import { shell, systemPreferences } from 'electron'
import { spawn, spawnSync } from 'child_process'
import { resolveBrewPath } from '../shared/brew-path'
import { freeBytesOn } from './paths'
import type {
  AudioProbeResult,
  MediaPermission,
  ScreenPermission
} from '../shared/audio-check'

export type PermissionKind = 'microphone' | 'camera' | 'screen'

// Electron returns 'granted' | 'denied' | 'not-determined' | 'restricted' |
// 'unknown'. We fold 'restricted' (parental control / MDM, cannot be granted
// by the user) into 'denied' and everything unresolved into 'unknown' so the
// wizard can offer the right action per state.
function normalize(raw: string): MediaPermission {
  if (raw === 'granted') return 'granted'
  if (raw === 'denied' || raw === 'restricted') return 'denied'
  return 'unknown'
}

function mediaStatus(kind: PermissionKind): MediaPermission {
  try {
    return normalize(systemPreferences.getMediaAccessStatus(kind))
  } catch {
    return 'unknown'
  }
}

function blackholeInstalled(brew: string | null): boolean {
  if (!brew) return false
  try {
    return spawnSync(brew, ['list', 'blackhole-2ch'], { stdio: 'pipe' }).status === 0
  } catch {
    return false
  }
}

// Probe OS-level first-run facts the renderer cannot observe: TCC permission
// state for mic / camera / screen, BlackHole install state, and free disk on
// the recordings volume. Synchronous and cheap (brew calls are sub-100ms when
// brew is on PATH); safe to call on page load or a button press. All platform
// branching lives here so the renderer stays platform-agnostic.
export function checkAudioSetup(recordingsDir?: string): AudioProbeResult {
  const platform = process.platform
  const isMac = platform === 'darwin'
  const micPermission = mediaStatus('microphone')
  const cameraPermission = mediaStatus('camera')
  let screenPermission: ScreenPermission
  if (isMac) {
    screenPermission = mediaStatus('screen')
  } else {
    screenPermission = 'not-applicable'
  }
  const brew = isMac ? resolveBrewPath() : null
  const brewAvailable = brew !== null
  const blackholeInstalledFlag = isMac ? blackholeInstalled(brew) : false
  const diskFreeBytes = recordingsDir ? freeBytesOn(recordingsDir) : null
  return {
    platform,
    micPermission,
    cameraPermission,
    screenPermission,
    blackholeInstalled: blackholeInstalledFlag,
    brewAvailable,
    diskFreeBytes
  }
}

// Triggers the native permission prompt for mic / camera on macOS. Screen
// capture cannot be prompted programmatically (the first capture attempt does
// it), so for 'screen' this is a no-op returning false — openPrivacySettings is
// the fix path there. Non-macOS resolves false immediately (no TCC gating).
export function askMediaPermission(kind: PermissionKind): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(false)
  if (kind === 'screen') return Promise.resolve(false)
  try {
    return systemPreferences.askForMediaAccess(kind)
  } catch {
    return Promise.resolve(false)
  }
}

const PRIVACY_URLS: Record<PermissionKind, string> = {
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  camera: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
}

// Opens the relevant Privacy & Security pane in System Settings (macOS only).
// Screen-recording grants require the app to be restarted afterwards to take
// effect, so callers should surface that reminder to the user.
export function openPrivacySettings(kind: PermissionKind): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(false)
  return shell.openExternal(PRIVACY_URLS[kind]).then(() => true).catch(() => false)
}

// Kick off `brew install blackhole-2ch` in a Terminal window so the user can
// enter their sudo password (the BlackHole driver install needs it). Resolves
// once the osascript launch succeeds; the user finishes in Terminal and then
// re-runs the in-app check. Non-mac resolves false immediately. We deliberately
// do NOT run brew on the Electron main process — it can block for minutes and
// would freeze the whole app.
export function installBlackHole(): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(false)
  return new Promise((resolve) => {
    // Terminal 是登录 shell，通常能找到 brew；但仍用绝对路径最稳。
    const brew = resolveBrewPath() ?? 'brew'
    const script = `tell application "Terminal" to do script "${brew} install blackhole-2ch && echo ✅ BlackHole 安装完成，请回到 SantyStudio 点「重新检测」"`
    const child = spawn('osascript', ['-e', script], { stdio: 'ignore' })
    child.on('error', () => resolve(false))
    child.on('close', (code) => resolve(code === 0))
  })
}