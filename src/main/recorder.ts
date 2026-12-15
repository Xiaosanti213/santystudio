import { randomUUID } from 'crypto'
import { createWriteStream, existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { recordingsDir } from './paths'
import { startMouseTracking, stopMouseTracking } from './mouse-tracker'
import { probe, transcodeToMp4 } from './ffmpeg'
import { saveProject } from './store'
import type { ProjectMeta, RecordOptions } from '../shared/types'

interface ActiveSession {
  id: string
  dir: string
  webmPath: string
  stream: ReturnType<typeof createWriteStream>
  startedAt: number
  options: RecordOptions
}

const active = new Map<string, ActiveSession>()

export function startSession(options: RecordOptions): { sessionId: string } {
  const id = randomUUID()
  const dir = join(recordingsDir(), id)
  mkdirSync(dir, { recursive: true })
  const webmPath = join(dir, 'capture.webm')
  const stream = createWriteStream(webmPath)
  const session: ActiveSession = {
    id,
    dir,
    webmPath,
    stream,
    startedAt: Date.now(),
    options
  }
  active.set(id, session)
  if (options.mouseTracking) startMouseTracking(id)
  return { sessionId: id }
}

export function appendChunk(sessionId: string, chunk: ArrayBuffer): void {
  const s = active.get(sessionId)
  if (!s) return
  s.stream.write(Buffer.from(chunk))
}

export async function stopSession(sessionId: string): Promise<ProjectMeta | null> {
  const s = active.get(sessionId)
  if (!s) return null
  active.delete(sessionId)
  const mouse = s.options.mouseTracking ? stopMouseTracking(sessionId) : []
  await new Promise<void>((resolve) => s.stream.end(resolve))

  const mp4Path = join(s.dir, 'capture.mp4')
  try {
    if (existsSync(s.webmPath)) await transcodeToMp4(s.webmPath, mp4Path)
  } catch {
    /* keep webm if transcode fails */
  }
  const videoPath = existsSync(mp4Path) ? mp4Path : s.webmPath
  const info = await probe(videoPath)

  const mousePath = join(s.dir, 'mouse.json')
  writeFileSync(mousePath, JSON.stringify(mouse), 'utf8')

  const meta: ProjectMeta = {
    id: sessionId,
    name: `录制 ${new Date(s.startedAt).toLocaleString()}`,
    createdAt: s.startedAt,
    videoPath,
    duration: info.duration,
    width: info.width,
    height: info.height,
    fps: info.fps,
    mousePath,
    mouse,
    subtitles: [],
    clips: [],
    autoZoom: true,
    cursorEffects: true
  }
  saveProject(meta)
  return meta
}

export function cancelSession(sessionId: string): void {
  const s = active.get(sessionId)
  if (!s) return
  active.delete(sessionId)
  if (s.options.mouseTracking) stopMouseTracking(sessionId)
  s.stream.destroy()
}