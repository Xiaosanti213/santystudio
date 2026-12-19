export interface MousePoint {
  t: number
  x: number
  y: number
  click?: 'left' | 'right' | 'double'
}

export interface KeyPressEvent {
  t: number
  label: string
}

export interface ZoomKeyframe {
  t: number
  zoom: number
  cx: number
  cy: number
}

export interface ManualCut {
  id: string
  start: number
  end: number
}

export interface SourceBounds {
  x: number
  y: number
  w: number
  h: number
}

export interface WordToken {
  id: string
  start: number
  end: number
  text: string
}

export interface SubtitleSegment {
  id: string
  start: number
  end: number
  text: string
  words?: WordToken[]
}

export interface Clip {
  id: string
  start: number
  end: number
  sourceStart: number
}

export type MaskType = 'blur' | 'pixelate' | 'black'

export interface MaskRegion {
  id: string
  x: number
  y: number
  w: number
  h: number
  start: number
  end: number
  type: MaskType
}

export type AnnotationType = 'box' | 'arrow' | 'text'

// Free-positioned on-screen annotation (highlight box / arrow / text callout).
// Coordinates x/y/w/h are normalized 0..1 in the VIDEO-CONTENT space (the
// post-zoom WxH stage), so they stick to the recorded picture rather than the
// letterbox bars — identical to MaskRegion. start/end are edited-timeline
// seconds, remapped through the same clips path as masks before rendering.
export interface Annotation {
  id: string
  type: AnnotationType
  start: number
  end: number
  x: number
  y: number
  w: number
  h: number
  color: string
  lineWidth: number
  filled?: boolean
  text?: string
  fontSize?: number
}

export type PipShape = 'circle' | 'round' | 'square'
export type PipPosition = 'br' | 'bl' | 'tr' | 'tl'

export interface CameraConfig {
  enabled: boolean
  shape: PipShape
  size: number
  position: PipPosition
  margin: number
}

export type AspectRatio = 'original' | '16:9' | '9:16' | '1:1' | '4:3'

export interface BackgroundConfig {
  enabled: boolean
  aspect: AspectRatio
  color1: string
  color2: string
  blurFill: boolean
}

export interface BeautyConfig {
  enabled: boolean
  target: 'camera' | 'all'
  smooth: number
  whitening: number
  brighten: number
}

export interface Chapter {
  id: string
  start: number
  title: string
}

export interface Highlight {
  id: string
  start: number
  end: number
  label: string
}

export type EditSkill = 'tutorial' | 'product' | 'course' | 'short'

export interface DraftDeletion {
  id: string
  start: number
  end: number
  reason: string
  subIds: string[]
}

export interface DraftHighlight {
  id: string
  start: number
  end: number
  label: string
  reason: string
}

export interface DraftZoom {
  id: string
  t: number
  zoom: number
  cx?: number
  cy?: number
  reason: string
}

export interface EditDraft {
  skill: EditSkill
  source: 'llm' | 'heuristic'
  summary: string
  deletions: DraftDeletion[]
  chapters: Chapter[]
  highlights: DraftHighlight[]
  zooms: DraftZoom[]
}

export interface SubtitleStyle {
  fontSize: number
  fontFamily: string
  color: string
  outlineColor: string
  outlineWidth: number
  bold: boolean
  position: 'top' | 'center' | 'bottom'
  marginV: number
}

export interface ProjectMeta {
  id: string
  name: string
  createdAt: number
  videoPath: string
  cameraPath?: string
  audioPath?: string
  duration: number
  width: number
  height: number
  fps: number
  mousePath: string
  mouse: MousePoint[]
  keyPath?: string
  keys?: KeyPressEvent[]
  subtitles: SubtitleSegment[]
  clips: Clip[]
  masks: MaskRegion[]
  annotations?: Annotation[]
  chapters: Chapter[]
  highlights?: Highlight[]
  sourceBounds?: SourceBounds
  camera: CameraConfig
  background: BackgroundConfig
  beauty: BeautyConfig
  subtitleStyle: SubtitleStyle
  autoZoom: boolean
  cursorEffects: boolean
  customCursor?: boolean
  cursorSpotlight?: boolean
  cursorTrail?: boolean
  speed?: number
  showKeypresses: boolean
  motionBlur: boolean
  audioNormalize?: boolean
  audioDenoise?: boolean
  musicPath?: string
  musicVolume?: number
  musicDucking?: boolean
  voiceVolume?: number
  systemVolume?: number
  hasSystemTrack?: boolean
  hasMicTrack?: boolean
  fadeIn?: number
  fadeOut?: number
  transitionDuration?: number
  hardwareEncode: boolean
  removedSubs: string[]
  zoomKeyframes?: ZoomKeyframe[]
  manualCuts?: ManualCut[]
}

export interface AppSettings {
  whisperBin: string
  whisperModel: string
  llmApiKey: string
  llmBaseUrl: string
  llmModel: string
  defaultExportWidth: number
  defaultFps: number
  defaultHardwareEncode: boolean
  defaultAutoZoom: boolean
  defaultCursorEffects: boolean
  hotkeyToggleRecord: string
  hotkeyPauseRecord: string
}

export interface ExportOptions {
  projectId: string
  outPath: string
  width: number
  height: number
  fps: number
  autoZoom: boolean
  cursorEffects: boolean
  customCursor?: boolean
  cursorSpotlight?: boolean
  cursorTrail?: boolean
  speed?: number
  showKeypresses: boolean
  burnSubtitles: boolean
  motionBlur: boolean
  audioNormalize?: boolean
  audioDenoise?: boolean
  musicPath?: string
  musicVolume?: number
  musicDucking?: boolean
  voiceVolume?: number
  systemVolume?: number
  fadeIn?: number
  fadeOut?: number
  transitionDuration?: number
  hardwareEncode: boolean
  masks: MaskRegion[]
  annotations?: Annotation[]
  camera: CameraConfig
  background: BackgroundConfig
  beauty: BeautyConfig
}

// Controls how aggressively global keypresses are captured during a recording.
// `shortcuts` (default) only keeps modifier combos and functional/navigation
// keys, never plain printable text — so passwords and typed content are never
// written to disk. `all` records every key and may include sensitive input.
export type KeyPrivacyMode = 'shortcuts' | 'all'

export interface RecordOptions {
  audio: boolean
  mouseTracking: boolean
  keyTracking: boolean
  keyPrivacyMode: KeyPrivacyMode
  customCursor: boolean
  fps: number
  camera: boolean
  systemAudio: boolean
  crop?: { x: number; y: number; w: number; h: number }
  sourceBounds?: SourceBounds
  // Beauty config chosen in the recorder preview. Persisted into the project so
  // the exported video matches the what-you-see circular preview exactly.
  beauty?: BeautyConfig
}

export interface RecordingSession {
  sessionId: string
  startedAt: number
  videoPath: string
  cameraPath?: string
  mousePath: string
}

/** Project media fields that reference files on disk and may need relocating. */
export type MediaField = 'videoPath' | 'cameraPath' | 'musicPath'

export interface MediaStatusEntry {
  field: MediaField
  label: string
  path: string
  exists: boolean
  /** Whether the file already lives inside the project directory (self-contained). */
  internal: boolean
}

export interface PackageResult {
  destDir: string
  fileCount: number
}

/** Stages reported by the unattended one-click auto-edit pipeline. */
export type AutoEditStage = 'transcribe' | 'draft' | 'apply' | 'export' | 'verify' | 'done'

export interface AutoEditOptions {
  projectId: string
  skill: EditSkill
  hint?: string
  /** Same ExportOptions the regular export button builds, including outPath. */
  options: ExportOptions
}

export interface AutoEditResult {
  outPath: string
  bytes: number
  duration: number
  width: number
  height: number
  hasAudio: boolean
  source: EditDraft['source']
  llmConfigured: boolean
  subtitlesAdded: number
  deletions: number
  chapters: number
  highlights: number
  zooms: number
  /** Patch applied to the project, so the renderer can keep undo history in sync. */
  patch: Partial<ProjectMeta>
}