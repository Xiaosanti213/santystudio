import { app, BrowserWindow, shell, ipcMain } from 'electron'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { join } from 'path'
import { registerIpcHandlers } from './ipc'
import { ensureDataDirs } from './paths'
import { stopAllMouseTracking } from './mouse-tracker'
import { registerMediaScheme, setupMediaProtocol } from './protocol'
import { configFromSettings, registerRecordHotkeys, unregisterRecordHotkeys } from './hotkeys'
import { loadSettings } from './settings'
import { finalizeActiveSessionsForQuit, hasActiveSession, recoverOrphanedSessions } from './recorder'
import { recordAppLaunch } from './metrics'
import { initAutoUpdater } from './updater'
import type { HotkeyAction } from '../shared/hotkeys'

registerMediaScheme()

let mainWindow: BrowserWindow | null = null

// Forward a global-hotkey press to the renderer. The root hotkey listener is
// always mounted, so the action always has a receiver; the window only needs to
// come forward when starting a fresh recording (no active session), where the
// user must see the source picker. During an active recording the Recorder
// stays mounted in the background, so pause/stop hotkeys reach it without
// stealing focus from whatever the user is doing in another app.
export function sendHotkeyAction(action: HotkeyAction): void {
  if (!mainWindow) return
  if (!hasActiveSession()) {
    mainWindow.show()
    mainWindow.focus()
  }
  mainWindow.webContents.send('record:hotkey', action)
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    autoHideMenuBar: true,
    title: 'SantyStudio',
    backgroundColor: '#0b0d12',
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.santystudio.app')
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })
  ensureDataDirs()
  recordAppLaunch()
  setupMediaProtocol()
  registerIpcHandlers()
  createWindow()
  // Recover recordings interrupted by a previous crash/kill. Runs after the
  // window is created so a long transcode never blocks first paint; recovered
  // projects appear in the list once finalization completes.
  recoverOrphanedSessions().catch(() => {})
  // Register global recording hotkeys after the window exists so the dispatch
  // callback can reach the renderer. Failures (e.g. permission denied on macOS)
  // are surfaced to the user through settings:hotkeyStatus.
  registerRecordHotkeys(configFromSettings(loadSettings()), sendHotkeyAction)
  // Staggered internally; skips dev and unpackaged builds. A failed or
  // unavailable update check never disrupts launch or a recording session.
  initAutoUpdater()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  stopAllMouseTracking()
  if (process.platform !== 'darwin') app.quit()
})

let isQuitting = false
app.on('will-quit', (e) => {
  if (!isQuitting && hasActiveSession()) {
    // A recording is live: defer shutdown just long enough to flush and
    // finalize the file so it is not truncated. The wait is bounded so a stuck
    // transcode cannot hang the quit; anything not finalized here is recovered
    // on the next launch via the session.json marker.
    e.preventDefault()
    isQuitting = true
    const done = finalizeActiveSessionsForQuit()
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, 8000))
    Promise.race([done, timeout]).finally(() => {
      unregisterRecordHotkeys()
      stopAllMouseTracking()
      app.quit()
    })
    return
  }
  unregisterRecordHotkeys()
  stopAllMouseTracking()
})

ipcMain.on('app:quit', () => app.quit())

export { mainWindow }