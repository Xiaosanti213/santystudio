import { randomUUID } from 'crypto'
import { spawn } from 'child_process'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'fs'
import { join } from 'path'
import ffmpegStatic from 'ffmpeg-static'
import { projectsDir, recordingsDir } from './paths'
import { applyTimelineOffset, computeStartupOffset } from '../shared/recording-time'
import {
  pauseMouseTracking,
  resolveBounds,
  resumeMouseTracking,
  startMouseTracking,
  stopMouseTracking
} from './mouse-tracker'
import { pauseKeyTracking, resumeKeyTracking, startKeyTracking, stopKeyTracking } from './key-tracker'
import { probe, transcodeToMp4, type VideoInfo } from './ffmpeg'
import { saveProject } from './store'
import { normalizeProject } from '../shared/defaults'
import type { KeyPressEvent, MousePoint, ProjectMeta, RecordOptions } from '../shared/types'

// Which renderer encoder reported its start. The screen encoder is the output
// timeline anchor; the camera encoder is aligned relative to it.
export type EncoderSource = 'screen' | 'camera'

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
  // Wall-clock instant the screen MediaRecorder produced its PTS=0 frame, or
  // null until the renderer reports it (right after rec.start()). Used to
  // derive both the mouse/key startup offset and the camera's relative offset.
  videoStartTs: number | null
  // ms to subtract from every mouse/key `t` at finalize so the tracked timeline
  // is re-anchored to the screen video's PTS=0. 0 until the first report.
  videoOffset: number
  // ms to rebasing the camera clip's PTS forward so its origin matches the
  // screen clip's first frame. 0 until both encoders have reported.
  cameraOffset: number
}

// Written to disk the moment a session starts so that a crash, kill or quit
// before stopSession() can still recover the recording: it tells us the
// original options (customCursor, sourceBounds, camera flag, ...), the
// wall-clock start used to anchor the mouse/key timelines, and the startup
// offsets reported by the renderer so a recovered recording is still aligned.
interface PersistedSession {
  options: RecordOptions
  startedAt: number
  videoOffset?: number
  cameraOffset?: number
}

const active = new Map<string, ActiveSession>()

function ffmpegBin(): string {
  const p = (ffmpegStatic as unknown as string) || ''
  return p && existsSync(p) ? p : 'ffmpeg'
}

export function hasActiveSession(): boolean {
  return active.size > 0
}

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
    paused: false,
    videoStartTs: null,
    videoOffset: 0,
    cameraOffset: 0
  }
  writeSessionMarker(session)
  active.set(id, session)
  // Anchor the mouse tracker on the same wall-clock instant as key tracking and
  // the startup-offset computation, so one `videoOffset` corrects both.
  if (options.mouseTracking) startMouseTracking(id, options.sourceBounds, session.startedAt)
  if (options.keyTracking) startKeyTracking(id, session.startedAt, options.keyPrivacyMode ?? 'shortcuts')
  return { sessionId: id }
}

function writeSessionMarker(session: ActiveSession): void {
  writeFileSync(
    join(session.dir, 'session.json'),
    JSON.stringify({
      options: session.options,
      startedAt: session.startedAt,
      videoOffset: session.videoOffset,
      cameraOffset: session.cameraOffset
    } satisfies PersistedSession),
    'utf8'
  )
}

/**
 * Called by the renderer the instant each MediaRecorder begins emitting frames
 * (right after rec.start()), on the same Unix-epoch clock the main process used
 * for `startedAt`. Records the startup offsets so finalize can re-anchor the
 * mouse/key timeline to the picture and align the camera PiP. Persists the
 * marker immediately so a crash before stop still recovers an aligned file.
 */
export function reportEncoderStart(sessionId: string, source: EncoderSource, ts: number): void {
  const s = active.get(sessionId)
  if (!s || !Number.isFinite(ts)) return
  if (source === 'screen') {
    s.videoStartTs = ts
    s.videoOffset = computeStartupOffset(s.startedAt, ts)
  } else if (s.videoStartTs !== null) {
    // Camera origin relative to the screen origin; both sampled in the renderer
    // back-to-back, so this is the gap between the two encoders' PTS=0.
    s.cameraOffset = Math.max(0, ts - s.videoStartTs)
  }
  writeSessionMarker(s)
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

/** Transcode screen (and camera) WebM to MP4 and probe the resulting main video. */
async function finalizeFiles(
  dir: string,
  webmPath: string,
  cameraPath: string | null,
  crop: RecordOptions['crop']
): Promise<{ videoPath: string; info: VideoInfo; cameraMp4?: string }> {
  const mp4Path = join(dir, 'capture.mp4')
  try {
    if (existsSync(webmPath)) await transcodeToMp4(webmPath, mp4Path, crop)
  } catch {
    /* keep webm if transcode fails */
  }
  const videoPath = existsSync(mp4Path) ? mp4Path : webmPath
  const info = await probe(videoPath)
  let cameraMp4: string | undefined
  if (cameraPath && existsSync(cameraPath)) {
    cameraMp4 = join(dir, 'camera.mp4')
    try {
      await transcodeToMp4(cameraPath, cameraMp4)
    } catch {
      cameraMp4 = cameraPath
    }
  }
  return { videoPath, info, cameraMp4 }
}

/** Write mouse/keys sidecars, build the project meta and persist it. */
function persistSessionMeta(args: {
  id: string
  dir: string
  startedAt: number
  options: RecordOptions
  mouse: MousePoint[]
  keys: KeyPressEvent[]
  videoPath: string
  info: VideoInfo
  cameraMp4?: string
}): ProjectMeta {
  const { id, dir, startedAt, options, mouse, keys, videoPath, info, cameraMp4 } = args
  const mousePath = join(dir, 'mouse.json')
  writeFileSync(mousePath, JSON.stringify(mouse), 'utf8')
  const keyPath = join(dir, 'keys.json')
  writeFileSync(keyPath, JSON.stringify(keys), 'utf8')
  const meta = normalizeProject({
    id,
    name: `录制 ${new Date(startedAt).toLocaleString()}`,
    createdAt: startedAt,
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
    sourceBounds: resolveBounds(options.sourceBounds),
    camera: {
      enabled: !!cameraMp4,
      shape: 'circle',
      size: 0.22,
      position: 'br',
      margin: 24
    },
    autoZoom: true,
    cursorEffects: true,
    customCursor: options.customCursor,
    showKeypresses: true,
    hardwareEncode: true
  })
  saveProject(meta)
  // Mark the session as finalized so startup recovery does not reprocess it.
  rmSync(join(dir, 'session.json'), { force: true })
  return meta
}

/**
 * Finalize an in-memory session: stop trackers (capturing their data), flush
 * and close the write streams, transcode, and persist the project. Shared by
 * normal stop and by graceful app-quit teardown.
 */
async function finalizeActiveSession(s: ActiveSession): Promise<ProjectMeta> {
  // Resume first to settle any in-flight pause offset before reading the
  // tracked timestamps (idempotent no-op when not paused).
  if (s.paused) {
    s.paused = false
    if (s.options.mouseTracking) resumeMouseTracking(s.id)
    if (s.options.keyTracking) resumeKeyTracking(s.id)
  }
  active.delete(s.id)
  const mouse = s.options.mouseTracking ? stopMouseTracking(s.id) : []
  const keys = s.options.keyTracking ? stopKeyTracking(s.id) : []
  await new Promise<void>((resolve) => s.stream.end(resolve))
  if (s.cameraStream) await new Promise<void>((resolve) => s.cameraStream!.end(resolve))
  const { videoPath, info, cameraMp4 } = await finalizeFiles(
    s.dir,
    s.webmPath,
    s.cameraPath,
    s.options.crop
  )
  return persistSessionMeta({
    id: s.id,
    dir: s.dir,
    startedAt: s.startedAt,
    options: s.options,
    mouse,
    keys,
    videoPath,
    info,
    cameraMp4
  })
}

export async function stopSession(sessionId: string): Promise<ProjectMeta | null> {
  const s = active.get(sessionId)
  if (!s) return null
  return finalizeActiveSession(s)
}

/**
 * Finalize every still-active session. Called from the app quit handler so a
 * normal window-close / Cmd-Q does not leave truncated files behind. Each
 * session is finalized independently so one failing transcode cannot strand
 * the others.
 */
export async function finalizeActiveSessionsForQuit(): Promise<void> {
  const sessions = Array.from(active.values())
  await Promise.all(sessions.map((s) => finalizeActiveSession(s).catch(() => {})))
}

function tryReadSidecar<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return fallback
  }
}

/**
 * On startup, scan the recordings directory for session.json markers left by
 * sessions that never reached finalizeActiveSession (crash, kill, power loss).
 * Recover them into real projects where possible so the user does not lose the
 * recording. Mouse/key in-memory buffers are gone after a process restart, so
 * those sidecars fall back to whatever was previously written (usually empty).
 */
export async function recoverOrphanedSessions(): Promise<void> {
  let dirs: string[]
  try {
    dirs = readdirSync(recordingsDir())
  } catch {
    return
  }
  for (const dirName of dirs) {
    if (active.has(dirName)) continue
    const dir = join(recordingsDir(), dirName)
    const markerPath = join(dir, 'session.json')
    if (!existsSync(markerPath)) continue
    // Already finalized into a project on a previous run? Skip it.
    if (existsSync(join(projectsDir(), dirName, 'project.json'))) {
      rmSync(markerPath, { force: true })
      continue
    }
    let persisted: PersistedSession
    try {
      persisted = JSON.parse(readFileSync(markerPath, 'utf8')) as PersistedSession
    } catch {
      rmSync(markerPath, { force: true })
      continue
    }
    const webmPath = join(dir, 'capture.webm')
    const cameraPath = persisted.options.camera ? join(dir, 'camera.webm') : null
    if (!existsSync(webmPath)) {
      rmSync(markerPath, { force: true })
      continue
    }
    try {
      const { videoPath, info, cameraMp4 } = await finalizeFiles(
        dir,
        webmPath,
        cameraPath,
        persisted.options.crop
      )
      persistSessionMeta({
        id: dirName,
        dir,
        startedAt: persisted.startedAt,
        options: persisted.options,
        mouse: tryReadSidecar<MousePoint[]>(join(dir, 'mouse.json'), []),
        keys: tryReadSidecar<KeyPressEvent[]>(join(dir, 'keys.json'), []),
        videoPath,
        info,
        cameraMp4
      })
    } catch {
      // Never let a single broken orphan block startup; clear the marker so we
      // do not retry it on every launch.
      rmSync(markerPath, { force: true })
    }
  }
}

export function cancelSession(sessionId: string): void {
  const s = active.get(sessionId)
  if (!s) return
  active.delete(sessionId)
  if (s.options.mouseTracking) stopMouseTracking(sessionId)
  if (s.options.keyTracking) stopKeyTracking(sessionId)
  s.stream.destroy()
  s.cameraStream?.destroy()
  // Remove the marker so recoverOrphanedSessions does not resurrect a session
  // the user explicitly cancelled.
  rmSync(join(s.dir, 'session.json'), { force: true })
}