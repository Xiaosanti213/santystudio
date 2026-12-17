import { app, dialog } from 'electron'
import electronUpdater from 'electron-updater'
import { is } from '@electron-toolkit/utils'

const { autoUpdater } = electronUpdater

let checking = false

export function initAutoUpdater(): void {
  if (is.dev || !app.isPackaged) return

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('error', () => {})

  autoUpdater.on('update-downloaded', () => {
    dialog
      .showMessageBox({
        type: 'info',
        buttons: ['现在重启', '稍后'],
        defaultId: 0,
        cancelId: 1,
        title: 'SantyStudio 已更新',
        message: '新版本已下载完成',
        detail: '重启应用以应用更新。'
      })
      .then(({ response }) => {
        if (response === 0) autoUpdater.quitAndInstall()
      })
      .catch(() => {})
  })

  setTimeout(check, 15000)
}

async function check(): Promise<void> {
  if (checking) return
  checking = true
  try {
    await autoUpdater.checkForUpdates()
  } catch {
  } finally {
    checking = false
  }
}