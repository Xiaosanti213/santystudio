import { desktopCapturer, dialog, ipcMain, screen } from 'electron'
import { randomUUID } from 'crypto'
import { basename, extname, join } from 'path'
import { mainWindow } from './index'
import {
  appendCameraChunk,
  appendChunk,
  appendMicChunk,
  appendSystemChunk,
  cancelSession,
  pauseSession,
  reportEncoderStart,
  resumeSession,
  startSession,
  stopSession
} from './recorder'
import {
  consolidateProject,
  deleteProject,
  importProjectPackage,
  isProjectSelfContained,
  listProjects,
  loadProject,
  mediaStatus,
  packageProject,
  relocateMedia,
  renameProject,
  saveProject
} from './store'
import { sanitizeFileName } from '../shared/project-name'
import { exportVideo, exportGif, probe, isExportAborted } from './ffmpeg'
import { transcribe, whisperStatus } from './whisper'
import type { TranscribeOptions } from './whisper'
import { checkWhisperSetup, downloadModel, installWhisperBin } from './whisper-setup'
import { isValidWhisperModel } from '../shared/whisper-setup'
import { detectFillerWords, generateChapters, generateEditDraft, llmStatus } from './llm'
import type { AutoEditOptions, AutoEditResult, AutoEditStage, EditDraft, EditSkill } from '../shared/types'
import { prepareAutoEditPatch } from '../shared/draft'
import type { FillerResult } from '../shared/filler'
import { markClick } from './mouse-tracker'
import { globalHookAvailable } from './global-hook'
import { freeBytesOn, projectPath, recordingsDir } from './paths'
import {
  askMediaPermission,
  checkAudioSetup,
  installBlackHole,
  openPrivacySettings,
  type PermissionKind
} from './audio-check'
import {
  getMetrics,
  recordExportFailure,
  recordExportSuccess,
  recordProjectEdit,
  recordRecordingFinalized,
  recordRecordingStart,
  resetMetrics
} from './metrics'
import { loadSettings, saveSettings, isEncryptionAvailable } from './settings'
import { configFromSettings, getHotkeyStatus, registerRecordHotkeys } from './hotkeys'
import { sendHotkeyAction } from './index'
import { copyFileSync, existsSync, mkdirSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { normalizeProject } from '../shared/defaults'
import type {
  AppSettings,
  ExportOptions,
  MediaField,
  MediaStatusEntry,
  PackageResult,
  ProjectMeta,
  RecordOptions,
  SourceBounds
} from '../shared/types'

function boundsForSource(src: { id: string; display_id: string }): SourceBounds {
  const displays = screen.getAllDisplays()
  const matched = displays.find((d) => String(d.id) === src.display_id || src.id.endsWith(`:${d.id}`))
  const b = (matched || screen.getPrimaryDisplay()).bounds
  return { x: b.x, y: b.y, w: b.width, h: b.height }
}

export function registerIpcHandlers(): void {
  loadSettings()

  ipcMain.handle('sources:get', async () => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 320, height: 200 },
        fetchWindowIcons: true
      })
      return sources.map((s) => ({
        id: s.id,
        name: s.name,
        thumbnail: s.thumbnail.toDataURL(),
        bounds: boundsForSource(s)
      }))
    } catch (e) {
      // macOS 未授权「屏幕录制」时 desktopCapturer.getSources 会抛
      // "Failed to get sources"。不要把这个原始异常抛给渲染层（旧版会在页面
      // 底部显示一串红色英文 Error）；返回空列表，由录制前检查引导用户授权。
      console.warn('[sources:get] desktopCapturer failed (screen recording permission?):', e)
      return []
    }
  })

  ipcMain.handle('record:start', (_e, options: RecordOptions) => {
    recordRecordingStart()
    return startSession(options)
  })
  ipcMain.on('record:chunk', (_e, sessionId: string, chunk: ArrayBuffer) =>
    appendChunk(sessionId, chunk)
  )
  ipcMain.on('record:cameraChunk', (_e, sessionId: string, chunk: ArrayBuffer) =>
    appendCameraChunk(sessionId, chunk)
  )
  // Mic and system audio are captured as independent MediaRecorder streams in
  // the renderer (the screen capture is video-only) so the editor can mix them
  // separately at export time.
  ipcMain.on('record:micChunk', (_e, sessionId: string, chunk: ArrayBuffer) =>
    appendMicChunk(sessionId, chunk)
  )
  ipcMain.on('record:systemChunk', (_e, sessionId: string, chunk: ArrayBuffer) =>
    appendSystemChunk(sessionId, chunk)
  )
  // Renderer reports the wall-clock instant each MediaRecorder began emitting
  // frames (right after rec.start()), on the same Unix-epoch clock the main
  // process used for the session `startedAt`. The main process turns this into
  // the startup offset that re-anchors cursor/clicks/keys and aligns the camera
  // PiP and the separate audio tracks to the picture. Fire-and-forget; the
  // offset is also persisted to the session marker so crash recovery stays
  // aligned.
  ipcMain.on(
    'record:encoderStarted',
    (_e, sessionId: string, source: 'screen' | 'camera' | 'mic' | 'system', ts: number) =>
      reportEncoderStart(sessionId, source, ts)
  )
  ipcMain.handle('record:stop', async (_e, sessionId: string) => {
    const meta = await stopSession(sessionId)
    if (meta) recordRecordingFinalized(meta.id)
    return meta
  })
  ipcMain.handle('record:pause', (_e, sessionId: string) => pauseSession(sessionId))
  ipcMain.handle('record:resume', (_e, sessionId: string) => resumeSession(sessionId))
  ipcMain.handle('record:globalHookAvailable', () => globalHookAvailable())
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
    const meta = normalizeProject({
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
    })
    saveProject(meta)
    return meta
  })
  ipcMain.handle('project:get', (_e, id: string) => loadProject(id))
  ipcMain.handle('project:save', (_e, meta: ProjectMeta) => {
    saveProject(normalizeProject(meta))
    recordProjectEdit(meta.id)
    return true
  })
  ipcMain.handle('project:delete', (_e, id: string) => {
    deleteProject(id)
    return true
  })
  ipcMain.handle('project:rename', (_e, id: string, name: string) => renameProject(id, name))

  ipcMain.handle('project:mediaStatus', (_e, id: string): MediaStatusEntry[] | null => {
    const meta = loadProject(id)
    return meta ? mediaStatus(meta) : null
  })

  ipcMain.handle(
    'project:relocateMedia',
    (_e, id: string, field: MediaField, newPath: string, copy?: boolean): ProjectMeta | null =>
      relocateMedia(id, field, newPath, copy)
  )

  ipcMain.handle('project:consolidate', (_e, id: string): ProjectMeta | null => consolidateProject(id))

  ipcMain.handle('project:selfContained', (_e, id: string): boolean => {
    const meta = loadProject(id)
    return meta ? isProjectSelfContained(meta) : false
  })

  ipcMain.handle('project:package', async (_e, id: string): Promise<PackageResult | null> => {
    const meta = loadProject(id)
    if (!meta) throw new Error('项目不存在')
    const res = await dialog.showOpenDialog({
      title: '选择项目包保存位置',
      defaultPath: sanitizeFileName(meta.name),
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled) return null
    const dest = join(res.filePaths[0], `${sanitizeFileName(meta.name)}-${id.slice(0, 8)}`)
    return packageProject(id, dest)
  })

  ipcMain.handle('project:importPackage', async (): Promise<ProjectMeta | null> => {
    const res = await dialog.showOpenDialog({
      title: '选择项目包文件夹',
      properties: ['openDirectory']
    })
    if (res.canceled) return null
    return importProjectPackage(res.filePaths[0])
  })

  ipcMain.handle('project:importMusic', async (_e, id: string, srcPath: string) => {
    const meta = loadProject(id)
    if (!meta) throw new Error('项目不存在')
    const info = await probe(srcPath)
    if (!info.hasAudio) throw new Error('所选文件不包含音频流')
    const dir = projectPath(id)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const dest = join(dir, `music${extname(srcPath) || '.mp3'}`)
    copyFileSync(srcPath, dest)
    meta.musicPath = dest
    if (meta.musicVolume == null) meta.musicVolume = 0.5
    saveProject(meta)
    return meta
  })

  ipcMain.handle('project:removeMusic', (_e, id: string) => {
    const meta = loadProject(id)
    if (!meta) throw new Error('项目不存在')
    if (meta.musicPath) {
      try { unlinkSync(meta.musicPath) } catch { /* file may already be gone */ }
    }
    meta.musicPath = undefined
    saveProject(meta)
    return meta
  })

  ipcMain.handle('project:transcribe', async (_e, id: string, language = 'zh') => {
    const meta = loadProject(id)
    if (!meta) throw new Error('项目不存在')
    const settings = loadSettings()
    const subs = await transcribe(meta.videoPath, meta.duration, {
      language,
      model: settings.whisperModel as TranscribeOptions['model']
    })
    meta.subtitles = subs
    saveProject(meta)
    return subs
  })

  ipcMain.handle('project:chapters', async (_e, id: string, hint?: string) => {
    const meta = loadProject(id)
    if (!meta) throw new Error('项目不存在')
    const chapters = await generateChapters(meta.subtitles, hint)
    meta.chapters = chapters
    saveProject(meta)
    return chapters
  })

  // Returns a proposed edit draft without modifying the project. The renderer
  // previews it live and only commits (via the undo history) once the user
  // confirms, so a bad LLM pass never silently overwrites existing edits.
  ipcMain.handle(
    'project:editDraft',
    async (_e, id: string, skill: EditSkill, hint?: string): Promise<EditDraft> => {
      const meta = loadProject(id)
      if (!meta) throw new Error('项目不存在')
      return generateEditDraft(meta.subtitles, skill, hint, meta.duration, meta.mouse)
    }
  )

  // Returns detected filler-word ids without modifying the project, so the
  // renderer can preview and commit them through the undo history (consistent
  // with project:editDraft).
  ipcMain.handle(
    'project:fillerWords',
    async (_e, id: string, hint?: string): Promise<FillerResult> => {
      const meta = loadProject(id)
      if (!meta) throw new Error('项目不存在')
      return detectFillerWords(meta.subtitles, hint)
    }
  )

  let exportAbort: AbortController | null = null

  const runExportWithCancel = async (task: (signal: AbortSignal) => Promise<void>): Promise<boolean> => {
    const ac = new AbortController()
    exportAbort = ac
    try {
      await task(ac.signal)
      return true
    } catch (e) {
      if (isExportAborted(e)) return false
      throw e
    } finally {
      exportAbort = null
    }
  }

  ipcMain.handle('project:export', async (_e, options: ExportOptions) => {
    const meta = loadProject(options.projectId)
    if (!meta) throw new Error('项目不存在')
    // Distinguish "never edited" (→ undefined, exportVideo falls back to the
    // full source) from "edited down to nothing" (→ empty array, which must NOT
    // silently degrade back to the full video). removedSubs/manualCuts are the
    // source of truth for whether any edit was made; meta.clips alone cannot
    // tell, since both a fresh project and an all-cut project store [].
    const hasEdits = (meta.removedSubs?.length ?? 0) > 0 || (meta.manualCuts?.length ?? 0) > 0
    const clips = hasEdits ? (meta.clips ?? []) : undefined
    try {
      const ok = await runExportWithCancel((signal) =>
        exportVideo(meta, options, clips, (p) => {
          mainWindow?.webContents.send('export:progress', p)
        }, signal)
      )
      if (ok) recordExportSuccess('video', options.projectId)
      return ok
    } catch (e) {
      recordExportFailure()
      throw e
    }
  })

  ipcMain.handle('project:exportGif', async (_e, options: ExportOptions, gifOptions) => {
    const meta = loadProject(options.projectId)
    if (!meta) throw new Error('项目不存在')
    const hasEdits = (meta.removedSubs?.length ?? 0) > 0 || (meta.manualCuts?.length ?? 0) > 0
    const clips = hasEdits ? (meta.clips ?? []) : undefined
    try {
      const ok = await runExportWithCancel((signal) =>
        exportGif(meta, options, clips, gifOptions ?? {}, (p) => {
          mainWindow?.webContents.send('export:progress', p)
        }, signal)
      )
      if (ok) recordExportSuccess('gif', options.projectId)
      return ok
    } catch (e) {
      recordExportFailure()
      throw e
    }
  })

  ipcMain.handle('project:cancelExport', () => {
    exportAbort?.abort()
    return true
  })

  // Unattended one-click pipeline: transcribe (only when needed) -> propose an
  // edit draft -> accept every suggestion -> export -> verify the output file.
  // The renderer only picks the destination; no confirmation clicks in between.
  ipcMain.handle('project:autoEdit', async (_e, opts: AutoEditOptions): Promise<AutoEditResult> => {
    const labels: Record<AutoEditStage, string> = {
      transcribe: '语音转写',
      draft: '生成剪辑方案',
      apply: '应用剪辑',
      export: '导出成片',
      verify: '成片校验',
      done: '完成'
    }
    const state = { stage: 'transcribe' as AutoEditStage }
    const stage = (s: AutoEditStage): void => {
      state.stage = s
      mainWindow?.webContents.send('autoEdit:stage', s)
    }
    const meta = loadProject(opts.projectId)
    if (!meta) throw new Error('项目不存在')
    const settings = loadSettings()
    let subtitlesAdded = 0
    try {
      if (meta.subtitles.length === 0) {
        stage('transcribe')
        if (!whisperStatus(settings.whisperModel).ready) {
          throw new Error('本地 Whisper 未就绪，请到设置页「一键准备」安装引擎与模型')
        }
        meta.subtitles = await transcribe(meta.videoPath, meta.duration, {
          language: 'zh',
          model: settings.whisperModel as TranscribeOptions['model']
        })
        subtitlesAdded = meta.subtitles.length
      }
      stage('draft')
      const draft = await generateEditDraft(meta.subtitles, opts.skill, opts.hint, meta.duration, meta.mouse)
      stage('apply')
      const patch = prepareAutoEditPatch(meta, draft)
      Object.assign(meta, patch)
      stage('export')
      // Same hasEdits rule as project:export, so an all-cut project never
      // silently falls back to the full unedited source.
      const hasEdits = (meta.removedSubs?.length ?? 0) > 0 || (meta.manualCuts?.length ?? 0) > 0
      const clips = hasEdits ? (meta.clips ?? []) : undefined
      const ok = await runExportWithCancel((signal) =>
        exportVideo(meta, opts.options, clips, (p) => mainWindow?.webContents.send('export:progress', p), signal)
      )
      if (!ok) throw new Error('导出已取消')
      stage('verify')
      const bytes = statSync(opts.options.outPath).size
      const info = await probe(opts.options.outPath)
      if (bytes < 1024 || info.duration <= 0) throw new Error('成片为空或无法读取时长')
      if ((meta.hasMicTrack || meta.hasSystemTrack) && !info.hasAudio) {
        throw new Error('成片缺少录制音轨，请检查导出设置和原始素材')
      }
      saveProject(meta)
      recordExportSuccess('video', opts.projectId)
      stage('done')
      return {
        outPath: opts.options.outPath,
        bytes,
        duration: info.duration,
        width: info.width,
        height: info.height,
        hasAudio: info.hasAudio,
        source: draft.source,
        llmConfigured: llmStatus().configured,
        subtitlesAdded,
        deletions: draft.deletions.length,
        chapters: draft.chapters.length,
        highlights: draft.highlights.length,
        zooms: draft.zooms.length,
        patch
      }
    } catch (err) {
      if (state.stage === 'export') recordExportFailure()
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(`一键出片失败（${labels[state.stage]}阶段）：${msg}`)
    }
  })

  ipcMain.handle('whisper:status', () => whisperStatus(loadSettings().whisperModel))
  // In-app one-click Whisper preparation: end users who download the .dmg get
  // no binary/model bundled, so Settings/Editor expose buttons that drive
  // these. Download progress is streamed over the `whisper:progress` channel;
  // the invoke resolves only on completion (or after every mirror fails).
  ipcMain.handle('whisper:check', () => checkWhisperSetup())
  ipcMain.handle('whisper:downloadModel', async (e, model: string) => {
    if (!isValidWhisperModel(model)) throw new Error(`不支持的模型: ${model}`)
    return downloadModel(model, (p) => e.sender.send('whisper:progress', p))
  })
  ipcMain.handle('whisper:installBin', () => installWhisperBin())
  ipcMain.handle('llm:status', () => llmStatus())

  ipcMain.handle('settings:get', () => loadSettings())
  ipcMain.handle('settings:encryptionAvailable', () => isEncryptionAvailable())
  ipcMain.handle('settings:save', (_e, patch: Partial<AppSettings>) => {
    const next = saveSettings(patch)
    // Re-register global hotkeys immediately so a changed binding takes effect
    // without restarting; the outcome is queryable via settings:hotkeyStatus.
    registerRecordHotkeys(configFromSettings(next), sendHotkeyAction)
    return next
  })
  ipcMain.handle('settings:hotkeyStatus', () => getHotkeyStatus())
  ipcMain.handle('settings:pickFile', async (_e, title: string) => {
    const res = await dialog.showOpenDialog({
      title,
      properties: ['openFile']
    })
    return res.canceled ? null : res.filePaths[0]
  })

  ipcMain.handle('dialog:saveVideo', async () => {
    const res = await dialog.showSaveDialog({
      title: '导出视频',
      defaultPath: `santystudio-${Date.now()}.mp4`,
      filters: [{ name: 'MP4 视频', extensions: ['mp4'] }]
    })
    return res.canceled ? null : res.filePath
  })

  ipcMain.handle('dialog:saveGif', async () => {
    const res = await dialog.showSaveDialog({
      title: '导出 GIF',
      defaultPath: `santystudio-${Date.now()}.gif`,
      filters: [{ name: 'GIF 动图', extensions: ['gif'] }]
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

  ipcMain.handle('dialog:openAudio', async () => {
    const res = await dialog.showOpenDialog({
      title: '选择背景音乐',
      properties: ['openFile'],
      filters: [{ name: '音频', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus'] }]
    })
    return res.canceled ? null : res.filePaths[0]
  })

  // First-run readiness: permission state (mic/camera/screen), BlackHole
  // install state, and free disk on the recordings volume. The renderer merges
  // this with its own device list to render the "录制前检查" banner.
  ipcMain.handle('setup:checkAudio', () => checkAudioSetup(recordingsDir()))
  ipcMain.handle('setup:askPermission', (_e, kind: PermissionKind) => askMediaPermission(kind))
  ipcMain.handle('setup:openPermissionSettings', (_e, kind: PermissionKind) =>
    openPrivacySettings(kind)
  )
  ipcMain.handle('setup:installBlackHole', () => installBlackHole())
  ipcMain.handle('setup:diskFree', () => freeBytesOn(recordingsDir()))
  ipcMain.handle('metrics:get', () => getMetrics())
  ipcMain.handle('metrics:reset', () => {
    resetMetrics()
    return getMetrics()
  })
}