import { contextBridge, ipcRenderer } from 'electron'
import type {
  AppSettings,
  AutoEditOptions,
  AutoEditResult,
  AutoEditStage,
  Chapter,
  EditDraft,
  EditSkill,
  ExportOptions,
  MediaField,
  MediaStatusEntry,
  PackageResult,
  ProjectMeta,
  RecordOptions
} from '../shared/types'
import type { EncoderSource } from '../shared/recording-time'
import type { GifOptions } from '../main/ffmpeg'
import type { HotkeyRegistrationResult } from '../main/hotkeys'
import type { MetricsSnapshot } from '../main/metrics'
import type { HotkeyAction } from '../shared/hotkeys'
import type { FillerResult } from '../shared/filler'
import type {
  WhisperDownloadProgress,
  WhisperInstallResult,
  WhisperModel,
  WhisperSetupReport
} from '../shared/whisper-setup'

export interface SourceInfo {
  id: string
  name: string
  thumbnail: string
  bounds: { x: number; y: number; w: number; h: number }
}

const api = {
  getSources: (): Promise<SourceInfo[]> => ipcRenderer.invoke('sources:get'),
  startRecord: (opts: RecordOptions): Promise<{ sessionId: string }> =>
    ipcRenderer.invoke('record:start', opts),
  sendChunk: (sessionId: string, chunk: ArrayBuffer): void =>
    ipcRenderer.send('record:chunk', sessionId, chunk),
  sendCameraChunk: (sessionId: string, chunk: ArrayBuffer): void =>
    ipcRenderer.send('record:cameraChunk', sessionId, chunk),
  // Mic and system audio are recorded as independent MediaRecorder streams in
  // the renderer (the screen capture is video-only) so the editor can mix them
  // on separate tracks at export time.
  sendMicChunk: (sessionId: string, chunk: ArrayBuffer): void =>
    ipcRenderer.send('record:micChunk', sessionId, chunk),
  sendSystemChunk: (sessionId: string, chunk: ArrayBuffer): void =>
    ipcRenderer.send('record:systemChunk', sessionId, chunk),
  // Report the wall-clock instant a MediaRecorder began emitting frames (right
  // after rec.start()) so the main process can compute the startup offset that
  // re-anchors cursor/clicks/keys and aligns the camera PiP to the picture.
  // `ts` must be on the Unix-epoch millisecond clock (Date.now()), matching the
  // main process's session anchor, so the difference is directly comparable.
  reportEncoderStart: (sessionId: string, source: EncoderSource, ts: number): void =>
    ipcRenderer.send('record:encoderStarted', sessionId, source, ts),
  stopRecord: (sessionId: string): Promise<ProjectMeta | null> =>
    ipcRenderer.invoke('record:stop', sessionId),
  pauseRecord: (sessionId: string): Promise<boolean> => ipcRenderer.invoke('record:pause', sessionId),
  resumeRecord: (sessionId: string): Promise<boolean> => ipcRenderer.invoke('record:resume', sessionId),
  cancelRecord: (sessionId: string): void => ipcRenderer.send('record:cancel', sessionId),
  globalHookAvailable: (): Promise<boolean> =>
    ipcRenderer.invoke('record:globalHookAvailable'),
  markClick: (sessionId: string, button: 'left' | 'right' | 'double'): void =>
    ipcRenderer.send('record:click', sessionId, button),

  listProjects: (): Promise<ProjectMeta[]> => ipcRenderer.invoke('project:list'),
  getProject: (id: string): Promise<ProjectMeta> => ipcRenderer.invoke('project:get', id),
  saveProject: (meta: ProjectMeta): Promise<boolean> => ipcRenderer.invoke('project:save', meta),
  deleteProject: (id: string): Promise<boolean> => ipcRenderer.invoke('project:delete', id),
  renameProject: (id: string, name: string): Promise<ProjectMeta | null> =>
    ipcRenderer.invoke('project:rename', id, name),
  importVideo: (path: string): Promise<ProjectMeta> =>
    ipcRenderer.invoke('project:import', path),
  importMusic: (id: string, path: string): Promise<ProjectMeta> =>
    ipcRenderer.invoke('project:importMusic', id, path),
  removeMusic: (id: string): Promise<ProjectMeta> =>
    ipcRenderer.invoke('project:removeMusic', id),
  mediaStatus: (id: string): Promise<MediaStatusEntry[] | null> =>
    ipcRenderer.invoke('project:mediaStatus', id),
  relocateMedia: (
    id: string,
    field: MediaField,
    newPath: string,
    copy?: boolean
  ): Promise<ProjectMeta | null> =>
    ipcRenderer.invoke('project:relocateMedia', id, field, newPath, copy),
  consolidateProject: (id: string): Promise<ProjectMeta | null> =>
    ipcRenderer.invoke('project:consolidate', id),
  packageProject: (id: string): Promise<PackageResult | null> =>
    ipcRenderer.invoke('project:package', id),
  importProjectPackage: (): Promise<ProjectMeta | null> =>
    ipcRenderer.invoke('project:importPackage'),
  transcribe: (id: string, language?: string): Promise<ProjectMeta['subtitles']> =>
    ipcRenderer.invoke('project:transcribe', id, language),
  generateChapters: (id: string, hint?: string): Promise<Chapter[]> =>
    ipcRenderer.invoke('project:chapters', id, hint),
  generateEditDraft: (id: string, skill: EditSkill, hint?: string): Promise<EditDraft> =>
    ipcRenderer.invoke('project:editDraft', id, skill, hint),
  detectFillerWords: (id: string, hint?: string): Promise<FillerResult> =>
    ipcRenderer.invoke('project:fillerWords', id, hint),
  exportVideo: (options: ExportOptions): Promise<boolean> =>
    ipcRenderer.invoke('project:export', options),
  exportGif: (options: ExportOptions, gifOptions: GifOptions): Promise<boolean> =>
    ipcRenderer.invoke('project:exportGif', options, gifOptions),
  cancelExport: (): Promise<boolean> => ipcRenderer.invoke('project:cancelExport'),
  onExportProgress: (cb: (p: number) => void): (() => void) => {
    const listener = (_e: unknown, p: number): void => cb(p)
    ipcRenderer.on('export:progress', listener)
    return () => ipcRenderer.removeListener('export:progress', listener)
  },
  autoEdit: (opts: AutoEditOptions): Promise<AutoEditResult> =>
    ipcRenderer.invoke('project:autoEdit', opts),
  onAutoEditStage: (cb: (s: AutoEditStage) => void): (() => void) => {
    const listener = (_e: unknown, s: AutoEditStage): void => cb(s)
    ipcRenderer.on('autoEdit:stage', listener)
    return () => ipcRenderer.removeListener('autoEdit:stage', listener)
  },

  whisperStatus: () => ipcRenderer.invoke('whisper:status'),
  // In-app one-click Whisper preparation: download the model (progress streamed
  // over `whisper:progress`) or brew-install whisper-cpp on macOS — so an end
  // user who downloaded the .dmg never needs to run `npm run setup`.
  checkWhisperSetup: (): Promise<WhisperSetupReport> => ipcRenderer.invoke('whisper:check'),
  downloadWhisperModel: (model: WhisperModel): Promise<{ mirror: string; modelPath: string }> =>
    ipcRenderer.invoke('whisper:downloadModel', model),
  installWhisperBin: (): Promise<WhisperInstallResult> => ipcRenderer.invoke('whisper:installBin'),
  onWhisperProgress: (cb: (p: WhisperDownloadProgress) => void): (() => void) => {
    const listener = (_e: unknown, p: WhisperDownloadProgress): void => cb(p)
    ipcRenderer.on('whisper:progress', listener)
    return () => ipcRenderer.removeListener('whisper:progress', listener)
  },
  llmStatus: () => ipcRenderer.invoke('llm:status'),
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke('settings:get'),
  encryptionAvailable: (): Promise<boolean> => ipcRenderer.invoke('settings:encryptionAvailable'),
  saveSettings: (patch: Partial<AppSettings>): Promise<AppSettings> =>
    ipcRenderer.invoke('settings:save', patch),
  hotkeyStatus: (): Promise<HotkeyRegistrationResult[]> =>
    ipcRenderer.invoke('settings:hotkeyStatus'),
  onRecordHotkey: (cb: (action: HotkeyAction) => void): (() => void) => {
    const listener = (_e: unknown, action: HotkeyAction): void => cb(action)
    ipcRenderer.on('record:hotkey', listener)
    return () => ipcRenderer.removeListener('record:hotkey', listener)
  },
  // Long-recording disk guard: the main process watches free space on the
  // recordings volume while a session is live and warns / auto-stops so a long
  // take is never silently corrupted by a full disk.
  onDiskWarn: (cb: (info: { freeBytes: number; warnBytes: number }) => void): (() => void) => {
    const listener = (_e: unknown, info: { freeBytes: number; warnBytes: number }): void => cb(info)
    ipcRenderer.on('record:diskWarn', listener)
    return () => ipcRenderer.removeListener('record:diskWarn', listener)
  },
  onDiskCritical: (cb: (info: { freeBytes: number; criticalBytes: number }) => void): (() => void) => {
    const listener = (_e: unknown, info: { freeBytes: number; criticalBytes: number }): void =>
      cb(info)
    ipcRenderer.on('record:diskCritical', listener)
    return () => ipcRenderer.removeListener('record:diskCritical', listener)
  },
  getMetrics: (): Promise<MetricsSnapshot> => ipcRenderer.invoke('metrics:get'),
  resetMetrics: (): Promise<MetricsSnapshot> => ipcRenderer.invoke('metrics:reset'),
  pickFile: (title: string): Promise<string | null> => ipcRenderer.invoke('settings:pickFile', title),
  saveVideoDialog: (): Promise<string | null> => ipcRenderer.invoke('dialog:saveVideo'),
  saveGifDialog: (): Promise<string | null> => ipcRenderer.invoke('dialog:saveGif'),
  openVideoDialog: (): Promise<string | null> => ipcRenderer.invoke('dialog:openVideo'),
  openAudioDialog: (): Promise<string | null> => ipcRenderer.invoke('dialog:openAudio'),
  // First-run readiness probe + one-click permission actions (macOS). The
  // renderer renders a "录制前检查" banner from checkAudioSetup's result.
  checkAudioSetup: () => ipcRenderer.invoke('setup:checkAudio'),
  askPermission: (kind: 'microphone' | 'camera' | 'screen') =>
    ipcRenderer.invoke('setup:askPermission', kind),
  openPermissionSettings: (kind: 'microphone' | 'camera' | 'screen') =>
    ipcRenderer.invoke('setup:openPermissionSettings', kind),
  installBlackHole: () => ipcRenderer.invoke('setup:installBlackHole'),
  diskFree: () => ipcRenderer.invoke('setup:diskFree'),
  quit: (): void => ipcRenderer.send('app:quit')
}

contextBridge.exposeInMainWorld('api', api)
export type Api = typeof api