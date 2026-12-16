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
import {
  applyTimelineOffset,
  computeStartupOffset,
  type EncoderSource
} from '../shared/recording-time'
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

export type { EncoderSource }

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
  // Wall-clock instant the camera MediaRecorder produced its PTS=0 frame, or
  // null until reported. Stored independently of screen so the camera/screen
  // IPC reports can arrive in either order without losing the alignment.
  cameraStartTs: number | null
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
    cameraStartTs: null,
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
  } else {
    s.cameraStartTs = ts
  }
  // Both encoder origins must be known before the camera can be aligned to the
  // screen; either report may arrive first, so recompute whenever the set
  // becomes complete.
  if (s.videoStartTs !== null && s.cameraStartTs !== null) {
    // Gap between the two encoders' PTS=0 (both sampled in the renderer
    // back-to-back on the same wall clock); clamp at 0 — the screen is always
    // the timeline anchor and a negative gap would mean the camera started
    // first, which we cannot represent by delaying it.
    s.cameraOffset = Math.max(0, s.cameraStartTs - s.videoStartTs)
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

/**
 * Rewrite a camera clip's container timestamps so its PTS=0 is shifted forward
 * by `offsetMs`, aligning the camera's first encoded frame with the screen
 * clip's first frame (the screen and camera MediaRecorders each start at their
 * own wall-clock instant). Stream copy (-c copy) means no re-encode: fast and
 * lossless, only timestamps change. Returns false on any failure so the caller
 * falls back to the un-rebased clip (graceful degradation, never breaks export).
 */
function rebaseCameraPts(src: string, dst: string, offsetMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(
      ffmpegBin(),
      ['-y', '-i', src, '-c', 'copy', '-output_ts_offset', (offsetMs / 1000).toFixed(3), dst],
      { windowsHide: true }
    )
    let errored = false
    child.on('error', () => { errored = true })
    child.on('close', (code) => {
      if (errored || code !== 0 || !existsSync(dst)) {
        rmSync(dst, { force: true })
        resolve(false)
        return
      }
      resolve(true)
    })
  })
}

/** Transcode screen (and camera) WebM to MP4 and probe the resulting main video. */
async function finalizeFiles(
  dir: string,
  webmPath: string,
  cameraPath: string | null,
  crop: RecordOptions['crop'],
  cameraOffset: number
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
      // Rebase the camera PTS forward so the PiP lines up with the main
      // picture. Only worth a remux when the screen/camera encoder-start gap is
      // measurable (>=1ms); a failed rebasing falls back to the raw clip.
      if (cameraOffset >= 1) {
        const aligned = join(dir, 'camera-aligned.mp4')
        if (await rebaseCameraPts(cameraMp4, aligned, cameraOffset)) cameraMp4 = aligned
      }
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
  // Re-anchor the tracked timelines to the picture's PTS=0 (the instant
  // rec.start() fired in the renderer) by subtracting the startup offset. Both
  // mouse and keys were stamped against the same session `startedAt`, so one
  // offset corrects both. The pause offset was already folded into each `t` by
  // the trackers, and it cancels cleanly here (see applyTimelineOffset).
  const offset = s.videoOffset
  const mouse = applyTimelineOffset(
    s.options.mouseTracking ? stopMouseTracking(s.id) : [],
    offset
  )
  const keys = applyTimelineOffset(
    s.options.keyTracking ? stopKeyTracking(s.id) : [],
    offset
  )
  await new Promise<void>((resolve) => s.stream.end(resolve))
  if (s.cameraStream) await new Promise<void>((resolve) => s.cameraStream!.end(resolve))
  const { videoPath, info, cameraMp4 } = await finalizeFiles(
    s.dir,
    s.webmPath,
    s.cameraPath,
    s.options.crop,
    s.cameraOffset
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
      const videoOffset = persisted.videoOffset ?? 0
      const cameraOffset = persisted.cameraOffset ?? 0
      // Sidecars left by a crashed session hold uncorrected timestamps (stamped
      // against `startedAt`); apply the same startup offset a live finalize
      // would so the recovered cursor/clicks line up with the picture too.
      const mouse = applyTimelineOffset(
        tryReadSidecar<MousePoint[]>(join(dir, 'mouse.json'), []),
        videoOffset
      )
      const keys = applyTimelineOffset(
        tryReadSidecar<KeyPressEvent[]>(join(dir, 'keys.json'), []),
        videoOffset
      )
      const { videoPath, info, cameraMp4 } = await finalizeFiles(
        dir,
        webmPath,
        cameraPath,
        persisted.options.crop,
        cameraOffset
      )
      persistSessionMeta({
        id: dirName,
        dir,
        startedAt: persisted.startedAt,
        options: persisted.options,
        mouse,
        keys,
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