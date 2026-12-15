import { desktopCapturer, dialog, ipcMain } from 'electron'
import { randomUUID } from 'crypto'
import { basename, join } from 'path'
import { mainWindow } from './index'
import {
  appendChunk,
  cancelSession,
  startSession,
  stopSession
} from './recorder'
import { deleteProject, listProjects, loadProject, saveProject } from './store'
import { exportVideo, probe } from './ffmpeg'
import { transcribe, whisperStatus } from './whisper'
import { markClick } from './mouse-tracker'
import { projectPath } from './paths'
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import type { ExportOptions, ProjectMeta, RecordOptions } from '../shared/types'

export function registerIpcHandlers(): void {
  ipcMain.handle('sources:get', async () => {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 200 },
      fetchWindowIcons: true
    })
    return sources.map((s) => ({
      id: s.id,
      name: s.name,
      thumbnail: s.thumbnail.toDataURL()
    }))
  })

  ipcMain.handle('record:start', (_e, options: RecordOptions) => startSession(options))
  ipcMain.on('record:chunk', (_e, sessionId: string, chunk: ArrayBuffer) =>
    appendChunk(sessionId, chunk)
  )
  ipcMain.handle('record:stop', async (_e, sessionId: string) => stopSession(sessionId))
  ipcMain.on('record:cancel', (_e, sessionId: string) => cancelSession(sessionId))
  ipcMain.on('record:click', (_e, sessionId: string, button: 'left' | 'right' | 'double') =>
    markClick(sessionId, button)
  )

  ipcMain.handle('project:list', () => listProjects())
  ipcMain.handle('project:import', async (_e, videoPath: string) => {
    const info = await probe(videoPath)
    const id = randomUUID()
    const dir = projectPath(id)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const mousePath = join(dir, 'mouse.json')
    writeFileSync(mousePath, '[]', 'utf8')
    const meta: ProjectMeta = {
      id,
      name: basename(videoPath),
      createdAt: Date.now(),
      videoPath,
      duration: info.duration,
      width: info.width,
      height: info.height,
      fps: info.fps,
      mousePath,
      mouse: [],
      subtitles: [],
      clips: [],
      autoZoom: false,
      cursorEffects: false
    }
    saveProject(meta)
    return meta
  })
  ipcMain.handle('project:get', (_e, id: string) => loadProject(id))
  ipcMain.handle('project:save', (_e, meta: ProjectMeta) => {
    saveProject(meta)
    return true
  })
  ipcMain.handle('project:delete', (_e, id: string) => {
    deleteProject(id)
    return true
  })

  ipcMain.handle('project:transcribe', async (_e, id: string, language = 'zh') => {
    const meta = loadProject(id)
    if (!meta) throw new Error('项目不存在')
    const subs = await transcribe(meta.videoPath, meta.duration, { language })
    meta.subtitles = subs
    saveProject(meta)
    return subs
  })

  ipcMain.handle('project:export', async (_e, options: ExportOptions) => {
    const meta = loadProject(options.projectId)
    if (!meta) throw new Error('项目不存在')
    const clips = (meta.clips || []).length ? meta.clips : []
    await exportVideo(meta, options, clips, (p) => {
      mainWindow?.webContents.send('export:progress', p)
    })
    return true
  })

  ipcMain.handle('whisper:status', () => whisperStatus())

  ipcMain.handle('dialog:saveVideo', async () => {
    const res = await dialog.showSaveDialog({
      title: '导出视频',
      defaultPath: `santystudio-${Date.now()}.mp4`,
      filters: [{ name: 'MP4 视频', extensions: ['mp4'] }]
    })
    return res.canceled ? null : res.filePath
  })

  ipcMain.handle('dialog:openVideo', async () => {
    const res = await dialog.showOpenDialog({
      title: '导入视频',
      properties: ['openFile'],
      filters: [{ name: '视频', extensions: ['mp4', 'webm', 'mov', 'mkv'] }]
    })
    return res.canceled ? null : res.filePaths[0]
  })
}