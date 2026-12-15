import { contextBridge, ipcRenderer } from 'electron'
import type { ExportOptions, ProjectMeta, RecordOptions } from '../shared/types'

export interface SourceInfo {
  id: string
  name: string
  thumbnail: string
}

const api = {
  getSources: (): Promise<SourceInfo[]> => ipcRenderer.invoke('sources:get'),
  startRecord: (opts: RecordOptions): Promise<{ sessionId: string }> =>
    ipcRenderer.invoke('record:start', opts),
  sendChunk: (sessionId: string, chunk: ArrayBuffer): void =>
    ipcRenderer.send('record:chunk', sessionId, chunk),
  stopRecord: (sessionId: string): Promise<ProjectMeta> =>
    ipcRenderer.invoke('record:stop', sessionId),
  cancelRecord: (sessionId: string): void => ipcRenderer.send('record:cancel', sessionId),
  markClick: (sessionId: string, button: 'left' | 'right' | 'double'): void =>
    ipcRenderer.send('record:click', sessionId, button),

  listProjects: (): Promise<ProjectMeta[]> => ipcRenderer.invoke('project:list'),
  getProject: (id: string): Promise<ProjectMeta> => ipcRenderer.invoke('project:get', id),
  saveProject: (meta: ProjectMeta): Promise<boolean> => ipcRenderer.invoke('project:save', meta),
  deleteProject: (id: string): Promise<boolean> => ipcRenderer.invoke('project:delete', id),
  importVideo: (path: string): Promise<ProjectMeta> =>
    ipcRenderer.invoke('project:import', path),
  transcribe: (id: string, language?: string): Promise<ProjectMeta['subtitles']> =>
    ipcRenderer.invoke('project:transcribe', id, language),
  exportVideo: (options: ExportOptions): Promise<boolean> =>
    ipcRenderer.invoke('project:export', options),
  onExportProgress: (cb: (p: number) => void): (() => void) => {
    const listener = (_e: unknown, p: number): void => cb(p)
    ipcRenderer.on('export:progress', listener)
    return () => ipcRenderer.removeListener('export:progress', listener)
  },

  whisperStatus: () => ipcRenderer.invoke('whisper:status'),
  saveVideoDialog: (): Promise<string | null> => ipcRenderer.invoke('dialog:saveVideo'),
  openVideoDialog: (): Promise<string | null> => ipcRenderer.invoke('dialog:openVideo'),
  quit: (): void => ipcRenderer.send('app:quit')
}

contextBridge.exposeInMainWorld('api', api)
export type Api = typeof api