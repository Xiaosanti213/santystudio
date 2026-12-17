import type {
  BackgroundConfig,
  BeautyConfig,
  CameraConfig,
  MaskRegion,
  MousePoint,
  ProjectMeta,
  SubtitleStyle
} from './types'

function migrateMaskCoords(masks: MaskRegion[] | undefined, w: number, h: number): MaskRegion[] {
  if (!masks) return []
  const W = Math.max(1, w)
  const H = Math.max(1, h)
  return masks.map((m) => {
    const legacy = m.x > 1 || m.y > 1 || m.w > 1 || m.h > 1
    return legacy
      ? { ...m, x: m.x / W, y: m.y / H, w: m.w / W, h: m.h / H }
      : m
  })
}

function migrateMouseCoords(mouse: MousePoint[] | undefined, w: number, h: number): MousePoint[] {
  if (!mouse || mouse.length === 0) return mouse || []
  const first = mouse[0]
  if (first.x <= 1 && first.y <= 1) return mouse
  const W = Math.max(1, w)
  const H = Math.max(1, h)
  return mouse.map((p) => ({ ...p, x: Math.max(0, Math.min(1, p.x / W)), y: Math.max(0, Math.min(1, p.y / H)) }))
}

export function defaultCamera(): CameraConfig {
  return { enabled: false, shape: 'circle', size: 0.22, position: 'br', margin: 24 }
}

export function defaultBackground(): BackgroundConfig {
  return { enabled: false, aspect: 'original', color1: '#1a1a2e', color2: '#16213e', blurFill: true }
}

export function defaultBeauty(): BeautyConfig {
  return { enabled: false, target: 'camera', smooth: 40, whitening: 30, brighten: 15 }
}

export function defaultSubtitleStyle(): SubtitleStyle {
  return {
    fontSize: 22,
    fontFamily: 'PingFang SC',
    color: '#FFFFFF',
    outlineColor: '#000000',
    outlineWidth: 2,
    bold: true,
    position: 'bottom',
    marginV: 40
  }
}

export function normalizeProject(raw: Partial<ProjectMeta>): ProjectMeta {
  const w = raw.width || 1920
  const h = raw.height || 1080
  return {
    id: raw.id || '',
    name: raw.name || '未命名项目',
    createdAt: raw.createdAt || Date.now(),
    videoPath: raw.videoPath || '',
    cameraPath: raw.cameraPath,
    audioPath: raw.audioPath,
    duration: raw.duration || 0,
    width: w,
    height: h,
    fps: raw.fps || 30,
    mousePath: raw.mousePath || '',
    mouse: migrateMouseCoords(raw.mouse, w, h),
    keyPath: raw.keyPath,
    keys: raw.keys || [],
    subtitles: raw.subtitles || [],
    clips: raw.clips || [],
    masks: migrateMaskCoords(raw.masks, w, h),
    annotations: raw.annotations || [],
    chapters: raw.chapters || [],
    highlights: raw.highlights || [],
    camera: raw.camera ? { ...defaultCamera(), ...raw.camera } : defaultCamera(),
    background: raw.background ? { ...defaultBackground(), ...raw.background } : defaultBackground(),
    beauty: raw.beauty ? { ...defaultBeauty(), ...raw.beauty } : defaultBeauty(),
    subtitleStyle: raw.subtitleStyle ? { ...defaultSubtitleStyle(), ...raw.subtitleStyle } : defaultSubtitleStyle(),
    autoZoom: raw.autoZoom ?? true,
    cursorEffects: raw.cursorEffects ?? true,
    customCursor: raw.customCursor ?? false,
    cursorSpotlight: raw.cursorSpotlight ?? true,
    cursorTrail: raw.cursorTrail ?? true,
    speed: raw.speed ?? 1,
    showKeypresses: raw.showKeypresses ?? true,
    motionBlur: raw.motionBlur ?? false,
    audioNormalize: raw.audioNormalize ?? false,
    audioDenoise: raw.audioDenoise ?? false,
    musicPath: raw.musicPath,
    musicVolume: raw.musicVolume ?? 0.5,
    musicDucking: raw.musicDucking ?? false,
    voiceVolume: raw.voiceVolume ?? 1,
    systemVolume: raw.systemVolume ?? 1,
    hasSystemTrack: raw.hasSystemTrack,
    hasMicTrack: raw.hasMicTrack,
    fadeIn: raw.fadeIn ?? 0,
    fadeOut: raw.fadeOut ?? 0,
    transitionDuration: raw.transitionDuration ?? 0,
    hardwareEncode: raw.hardwareEncode ?? true,
    removedSubs: raw.removedSubs || [],
    zoomKeyframes: raw.zoomKeyframes,
    manualCuts: raw.manualCuts
  }
}