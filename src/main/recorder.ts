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
import { finished } from 'stream/promises'
import { freeBytesOn, projectsDir, recordingsDir } from './paths'
import { mainWindow } from './index'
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
import { probe, transcodeToMp4, muxRecordedAudio, resolveFfmpeg, type VideoInfo } from './ffmpeg'
import { saveProject } from './store'
import { defaultBeauty, normalizeProject } from '../shared/defaults'
import type { KeyPressEvent, MousePoint, ProjectMeta, RecordOptions } from '../shared/types'

export type { EncoderSource }

interface ActiveSession {
  id: string
  dir: string
  webmPath: string
  cameraPath: string | null
  micPath: string | null
  systemPath: string | null
  stream: ReturnType<typeof createWriteStream>
  cameraStream: ReturnType<typeof createWriteStream> | null
  micStream: ReturnType<typeof createWriteStream> | null
  systemStream: ReturnType<typeof createWriteStream> | null
  startedAt: number
  options: RecordOptions
  paused: boolean
  // Wall-clock instant the screen MediaRecorder produced its PTS=0 frame, or
  // null until the renderer reports it (right after rec.start()). Used to
  // derive both the mouse/key startup offset and the camera's relative offset.
  videoStartTs: number | null
  // Wall-clock instant each other MediaRecorder produced its PTS=0 frame. Each
  // is aligned to the screen by delaying its muxed stream forward, so a track
  // that started a few frames late still lines up with the picture.
  cameraStartTs: number | null
  micStartTs: number | null
  systemStartTs: number | null
  // ms to subtract from every mouse/key `t` at finalize so the tracked timeline
  // is re-anchored to the screen video's PTS=0. 0 until the first report.
  videoOffset: number
  // ms to rebase each non-screen track's PTS forward so its origin matches the
  // screen clip's first frame. 0 until both encoders have reported.
  cameraOffset: number
  micOffset: number
  systemOffset: number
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
  micOffset?: number
  systemOffset?: number
}

const active = new Map<string, ActiveSession>()

function ffmpegBin(): string {
  return resolveFfmpeg()
}

export function hasActiveSession(): boolean {
  return active.size > 0
}

// --------------------------- long-recording disk guard ---------------------------
// A screen recording at high resolution can write 5–15 MB/s. The single most
// common silent failure on a long take is the disk filling up: the WebM stream
// stops growing, ffmpeg's finalize then produces a truncated/unplayable file,
// and the user loses the whole take. We poll free space on the recordings
// volume while any session is live and:
//   • warn once when it drops under WARN_BYTES (plenty of time to free space),
//   • gracefully finalize every live session when it drops under CRITICAL_BYTES
//     so the file is flushed and closed before it can become corrupt.
// The guard only runs while recording and cleans its own timer up, so an idle
// app does zero disk polling.
const DISK_WARN_BYTES = 2 * 1024 * 1024 * 1024 // 2 GB
const DISK_CRITICAL_BYTES = 512 * 1024 * 1024 // 512 MB
const DISK_POLL_MS = 15_000

let diskPollTimer: ReturnType<typeof setInterval> | null = null
let diskWarnNotified = false

function sendToRenderer(channel: string, payload: unknown): void {
  try {
    mainWindow?.webContents.send(channel, payload)
  } catch {
    /* window may be closing; never let a notification crash the recorder */
  }
}

async function tickDiskGuard(): Promise<void> {
  if (active.size === 0) {
    stopDiskGuard()
    return
  }
  const free = freeBytesOn(recordingsDir())
  if (free == null) return
  if (free < DISK_CRITICAL_BYTES) {
    sendToRenderer('record:diskCritical', { freeBytes: free, criticalBytes: DISK_CRITICAL_BYTES })
    stopDiskGuard()
    if (mainWindow && !mainWindow.isDestroyed()) {
      setTimeout(() => {
        if (hasActiveSession()) void finalizeActiveSessionsForQuit()
      }, 30_000)
    } else {
      await finalizeActiveSessionsForQuit()
    }
    return
  }
  if (free < DISK_WARN_BYTES) {
    if (!diskWarnNotified) {
      diskWarnNotified = true
      sendToRenderer('record:diskWarn', { freeBytes: free, warnBytes: DISK_WARN_BYTES })
    }
  } else {
    // Re-arm: user freed space (or deleted other files) — warn again if it
    // drops back below the threshold later in the same take.
    diskWarnNotified = false
  }
}

function startDiskGuard(): void {
  if (diskPollTimer) return
  diskWarnNotified = false
  diskPollTimer = setInterval(() => {
    void tickDiskGuard()
  }, DISK_POLL_MS)
  // Check immediately so a session starting on an already-near-full disk warns
  // within seconds, not after the first 15 s interval.
  void tickDiskGuard()
}

function stopDiskGuard(): void {
  if (diskPollTimer) {
    clearInterval(diskPollTimer)
    diskPollTimer = null
  }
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
  // The screen capture is video-only; mic and system audio are recorded as
  // independent WebM streams and muxed into the MP4 at finalize (two separate
  // tracks) so the editor can adjust each one's volume independently.
  const micOn = !!options.audio
  const micPath = micOn ? join(dir, 'mic.webm') : null
  const micStream = micOn ? createWriteStream(micPath!) : null
  const systemOn = !!options.systemAudio
  const systemPath = systemOn ? join(dir, 'system.webm') : null
  const systemStream = systemOn ? createWriteStream(systemPath!) : null
  for (const output of [stream, cameraStream, micStream, systemStream]) {
    output?.on('error', (error) => console.error(`录制文件写入失败（${dir}）：`, error))
  }
  const session: ActiveSession = {
    id,
    dir,
    webmPath,
    cameraPath,
    micPath,
    systemPath,
    stream,
    cameraStream,
    micStream,
    systemStream,
    startedAt: Date.now(),
    options,
    paused: false,
    videoStartTs: null,
    cameraStartTs: null,
    micStartTs: null,
    systemStartTs: null,
    videoOffset: 0,
    cameraOffset: 0,
    micOffset: 0,
    systemOffset: 0
  }
  writeSessionMarker(session)
  active.set(id, session)
  // Anchor the mouse tracker on the same wall-clock instant as key tracking and
  // the startup-offset computation, so one `videoOffset` corrects both.
  if (options.mouseTracking) startMouseTracking(id, options.sourceBounds, session.startedAt)
  if (options.keyTracking) startKeyTracking(id, session.startedAt, options.keyPrivacyMode ?? 'shortcuts')
  startDiskGuard()
  return { sessionId: id }
}

function writeSessionMarker(session: ActiveSession): void {
  writeFileSync(
    join(session.dir, 'session.json'),
    JSON.stringify({
      options: session.options,
      startedAt: session.startedAt,
      videoOffset: session.videoOffset,
      cameraOffset: session.cameraOffset,
      micOffset: session.micOffset,
      systemOffset: session.systemOffset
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
  } else if (source === 'camera') {
    s.cameraStartTs = ts
  } else if (source === 'mic') {
    s.micStartTs = ts
  } else if (source === 'system') {
    s.systemStartTs = ts
  }
  // The screen is the timeline anchor; every other track is delayed forward by
  // its encoder-start gap so its PTS=0 lines up with the screen's first frame.
  // Either report may arrive first, so recompute each offset whenever the
  // screen anchor is known. Clamp at 0 — a negative gap would mean the track
  // started first, which we cannot represent by delaying it.
  if (s.videoStartTs !== null) {
    if (s.cameraStartTs !== null) s.cameraOffset = Math.max(0, s.cameraStartTs - s.videoStartTs)
    if (s.micStartTs !== null) s.micOffset = Math.max(0, s.micStartTs - s.videoStartTs)
    if (s.systemStartTs !== null) s.systemOffset = Math.max(0, s.systemStartTs - s.videoStartTs)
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

export function appendMicChunk(sessionId: string, chunk: ArrayBuffer): void {
  const s = active.get(sessionId)
  if (!s || !s.micStream) return
  s.micStream.write(Buffer.from(chunk))
}

export function appendSystemChunk(sessionId: string, chunk: ArrayBuffer): void {
  const s = active.get(sessionId)
  if (!s || !s.systemStream) return
  s.systemStream.write(Buffer.from(chunk))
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

/**
 * Transcode the screen WebM (video-only) to MP4, then mux the independently
 * recorded mic / system audio tracks into it (mic = track 0, system = track 1),
 * each delayed by its encoder-start offset so it lines up with the picture.
 * Finally probe the result and transcode the camera PiP.
 */
async function finalizeFiles(args: {
  dir: string
  webmPath: string
  cameraPath: string | null
  crop: RecordOptions['crop']
  cameraOffset: number
  micPath: string | null
  systemPath: string | null
  micOffset: number
  systemOffset: number
}): Promise<{ videoPath: string; info: VideoInfo; cameraMp4?: string; hasMicTrack: boolean; hasSystemTrack: boolean }> {
  const { dir, webmPath, cameraPath, crop, cameraOffset, micPath, systemPath, micOffset, systemOffset } = args
  const rawMp4 = join(dir, 'capture-raw.mp4')
  const finalMp4 = join(dir, 'capture.mp4')
  let videoPath = webmPath
  if (!existsSync(webmPath)) throw new Error(`录制视频文件缺失：${webmPath}`)
  try {
    await transcodeToMp4(webmPath, rawMp4, crop)
    videoPath = rawMp4
  } catch (error) {
    if (crop) throw new Error(`录制视频裁剪失败，原始文件保留在 ${dir}：${String(error)}`)
    console.warn(`录制视频转码失败，使用原始文件 ${webmPath}：`, error)
  }
  const hasMicTrack = !!micPath
  const hasSystemTrack = !!systemPath
  let info: VideoInfo
  if (hasMicTrack || hasSystemTrack) {
    info = await muxRecordedAudio({
      videoPath,
      output: finalMp4,
      micPath,
      systemPath,
      micDelayMs: micOffset,
      systemDelayMs: systemOffset
    })
    videoPath = finalMp4
  } else {
    info = await probe(videoPath)
  }
  if (info.duration <= 0) throw new Error(`录制视频无法读取，原始文件保留在 ${dir}`)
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
  return { videoPath, info, cameraMp4, hasMicTrack, hasSystemTrack }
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
  hasMicTrack: boolean
  hasSystemTrack: boolean
}): ProjectMeta {
  const { id, dir, startedAt, options, mouse, keys, videoPath, info, cameraMp4, hasMicTrack, hasSystemTrack } = args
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
    // Persist the beauty config chosen in the recorder preview, so the editor
    // preview and the exported video match exactly what the user saw while
    // recording (所见即所得). Fallback keeps old callers/behavior unchanged.
    beauty: options.beauty ?? defaultBeauty(),
    autoZoom: true,
    cursorEffects: true,
    customCursor: options.customCursor,
    showKeypresses: true,
    hardwareEncode: true,
    hasMicTrack,
    hasSystemTrack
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
  const rawMouse = s.options.mouseTracking ? stopMouseTracking(s.id) : []
  const rawKeys = s.options.keyTracking ? stopKeyTracking(s.id) : []
  const mouse = applyTimelineOffset(rawMouse, offset)
  const keys = applyTimelineOffset(rawKeys, offset)
  const outputs = [s.stream, s.cameraStream, s.micStream, s.systemStream]
    .filter((stream): stream is NonNullable<typeof stream> => stream !== null)
  const closed = await Promise.allSettled(outputs.map(async (stream) => {
    const completion = finished(stream)
    stream.end()
    await completion
  }))
  const failed = closed.find((result): result is PromiseRejectedResult => result.status === 'rejected')
  if (failed) throw new Error(`录制文件写入失败，原始文件保留在 ${s.dir}：${String(failed.reason)}`)
  writeFileSync(join(s.dir, 'mouse.json'), JSON.stringify(rawMouse), 'utf8')
  writeFileSync(join(s.dir, 'keys.json'), JSON.stringify(rawKeys), 'utf8')
  const { videoPath, info, cameraMp4, hasMicTrack, hasSystemTrack } = await finalizeFiles({
    dir: s.dir,
    webmPath: s.webmPath,
    cameraPath: s.cameraPath,
    crop: s.options.crop,
    cameraOffset: s.cameraOffset,
    micPath: s.micPath,
    systemPath: s.systemPath,
    micOffset: s.micOffset,
    systemOffset: s.systemOffset
  })
  return persistSessionMeta({
    id: s.id,
    dir: s.dir,
    startedAt: s.startedAt,
    options: s.options,
    mouse,
    keys,
    videoPath,
    info,
    cameraMp4,
    hasMicTrack,
    hasSystemTrack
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
  await Promise.all(sessions.map((s) => finalizeActiveSession(s).catch((error) => {
    console.error(`录制保存失败，原始文件保留在 ${s.dir}：`, error)
  })))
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
    const micPath = persisted.options.audio ? join(dir, 'mic.webm') : null
    const systemPath = persisted.options.systemAudio ? join(dir, 'system.webm') : null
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
      const { videoPath, info, cameraMp4, hasMicTrack, hasSystemTrack } = await finalizeFiles({
        dir,
        webmPath,
        cameraPath,
        crop: persisted.options.crop,
        cameraOffset,
        micPath,
        systemPath,
        micOffset: persisted.micOffset ?? 0,
        systemOffset: persisted.systemOffset ?? 0
      })
      persistSessionMeta({
        id: dirName,
        dir,
        startedAt: persisted.startedAt,
        options: persisted.options,
        mouse,
        keys,
        videoPath,
        info,
        cameraMp4,
        hasMicTrack,
        hasSystemTrack
      })
    } catch (error) {
      console.error(`录制恢复失败，原始文件保留在 ${dir}：`, error)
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
  s.micStream?.destroy()
  s.systemStream?.destroy()
  // Remove the marker so recoverOrphanedSessions does not resurrect a session
  // the user explicitly cancelled.
  rmSync(join(s.dir, 'session.json'), { force: true })
}