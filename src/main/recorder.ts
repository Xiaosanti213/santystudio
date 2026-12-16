import { randomUUID } from 'crypto'
import { createWriteStream, existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { recordingsDir } from './paths'
import {
  pauseMouseTracking,
  resolveBounds,
  resumeMouseTracking,
  startMouseTracking,
  stopMouseTracking
} from './mouse-tracker'
import { pauseKeyTracking, resumeKeyTracking, startKeyTracking, stopKeyTracking } from './key-tracker'
import { probe, transcodeToMp4 } from './ffmpeg'
import { saveProject } from './store'
import { normalizeProject } from '../shared/defaults'
import type { ProjectMeta, RecordOptions } from '../shared/types'

interface ActiveSession {
  id: string
  dir: string
  webmPath: string
  cameraPath: string | null
  stream: ReturnType<typeof createWriteStream>
  cameraStream: ReturnType<typeof createWriteStream> | null
  startedAt: number
  options: RecordOptions
  paused: boolean
}

const active = new Map<string, ActiveSession>()

export function startSession(options: RecordOptions): { sessionId: string } {
  const id = randomUUID()
  const dir = join(recordingsDir(), id)
  mkdirSync(dir, { recursive: true })
  const webmPath = join(dir, 'capture.webm')
  const stream = createWriteStream(webmPath)
  const cameraOn = !!options.camera
  const cameraPath = cameraOn ? join(dir, 'camera.webm') : null
  const cameraStream = cameraOn ? createWriteStream(cameraPath!) : null
  const session: ActiveSession = {
    id,
    dir,
    webmPath,
    cameraPath,
    stream,
    cameraStream,
    startedAt: Date.now(),
    options,
    paused: false
  }
  active.set(id, session)
  if (options.mouseTracking) startMouseTracking(id, options.sourceBounds)
  if (options.keyTracking) startKeyTracking(id, session.startedAt)
  return { sessionId: id }
}

export function appendChunk(sessionId: string, chunk: ArrayBuffer): void {
  const s = active.get(sessionId)
  if (!s) return
  s.stream.write(Buffer.from(chunk))
}

export function appendCameraChunk(sessionId: string, chunk: ArrayBuffer): void {
  const s = active.get(sessionId)
  if (!s || !s.cameraStream) return
  s.cameraStream.write(Buffer.from(chunk))
}

export function pauseSession(sessionId: string): boolean {
  const s = active.get(sessionId)
  if (!s || s.paused) return false
  s.paused = true
  if (s.options.mouseTracking) pauseMouseTracking(sessionId)
  if (s.options.keyTracking) pauseKeyTracking(sessionId)
  return true
}

export function resumeSession(sessionId: string): boolean {
  const s = active.get(sessionId)
  if (!s || !s.paused) return false
  s.paused = false
  if (s.options.mouseTracking) resumeMouseTracking(sessionId)
  if (s.options.keyTracking) resumeKeyTracking(sessionId)
  return true
}

export async function stopSession(sessionId: string): Promise<ProjectMeta | null> {
  const s = active.get(sessionId)
  if (!s) return null
  // Resume first to settle any in-flight pause offset before reading the
  // tracked timestamps (idempotent no-op when not paused).
  if (s.paused) {
    s.paused = false
    if (s.options.mouseTracking) resumeMouseTracking(sessionId)
    if (s.options.keyTracking) resumeKeyTracking(sessionId)
  }
  active.delete(sessionId)
  const mouse = s.options.mouseTracking ? stopMouseTracking(sessionId) : []
  const keys = s.options.keyTracking ? stopKeyTracking(sessionId) : []
  await new Promise<void>((resolve) => s.stream.end(resolve))
  if (s.cameraStream) await new Promise<void>((resolve) => s.cameraStream!.end(resolve))

  const mp4Path = join(s.dir, 'capture.mp4')
  try {
    if (existsSync(s.webmPath)) await transcodeToMp4(s.webmPath, mp4Path, s.options.crop)
  } catch {
    /* keep webm if transcode fails */
  }
  const videoPath = existsSync(mp4Path) ? mp4Path : s.webmPath
  const info = await probe(videoPath)

  let cameraMp4: string | undefined
  if (s.cameraPath && existsSync(s.cameraPath)) {
    cameraMp4 = join(s.dir, 'camera.mp4')
    try {
      await transcodeToMp4(s.cameraPath, cameraMp4)
    } catch {
      cameraMp4 = s.cameraPath
    }
  }

  const mousePath = join(s.dir, 'mouse.json')
  writeFileSync(mousePath, JSON.stringify(mouse), 'utf8')

  const keyPath = join(s.dir, 'keys.json')
  writeFileSync(keyPath, JSON.stringify(keys), 'utf8')

  const meta = normalizeProject({
    id: s.id,
    name: `录制 ${new Date(s.startedAt).toLocaleString()}`,
    createdAt: s.startedAt,
    videoPath,
    cameraPath: cameraMp4,
    duration: info.duration,
    width: info.width,
    height: info.height,
    fps: info.fps,
    mousePath,
    mouse,
    keyPath,
    keys,
    subtitles: [],
    clips: [],
    sourceBounds: resolveBounds(s.options.sourceBounds),
    camera: {
      enabled: !!cameraMp4,
      shape: 'circle',
      size: 0.22,
      position: 'br',
      margin: 24
    },
    autoZoom: true,
    cursorEffects: true,
    customCursor: s.options.customCursor,
    showKeypresses: true,
    hardwareEncode: true
  })
  saveProject(meta)
  return meta
}

export function cancelSession(sessionId: string): void {
  const s = active.get(sessionId)
  if (!s) return
  active.delete(sessionId)
  if (s.options.mouseTracking) stopMouseTracking(sessionId)
  if (s.options.keyTracking) stopKeyTracking(sessionId)
  s.stream.destroy()
  s.cameraStream?.destroy()
}