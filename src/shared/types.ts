export interface MousePoint {
  t: number
  x: number
  y: number
  click?: 'left' | 'right' | 'double'
}

export interface SubtitleSegment {
  id: string
  start: number
  end: number
  text: string
}

export interface Clip {
  id: string
  start: number
  end: number
  sourceStart: number
}

export interface ProjectMeta {
  id: string
  name: string
  createdAt: number
  videoPath: string
  audioPath?: string
  duration: number
  width: number
  height: number
  fps: number
  mousePath: string
  mouse: MousePoint[]
  subtitles: SubtitleSegment[]
  clips: Clip[]
  autoZoom: boolean
  cursorEffects: boolean
}

export interface ExportOptions {
  projectId: string
  outPath: string
  width: number
  height: number
  fps: number
  autoZoom: boolean
  cursorEffects: boolean
  burnSubtitles: boolean
}

export interface RecordOptions {
  audio: boolean
  mouseTracking: boolean
  fps: number
}

export interface RecordingSession {
  sessionId: string
  startedAt: number
  videoPath: string
  mousePath: string
}