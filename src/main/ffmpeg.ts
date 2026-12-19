import { spawn } from 'child_process'
import ffmpegStatic from 'ffmpeg-static'
import { closeSync, existsSync, openSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'fs'
import { join, dirname } from 'path'
import type {
  Annotation,
  Chapter,
  Clip,
  ExportOptions,
  KeyPressEvent,
  MaskRegion,
  MousePoint,
  ProjectMeta,
  SubtitleSegment,
  WordToken
} from '../shared/types'
import { buildBeautyGraphLines } from '../shared/beauty'
import { resolveZoomKeyframes, springEaseExpr, type ZoomKeyframe } from '../shared/zoom'
import { motionBlurWeightsStr } from '../shared/motion-blur'
import { clampSpeed, outputDuration, speedAudioFilters, speedVideoFilter } from '../shared/speed'
import { buildSubtitleForceStyle } from '../shared/subtitle-style'
import { defaultSubtitleStyle } from '../shared/defaults'
import { buildKeypressAssLines } from '../shared/key-display'
import { sampleCursorAt } from '../shared/cursor'
import { spotlightRings } from '../shared/spotlight'
import { cursorTrailAt } from '../shared/cursor-trail'
import { buildAudioFilterChain, DUCK_ATTACK, DUCK_RELEASE, DUCK_THRESHOLD } from '../shared/audio'
import { clampFadeDurations } from '../shared/fade'
import { joinDisplayWords } from '../shared/subtitle-text'
import { buildAnnotationAss } from '../shared/annotations'
import {
  baseToTransitioned,
  clampTransitionDuration,
  dissolveOffsets,
  transitionedDuration
} from '../shared/transitions'

export function resolveFfmpeg(): string {
  const raw = (ffmpegStatic as unknown as string) || ''
  const candidate = raw && existsSync(raw) ? raw : 'ffmpeg'
  // In a packaged app, ffmpeg-static resolves __dirname to a path inside
  // app.asar. Electron's patched fs redirects existsSync() to .unpacked (so the
  // check above passes), but spawn() does NOT go through that redirect and
  // fails with ENOTDIR on the asar pseudo-path. Point child processes at the
  // real .unpacked binary explicitly.
  if (candidate !== 'ffmpeg' && candidate.includes('app.asar') && !candidate.includes('app.asar.unpacked')) {
    const unpacked = candidate.replace('app.asar', 'app.asar.unpacked')
    if (existsSync(unpacked)) return unpacked
  }
  return candidate
}

export class ExportAbortedError extends Error {
  constructor() {
    super('导出已取消')
    this.name = 'ExportAbortedError'
  }
}

export function isExportAborted(e: unknown): boolean {
  return e instanceof Error && e.name === 'ExportAbortedError'
}

// A long / high-resolution export streams megabytes of progress lines on
// stderr. Retaining all of it in the error buffer would grow the Node RSS
// without bound, and only the trailing context is ever surfaced (we
// slice(-1600) when constructing the failure message), so cap it here.
const ERR_TAIL_MAX = 64 * 1024
// Throttle the *user-facing* progress callback to ~15 Hz. ffmpeg reports
// progress once per frame; a 10-minute 4K60 export emits hundreds of thousands
// of frames, and forwarding every one of them to the renderer (IPC +
// progress-bar churn) becomes a meaningful CPU/RSS cost of its own. This is a
// leading-edge throttle: the very first call fires immediately, so callers that
// react to the first non-zero progress (e.g. the cancel-on-progress guard)
// still abort at once; only subsequent calls within the window are coalesced.
const PROGRESS_MIN_INTERVAL_MS = 66
function throttleProgress(fn: (p: number) => void): (p: number) => void {
  let last = 0
  return (p: number): void => {
    const now = performance.now()
    if (now - last >= PROGRESS_MIN_INTERVAL_MS) {
      last = now
      fn(p)
    }
  }
}

function run(args: string[], onProgress?: (line: string) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ExportAbortedError())
      return
    }
    const bin = resolveFfmpeg()
    const proc = spawn(bin, args, { windowsHide: true })
    let err = ''
    let aborted = false
    const onAbort = (): void => {
      aborted = true
      proc.kill()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    proc.stderr.on('data', (d) => {
      const line = d.toString()
      err += line
      if (err.length > ERR_TAIL_MAX) err = err.slice(-ERR_TAIL_MAX)
      // Forward every chunk verbatim. Throttling happens at the user-facing
      // progress callback (see throttleProgress), not here — the raw stream is
      // also what the cancel-on-progress guard and the error message rely on.
      if (onProgress) onProgress(line)
    })
    proc.stdout.on('data', () => {})
    proc.on('error', (e) => {
      signal?.removeEventListener('abort', onAbort)
      reject(e)
    })
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      if (aborted) reject(new ExportAbortedError())
      else if (code === 0) resolve()
      else reject(new Error(`ffmpeg exited ${code}: ${err.slice(-1600)}`))
    })
  })
}

export interface VideoInfo {
  duration: number
  width: number
  height: number
  fps: number
  hasAudio: boolean
  audioTracks: number
}

export async function probe(input: string): Promise<VideoInfo> {
  return new Promise((resolve, reject) => {
    const proc = spawn(resolveFfmpeg(), ['-hide_banner', '-i', input, '-f', 'null', '-'], {
      windowsHide: true
    })
    let out = ''
    proc.stderr.on('data', (d) => (out += d.toString()))
    proc.on('error', reject)
    proc.on('close', () => {
      const durMatch = out.match(/Duration:\s*(\d+):(\d+):(\d+\.\d+)/)
      const duration = durMatch
        ? +durMatch[1] * 3600 + +durMatch[2] * 60 + parseFloat(durMatch[3])
        : 0
      const resMatch = out.match(/(\d{2,5})x(\d{2,5})/)
      const width = resMatch ? +resMatch[1] : 1920
      const height = resMatch ? +resMatch[2] : 1080
      const fpsMatch = out.match(/(\d+(?:\.\d+)?)\s*fps/)
      const fps = fpsMatch ? parseFloat(fpsMatch[1]) : 30
      const inputInfo = out.split('Stream mapping:')[0]
      const audioTracks = [...inputInfo.matchAll(/^\s*Stream #0:\d+.*Audio:/gm)].length
      resolve({ duration, width, height, fps, hasAudio: audioTracks > 0, audioTracks })
    })
  })
}

// Extract a 16 kHz mono PCM WAV for whisper.cpp, which expects raw WAV input.
// Feeding an mp4/webm directly fails on many whisper-cli builds or yields bad audio.
export async function extractAudioWav(input: string, output: string): Promise<void> {
  await run([
    '-y', '-i', input,
    '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le',
    output
  ])
}

export async function transcodeToMp4(
  input: string,
  output: string,
  crop?: { x: number; y: number; w: number; h: number }
): Promise<void> {
  const vf = crop ? `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}` : null
  const args = ['-y', '-i', input]
  if (vf) args.push('-vf', vf)
  args.push(
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart', output
  )
  await run(args)
}

// Mux a video-only MP4 with up to two independent audio tracks (mic = track 0,
// system = track 1 when both are present). Each stream is delayed by its
// encoder-start offset relative to the screen's PTS=0, so a mic/system recorder
// that fired a few frames late still lines up with the picture. The video is
// stream-copied (no re-encode), audio is re-encoded to AAC, and `-shortest`
// trims to the picture length. Failures must be surfaced to the caller.
export async function muxAudioTracks(opts: {
  videoPath: string
  output: string
  micPath?: string
  systemPath?: string
  micDelayMs?: number
  systemDelayMs?: number
}): Promise<void> {
  const { videoPath, output, micPath, systemPath } = opts
  const micDelay = Math.max(0, Math.round(opts.micDelayMs ?? 0))
  const sysDelay = Math.max(0, Math.round(opts.systemDelayMs ?? 0))
  const args = ['-y', '-i', videoPath]
  const filter: string[] = []
  const maps: string[] = ['-map', '0:v']
  let next = 1
  const addTrack = (path: string, label: string, delayMs: number): void => {
    args.push('-i', path)
    const idx = next++
    const d = delayMs > 0 ? `adelay=${delayMs}:all=1,` : ''
    filter.push(`[${idx}:a]${d}aresample=async=1,apad[${label}];`)
    maps.push('-map', `[${label}]`)
  }
  const micOn = !!micPath && existsSync(micPath)
  const sysOn = !!systemPath && existsSync(systemPath)
  if (micOn) addTrack(micPath!, 'mic', micDelay)
  if (sysOn) addTrack(systemPath!, 'sys', sysDelay)
  if (!micOn && !sysOn) {
    await run(['-y', '-i', videoPath, '-map', '0:v', '-c', 'copy', '-movflags', '+faststart', output])
    return
  }
  args.push('-filter_complex', filter.join(''))
  args.push(...maps)
  args.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', output)
  await run(args)
}

export async function muxRecordedAudio(opts: {
  videoPath: string
  output: string
  micPath: string | null
  systemPath: string | null
  micDelayMs: number
  systemDelayMs: number
}): Promise<VideoInfo> {
  const tracks = [opts.micPath, opts.systemPath].filter((path): path is string => path !== null)
  for (const path of tracks) {
    if (!existsSync(path)) throw new Error(`录制音轨缺失：${path}`)
  }
  try {
    await muxAudioTracks({
      ...opts,
      micPath: opts.micPath ?? undefined,
      systemPath: opts.systemPath ?? undefined
    })
    const info = await probe(opts.output)
    if (info.audioTracks < tracks.length || info.duration <= 0) {
      throw new Error(`音轨数量不符（期望 ${tracks.length}，实际 ${info.audioTracks}）`)
    }
    return info
  } catch (error) {
    throw new Error(`录制音轨合成失败，原始录制文件保留在 ${dirname(opts.videoPath)}：${String(error)}`)
  }
}

export async function cutClip(
  input: string,
  start: number,
  end: number,
  output: string
): Promise<void> {
  await run([
    '-y', '-ss', String(start), '-to', String(end), '-i', input,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', output
  ])
}

export async function concatFiles(list: string[], output: string): Promise<void> {
  const listPath = join(dirname(output), `concat-${Date.now()}.txt`)
  writeFileSync(listPath, list.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'))
  await run([
    '-y', '-f', 'concat', '-safe', '0', '-i', listPath,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', output
  ])
}

export function srtFromSubtitles(subs: SubtitleSegment[]): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  const fmt = (sec: number): string => {
    const h = Math.floor(sec / 3600)
    const m = Math.floor((sec % 3600) / 60)
    const s = Math.floor(sec % 60)
    const ms = Math.floor((sec - Math.floor(sec)) * 1000)
    return `${pad(h)}:${pad(m)}:${pad(s)},${String(ms).padStart(3, '0')}`
  }
  return subs.map((sub, i) => `${i + 1}\n${fmt(sub.start)} --> ${fmt(sub.end)}\n${sub.text}\n`).join('\n')
}

function macFontDir(): string {
  if (process.platform === 'darwin') return '/System/Library/Fonts'
  if (process.platform === 'win32') return 'C:/Windows/Fonts'
  return '/usr/share/fonts/truetype/dejavu'
}

function ffHex(hex: string): string {
  const h = hex.replace('#', '')
  return `0x${h}`
}

function parseHex(hex: string): { r: number; g: number; b: number } {
  const h = hex.replace('#', '')
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

// Vertical gradient (color1 top -> color2 bottom), matching the preview's
// createLinearGradient(0,0,0,H). ffmpeg's `color` filter is solid only, so we
// paint it with geq that interpolates each channel by Y/H.
function gradientBgFilter(color1: string, color2: string, w: number, h: number): string {
  const a = parseHex(color1)
  const b = parseHex(color2)
  const ch = (c1: number, c2: number): string => `${c1}+(${c2 - c1})*Y/${h}`
  return `color=c=${ffHex(color1)}:s=${w}x${h},geq=r='${ch(a.r, b.r)}':g='${ch(a.g, b.g)}':b='${ch(a.b, b.b)}'`
}

interface Encoder {
  codec: string
  args: string[]
}

let cachedEncoders: Set<string> | null = null
async function listEncoders(): Promise<Set<string>> {
  if (cachedEncoders) return cachedEncoders
  return new Promise((resolve) => {
    const proc = spawn(resolveFfmpeg(), ['-hide_banner', '-encoders'], { windowsHide: true })
    let out = ''
    proc.stdout.on('data', (d) => (out += d.toString()))
    proc.stderr.on('data', (d) => (out += d.toString()))
    proc.on('error', () => resolve(new Set()))
    proc.on('close', () => {
      const set = new Set<string>()
      for (const m of out.matchAll(/^\s*[A-Za-z.]{6}\s+(\S+)/gm)) set.add(m[1])
      cachedEncoders = set
      resolve(set)
    })
  })
}

const SOFTWARE: Encoder = { codec: 'libx264', args: ['-preset', 'veryfast', '-crf', '20'] }

async function selectEncoders(hardware: boolean): Promise<Encoder[]> {
  const available = await listEncoders()
  const has = (name: string): boolean => available.has(name)
  const order: Encoder[] = []
  if (hardware) {
    if (process.platform === 'darwin' && has('h264_videotoolbox')) {
      order.push({ codec: 'h264_videotoolbox', args: ['-b:v', '8M', '-allow_sw', '1'] })
    } else if (process.platform === 'win32') {
      if (has('h264_nvenc')) order.push({ codec: 'h264_nvenc', args: ['-preset', 'p4', '-b:v', '8M'] })
      if (has('h264_qsv')) order.push({ codec: 'h264_qsv', args: ['-preset', 'veryfast', '-b:v', '8M'] })
      if (has('h264_mf')) order.push({ codec: 'h264_mf', args: ['-b:v', '8M'] })
      if (has('h264_amf')) order.push({ codec: 'h264_amf', args: ['-quality', 'balanced', '-b:v', '8M'] })
    } else {
      if (has('h264_nvenc')) order.push({ codec: 'h264_nvenc', args: ['-preset', 'p4', '-b:v', '8M'] })
      if (has('h264_qsv')) order.push({ codec: 'h264_qsv', args: ['-preset', 'veryfast', '-b:v', '8M'] })
    }
  }
  order.push(SOFTWARE)
  return order
}

export function remapTime(origT: number, clips: Clip[]): number | null {
  for (const c of clips) {
    const srcEnd = c.sourceStart + (c.end - c.start)
    if (origT >= c.sourceStart && origT <= srcEnd) {
      return c.start + (origT - c.sourceStart)
    }
  }
  return null
}

export function remapPoints(points: MousePoint[], clips: Clip[]): MousePoint[] {
  const out: MousePoint[] = []
  for (const p of points) {
    const nt = remapTime(p.t / 1000, clips)
    if (nt !== null) out.push({ ...p, t: nt * 1000 })
  }
  return out
}

export function remapKeys(keys: KeyPressEvent[] | undefined, clips: Clip[]): KeyPressEvent[] {
  if (!keys || keys.length === 0) return []
  const out: KeyPressEvent[] = []
  for (const k of keys) {
    const nt = remapTime(k.t / 1000, clips)
    if (nt !== null) out.push({ ...k, t: nt * 1000 })
  }
  return out
}

export function remapSubs(subs: SubtitleSegment[], clips: Clip[]): SubtitleSegment[] {
  const out: SubtitleSegment[] = []
  for (const s of subs) {
    const tokens: WordToken[] = s.words && s.words.length > 0 ? s.words : [{ id: s.id, text: s.text, start: s.start, end: s.end }]
    const kept: WordToken[] = []
    for (const w of tokens) {
      const a = remapTime(w.start, clips)
      const b = remapTime(w.end, clips)
      if (a !== null && b !== null && b > a) kept.push({ ...w, start: a, end: b })
    }
    if (kept.length === 0) continue
    const text = joinDisplayWords(kept.map((w) => w.text))
    out.push({ ...s, text, start: kept[0].start, end: kept[kept.length - 1].end, words: kept })
  }
  return out.sort((x, y) => x.start - y.start)
}

export function remapMasks(masks: MaskRegion[], clips: Clip[]): MaskRegion[] {
  const out: MaskRegion[] = []
  for (const m of masks) {
    const a = remapTime(m.start, clips)
    const b = remapTime(m.end, clips)
    if (a !== null && b !== null) out.push({ ...m, start: a, end: b })
  }
  return out
}

export function remapAnnotations(annotations: Annotation[] | undefined, clips: Clip[]): Annotation[] {
  if (!annotations || annotations.length === 0) return []
  const out: Annotation[] = []
  for (const a of annotations) {
    const s = remapTime(a.start, clips)
    const e = remapTime(a.end, clips)
    if (s !== null && e !== null && e > s) out.push({ ...a, start: s, end: e })
  }
  return out
}

// Manual zoom keyframes are edited on the source timeline (Timeline length =
// source duration), but zoompan runs on the post-concat edited timeline. Every
// other time series (mouse/subs/masks) is remapped; keyframes must be too, or
// they drift forward as soon as anything is cut. Keyframes landing in a removed
// span are dropped, the rest retimed and re-sorted.
export function remapZoomKeys(keys: ZoomKeyframe[] | undefined, clips: Clip[]): ZoomKeyframe[] {
  if (!keys || keys.length === 0) return []
  const out: ZoomKeyframe[] = []
  for (const k of keys) {
    const nt = remapTime(k.t, clips)
    if (nt !== null) out.push({ ...k, t: nt })
  }
  return out.sort((a, b) => a.t - b.t)
}

export function remapChapters(chapters: Chapter[], clips: Clip[]): Chapter[] {
  const out: Chapter[] = []
  const sortedClips = [...clips].sort((a, b) => a.sourceStart - b.sourceStart)
  for (const c of chapters) {
    let t = remapTime(c.start, clips)
    if (t === null) {
      const nxt = sortedClips.find((cl) => cl.sourceStart > c.start + 1e-6)
      if (!nxt) continue
      t = nxt.start
    }
    out.push({ ...c, start: t })
  }
  return out.sort((a, b) => a.start - b.start)
}

export function buildChapterMetadata(chapters: Chapter[], duration: number): string {
  const lines = [';FFMETADATA1']
  const sorted = [...chapters].sort((a, b) => a.start - b.start)
  const durMs = Math.max(1, Math.round(duration * 1000))
  // The mov/mp4 muxer rebases the chapter list so the first entry starts at 0,
  // silently shifting every real marker. Anchor the origin with a blank leading
  // span [0, firstStart) when the first chapter isn't already at 0 so absolute
  // positions survive the round-trip intact.
  if (sorted.length > 0 && sorted[0].start > 1e-3) {
    const endMs = Math.min(durMs, Math.max(1, Math.round(sorted[0].start * 1000)))
    lines.push('[CHAPTER]', 'TIMEBASE=1/1000', 'START=0', `END=${endMs}`, 'title=')
  }
  sorted.forEach((c, i) => {
    const startMs = Math.max(0, Math.min(durMs - 1, Math.round(c.start * 1000)))
    const endMs =
      i < sorted.length - 1
        ? Math.max(startMs + 1, Math.min(durMs, Math.round(sorted[i + 1].start * 1000)))
        : durMs
    lines.push('[CHAPTER]', 'TIMEBASE=1/1000', `START=${startMs}`, `END=${endMs}`, `title=${c.title}`)
  })
  return lines.join('\n') + '\n'
}

function clampExpr(x: string, lo: number, hi: number): string {
  return `min(${hi},max(${lo},${x}))`
}

function propExpr(keys: ZoomKeyframe[], get: (k: ZoomKeyframe) => number): string {
  if (keys.length < 2) return String(get(keys[0] || { t: 0, zoom: 1, cx: 0.5, cy: 0.5 }))
  const last = keys[keys.length - 1]
  let expr = String(get(last))
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i]
    const b = keys[i + 1]
    const span = Math.max(0.0001, b.t - a.t)
    const u = clampExpr(`(in_time-${a.t})/${span}`, 0, 1)
    const ue = springEaseExpr(u)
    const val = `${get(a)}+(${get(b) - get(a)})*${ue}`
    expr = `if(lt(in_time,${b.t}),${val},${expr})`
  }
  return expr
}

function buildZoompan(keys: ZoomKeyframe[], outW: number, outH: number, fps: number): string {
  const z = propExpr(keys, (k) => k.zoom)
  const cxn = propExpr(keys, (k) => k.cx)
  const cyn = propExpr(keys, (k) => k.cy)
  const x = `in_w*(${cxn}-1/(2*(${z})))`
  const y = `in_h*(${cyn}-1/(2*(${z})))`
  return `zoompan=z='${z}':x='${x}':y='${y}':d=1:s=${outW}x${outH}:fps=${fps}`
}

const CIRCLE_PATH =
  'm 100 0 b 100 55 55 100 0 100 b -55 100 -100 55 -100 0 b -100 -55 -55 -100 0 -100 b 55 -100 100 -55 100 0'

function assTime(sec: number): string {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = Math.floor(sec % 60)
  const cs = Math.floor((sec - Math.floor(sec)) * 100)
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

function clickColor(btn?: string): string {
  if (btn === 'right') return '&H0000FF&'
  if (btn === 'double') return '&H00FFFF&'
  return '&HFFFF00&'
}

// ASS alpha tag for a 0..1 opacity. ASS uses &H00& = fully opaque, &HFF& =
// fully transparent, so we invert and hex-encode. Matches the Canvas
// globalAlpha the preview uses for the same rings → WYSIWYG glow.
function assAlpha(a: number): string {
  const v = Math.max(0, Math.min(255, 255 - Math.round(a * 255)))
  return `&H${v.toString(16).padStart(2, '0').toUpperCase()}&`
}

export function buildCursorAss(
  mouse: MousePoint[],
  W: number,
  H: number,
  workDir: string,
  customCursor: boolean,
  cursorSpotlight: boolean,
  cursorTrail: boolean,
  duration: number,
  fps: number
): string | null {
  const clicks = mouse.filter((p) => p.click)
  // Per-frame drawing covers the custom cursor, the spotlight glow and the
  // motion trail; any one of them requires a frame loop.
  const frames = (customCursor || cursorSpotlight || cursorTrail) && duration > 0 ? Math.ceil(duration * fps) : 0
  if (clicks.length === 0 && frames === 0) return null

  const minDim = Math.min(W, H)
  const ringScale = Math.max(8, Math.round(0.012 * minDim))
  const dotScale = Math.max(3, Math.round(0.004 * minDim))

  // Stream the ASS to disk line-by-line instead of materializing the entire
  // event list in memory. A 10-minute 4K60 cursor+spotlight+trail export emits
  // hundreds of thousands of Dialogue lines; building them all into one array,
  // joining into a single string and writeFileSync-ing it spikes the Node RSS
  // to several times the final file size. Writing incrementally caps the heap
  // at a few MB regardless of duration or resolution. Output is byte-identical
  // to the previous `lines.join('\n')` (first line has no leading newline,
  // every subsequent line is prefixed with '\n').
  const path = join(workDir, `cursor-${Date.now()}.ass`)
  const fd = openSync(path, 'w')
  let first = true
  try {
    const emit = (s: string): void => {
      writeSync(fd, first ? s : '\n' + s)
      first = false
    }
    emit('[Script Info]')
    emit('ScriptType: v4.00+')
    emit(`PlayResX: ${W}`)
    emit(`PlayResY: ${H}`)
    emit('WrapStyle: 0')
    emit('ScaledBorderAndShadow: yes')
    emit('')
    emit('[V4+ Styles]')
    emit('Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding')
    emit('Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1')
    emit('')
    emit('[Events]')
    emit('Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text')
    for (const c of clicks) {
      const t = c.t / 1000
      const x = Math.round(c.x * W)
      const y = Math.round(c.y * H)
      emit(
        `Dialogue: 0,${assTime(t)},${assTime(t + 0.55)},Default,,0,0,0,,{\\an7\\pos(${x},${y})\\p1\\bord0\\shad0\\1a&H00&\\c${clickColor(c.click)}\\t(0,550,\\1a&HFF&\\fscx280\\fscy280)}${CIRCLE_PATH}`
      )
    }
    // Custom cursor: one ring + one dot per output frame, positioned by the same
    // sampleCursorAt the preview uses → pixel-identical cursor in preview/export.
    for (let f = 0; f < frames; f++) {
      const t = f / fps
      const s = sampleCursorAt(mouse, t, 0.06, 2)
      if (!s) continue
      const x = Math.round(s.x * W)
      const y = Math.round(s.y * H)
      const start = assTime(t)
      const end = assTime(Math.min(duration, t + 1 / fps))
      // Motion trail: a comet of fading circles (tail→head) from the same
      // cursorTrailAt pure function the preview calls. Sized by minDim so the
      // pixel size and alpha match the canvas preview exactly. Returns null for
      // a still cursor, so no trail lines are emitted while idle.
      if (cursorTrail) {
        const trail = cursorTrailAt(mouse, t)
        if (trail) {
          for (const tp of trail) {
            const tx = Math.round(tp.x * W)
            const ty = Math.round(tp.y * H)
            const tr = Math.max(1, Math.round(tp.r * minDim))
            emit(
              `Dialogue: 0,${start},${end},Default,,0,0,0,,{\\an7\\pos(${tx},${ty})\\p1\\bord0\\shad0\\1a${assAlpha(tp.alpha)}\\c&HFFFFFF&\\fscx${tr}\\fscy${tr}}${CIRCLE_PATH}`
            )
          }
        }
      }
      // Spotlight glow: concentric white circles (outer→inner) from the same
      // spotlightRings pure function the preview calls, scaled by minDim so the
      // pixel size and alpha match the canvas preview exactly.
      if (cursorSpotlight) {
        for (const ring of spotlightRings(t)) {
          const fr = Math.max(1, Math.round(ring.r * minDim))
          emit(
            `Dialogue: 0,${start},${end},Default,,0,0,0,,{\\an7\\pos(${x},${y})\\p1\\bord0\\shad0\\1a${assAlpha(ring.alpha)}\\c&HFFFFFF&\\fscx${fr}\\fscy${fr}}${CIRCLE_PATH}`
          )
        }
      }
      emit(
        `Dialogue: 0,${start},${end},Default,,0,0,0,,{\\an7\\pos(${x},${y})\\p1\\bord2\\shad0\\1a&HFF&\\3a&H70&\\3c&HFFFFFF&\\fscx${ringScale}\\fscy${ringScale}}${CIRCLE_PATH}`
      )
      emit(
        `Dialogue: 0,${start},${end},Default,,0,0,0,,{\\an7\\pos(${x},${y})\\p1\\bord0\\shad0\\1a&H00&\\c&HFFFFFF&\\fscx${dotScale}\\fscy${dotScale}}${CIRCLE_PATH}`
      )
    }
  } finally {
    closeSync(fd)
  }
  return path
}

function escapeFilterPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/:/g, '\\:')
}

// Path-valued filter options (subtitles/ass filename, fontsdir) must be
// single-quoted on Windows: the `\:` colon escape is only honored inside
// quotes, otherwise a drive-letter colon like `C:` splits the option and the
// remainder is misparsed (e.g. as original_size), crashing the filtergraph.
function quotedFilterPath(p: string): string {
  return `'${escapeFilterPath(p)}'`
}

function pipAlpha(shape: string): string {
  let alphaExpr: string
  if (shape === 'circle') {
    alphaExpr = 'if(lte(pow(X-W/2,2)+pow(Y-H/2,2),pow(min(W,H)/2,2)),255,0)'
  } else if (shape === 'round') {
    const r = 28
    alphaExpr = `if(lt(max(max(abs(X-W/2)-(W/2-${r}),0),max(abs(Y-H/2)-(H/2-${r}),0))-0,0)+lt(pow(max(abs(X-W/2)-(W/2-${r}),0),2)+pow(max(abs(Y-H/2)-(H/2-${r}),0),2),${r}*${r}),255,0)`
  } else {
    return 'format=rgba'
  }
  // geq mandates at least one luminance/RGB expression; preserve the source RGB
  // and only rewrite alpha to cut out the PiP shape.
  return `format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='${alphaExpr}'`
}

function aspectDims(aspect: string, base: number): { w: number; h: number } {
  switch (aspect) {
    case '16:9': return { w: base, h: Math.round((base * 9) / 16) }
    case '9:16': return { w: Math.round((base * 9) / 16), h: base }
    case '1:1': return { w: base, h: base }
    case '4:3': return { w: base, h: Math.round((base * 3) / 4) }
    default: return { w: 0, h: 0 }
  }
}

function maskChain(inLabel: string, outLabel: string, masks: MaskRegion[], W: number, H: number): string {
  if (masks.length === 0) return `[${inLabel}]copy[${outLabel}];`
  const parts: string[] = []
  let prev = inLabel
  masks.forEach((m, i) => {
    const mw = Math.round(m.w * W)
    const mh = Math.round(m.h * H)
    const mx = Math.round(m.x * W)
    const my = Math.round(m.y * H)
    const base = `b${i}`
    const src = `ms${i}`
    const proc = `mp${i}`
    parts.push(`[${prev}]split[${base}][${src}];`)
    let procFilter: string
    if (m.type === 'black') procFilter = `drawbox=x=0:y=0:w=iw:h=ih:color=black@1:t=fill`
    else if (m.type === 'pixelate') procFilter = `scale=iw/8:ih/8:flags=neighbor,scale=8*iw:8*ih:flags=neighbor`
    else procFilter = `boxblur=12:4`
    parts.push(`[${src}]crop=${mw}:${mh}:${mx}:${my},${procFilter}[${proc}];`)
    const next = i === masks.length - 1 ? outLabel : `n${i}`
    parts.push(
      `[${base}][${proc}]overlay=x=${mx}:y=${my}:enable='between(t,${m.start},${m.end})'[${next}];`
    )
    prev = next
  })
  return parts.join('')
}

async function injectChapters(outPath: string, chapters: Chapter[], duration: number, signal?: AbortSignal): Promise<void> {
  const dir = dirname(outPath)
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  const metaPath = join(dir, `chapters-${stamp}.txt`)
  const tmpPath = join(dir, `tmp-chapters-${stamp}.mp4`)
  writeFileSync(metaPath, buildChapterMetadata(chapters, duration), 'utf8')
  try {
    await run(
      ['-y', '-hide_banner', '-i', outPath, '-f', 'ffmetadata', '-i', metaPath, '-map_metadata', '1', '-c', 'copy', tmpPath],
      undefined,
      signal
    )
    renameSync(tmpPath, outPath)
  } finally {
    if (existsSync(metaPath)) { try { unlinkSync(metaPath) } catch {} }
    if (existsSync(tmpPath)) { try { unlinkSync(tmpPath) } catch {} }
  }
}

export async function exportVideo(
  meta: ProjectMeta,
  options: ExportOptions,
  clips: Clip[] | undefined,
  onProgress?: (p: number) => void,
  signal?: AbortSignal
): Promise<void> {
  const workDir = dirname(options.outPath)
  const W = options.width
  const H = options.height
  const fps = options.fps || meta.fps || 30
  // Throttle user-facing progress to ~15 Hz; the raw stderr stream is still
  // parsed on every frame (cheap regex) so cancellation stays responsive.
  const reportProgress = onProgress ? throttleProgress(onProgress) : undefined

  // `clips === undefined` means "no edits were ever made" → fall back to the
  // full source. An explicit empty array means the user cut everything away;
  // that must NOT silently degrade back to the full-length video, so we keep it
  // empty and fail loudly below instead of producing a misleading export.
  const effective = clips === undefined
    ? [{ id: 'all', start: 0, end: meta.duration, sourceStart: 0 }]
    : clips
  if (effective.length === 0) {
    throw new Error('剪辑后没有剩余内容，无法导出')
  }
  // Base edited duration = sum of clip lengths (no overlap). Cross-dissolves
  // compress the timeline: each of the (n-1) dissolves overlaps
  // `transitionDur` seconds, so the real output is shorter. `editedDuration`
  // below is that compressed length and is what every downstream consumer
  // targets (fades, music trim, cursor ASS, zoom resolution) — they all run on
  // the transitioned axis. The per-series time compression right below uses the
  // shared transitions module to retime every series onto this compressed axis.
  const transitionDur = clampTransitionDuration(effective, options.transitionDuration)
  const editedDuration = transitionedDuration(effective, transitionDur)
  const speed = clampSpeed(options.speed)
  const outDuration = outputDuration(editedDuration, speed)

  // Intro/outro fade durations, clamped so the two fades never overlap and
  // punch a hole through the middle of the timeline. Shared with the preview.
  const fades = clampFadeDurations(editedDuration, options.fadeIn ?? 0, options.fadeOut ?? 0)

  // Every remap* below maps source-time → base-edited-axis time. Compress those
  // times onto the transitioned axis so cursor / keypresses / subtitles /
  // masks / annotations / zoom / chapters all line up with the dissolved
  // output instead of drifting forward by (n-1)*transitionDur. When
  // transitionDur is 0 baseToTransitioned is identity and the arrays pass
  // through untouched. mouse.t / keys.t are milliseconds; everything else is
  // seconds, matching how each consumer reads them.
  const compressT = (sec: number) => baseToTransitioned(sec, effective, transitionDur)
  const mouse = remapPoints(meta.mouse, effective).map((p) => ({ ...p, t: compressT(p.t / 1000) * 1000 }))
  const keys = (options.showKeypresses ? remapKeys(meta.keys, effective) : []).map((k) => ({
    ...k,
    t: compressT(k.t / 1000) * 1000
  }))
  const subs = remapSubs(options.burnSubtitles ? meta.subtitles : [], effective).map((s) => ({
    ...s,
    start: compressT(s.start),
    end: compressT(s.end)
  }))
  const masks = remapMasks(options.masks || [], effective).map((m) => ({
    ...m,
    start: compressT(m.start),
    end: compressT(m.end)
  }))
  const annotations = remapAnnotations(options.annotations, effective).map((a) => ({
    ...a,
    start: compressT(a.start),
    end: compressT(a.end)
  }))
  const zoomKeys = remapZoomKeys(meta.zoomKeyframes, effective).map((k) => ({ ...k, t: compressT(k.t) }))
  const chapters = remapChapters(meta.chapters || [], effective).map((c) => ({
    ...c,
    start: compressT(c.start)
  }))

  let hasAudio = true
  try {
    hasAudio = (await probe(meta.videoPath)).hasAudio
  } catch {
    hasAudio = true
  }

  const args: string[] = ['-y', '-hide_banner', '-i', meta.videoPath]
  const cam = meta.cameraPath
  const pipOn = options.camera.enabled && !!cam && existsSync(cam)
  if (pipOn && cam) args.push('-i', cam)

  // Background music. `stream_loop -1` repeats a short track to fill the edited
  // duration; atrim below clamps it to exactly editedDuration so the mix stays
  // frame-aligned with the (untouched) video timeline. Index must follow the
  // optional camera input (camera is [1:v] when present).
  let musicInput = -1
  const musicPath = options.musicPath
  const musicOn = !!musicPath && existsSync(musicPath)
  if (musicOn && musicPath) {
    musicInput = pipOn ? 2 : 1
    args.push('-stream_loop', '-1', '-i', musicPath)
  }

  const graph: string[] = []

  effective.forEach((c, i) => {
    const v = `v${i}`
    const srcEnd = c.sourceStart + (c.end - c.start)
    graph.push(`[0:v]trim=start=${c.sourceStart}:end=${srcEnd},setpts=PTS-STARTPTS[${v}];`)
  })
  const vList = effective.map((_, i) => `[v${i}]`).join('')
  // Cross-dissolve (xfade) the video seams when transitions are enabled; the
  // audio seams are cross-faded (acrossfade) in lockstep so A/V stays synced
  // through every dissolve. With transitionDur === 0 we keep the original
  // hard-cut concat path byte-for-byte — no behaviour change for projects that
  // don't opt in.
  const useDissolve = transitionDur > 0 && effective.length >= 2
  const offsets = useDissolve ? dissolveOffsets(effective, transitionDur) : []
  if (useDissolve) {
    // xfade's `offset` is the instant on the accumulating first input where the
    // overlap begins — exactly the transitioned-axis window start that
    // dissolveOffsets returns. Each clip was reset to PTS-STARTPTS by the trim
    // above, so the chaining pattern is the documented xfade idiom.
    let prev = 'v0'
    for (let i = 1; i < effective.length; i++) {
      const out = i === effective.length - 1 ? 'rawv' : `vx${i}`
      graph.push(
        `[${prev}][v${i}]xfade=transition=fade:duration=${transitionDur.toFixed(6)}:offset=${offsets[i - 1].toFixed(6)}[${out}];`
      )
      prev = out
    }
  } else {
    graph.push(`${vList}concat=n=${effective.length}:v=1:a=0[rawv];`)
  }
  // Track layout (written by the recorder's mux step): track 0 is the mic when
  // present, track 1 is the system audio when present. Legacy projects recorded
  // a single mixed track → track 0, hasSystemTrack undefined → treated as mic.
  const hasMic = hasAudio && meta.hasMicTrack !== false
  const hasSys = hasAudio && meta.hasSystemTrack === true
  const micSrc = hasMic ? '0:a:0' : null
  const sysSrc = hasSys ? (hasMic ? '0:a:1' : '0:a:0') : null

  // Clip-trim + concat one audio track onto the edited timeline. Mirrors the
  // video stage (same sourceStart/sourceEnd windows, same dissolve cross-fade)
  // so each track stays glued to the picture. Returns the concatenated label.
  const concatAudioTrack = (src: string, prefix: string): string => {
    effective.forEach((c, i) => {
      const a = `${prefix}${i}`
      const srcEnd = c.sourceStart + (c.end - c.start)
      graph.push(`[${src}]atrim=start=${c.sourceStart}:end=${srcEnd},asetpts=PTS-STARTPTS[${a}];`)
    })
    if (useDissolve) {
      let prev = `${prefix}0`
      for (let i = 1; i < effective.length; i++) {
        const out = i === effective.length - 1 ? `${prefix}raw` : `${prefix}x${i}`
        graph.push(`[${prev}][${prefix}${i}]acrossfade=d=${transitionDur.toFixed(6)}:c1=tri:c2=tri[${out}];`)
        prev = out
      }
      return `${prefix}raw`
    }
    const aList = effective.map((_, i) => `[${prefix}${i}]`).join('')
    graph.push(`${aList}concat=n=${effective.length}:v=0:a=1[${prefix}raw];`)
    return `${prefix}raw`
  }

  // Build voice (mic) and system tracks independently. Denoise / loudness
  // normalisation and the per-track volume only touch the track they apply to,
  // so turning up the system sound never re-amplifies background hiss in the
  // voice track (and vice-versa). Both fold together before the music bed.
  let finalAudio: string | null = null
  if (hasMic || hasSys) {
    let micLabel: string | null = null
    if (hasMic && micSrc) {
      micLabel = concatAudioTrack(micSrc, 'm')
      if (options.audioNormalize || options.audioDenoise) {
        graph.push(...buildAudioFilterChain(micLabel, 'aud', {
          normalize: options.audioNormalize,
          denoise: options.audioDenoise
        }))
        micLabel = 'aud'
      }
      const voiceVol = options.voiceVolume ?? 1
      if (Math.abs(voiceVol - 1) > 1e-6) {
        graph.push(`[${micLabel}]volume=${voiceVol.toFixed(3)}[voice];`)
        micLabel = 'voice'
      }
    }
    let sysLabel: string | null = null
    if (hasSys && sysSrc) {
      sysLabel = concatAudioTrack(sysSrc, 's')
      const sysVol = options.systemVolume ?? 1
      if (Math.abs(sysVol - 1) > 1e-6) {
        graph.push(`[${sysLabel}]volume=${sysVol.toFixed(3)}[sysv];`)
        sysLabel = 'sysv'
      }
    }
    if (micLabel && sysLabel) {
      graph.push(`[${micLabel}][${sysLabel}]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mixvs];`)
      finalAudio = 'mixvs'
    } else {
      finalAudio = micLabel ?? sysLabel
    }
  }

  // Background music: trim/loop to exactly the edited duration, then amix it
  // under the voice track (or use it as the sole audio when there is none).
  // `normalize=0` keeps our explicit volumes instead of auto-ducking the voice.
  // When ducking is on and a voice track exists, sidechaincompress keys the
  // music off the voice so it automatically ducks while someone is speaking.
  // The voice is asplit first because a single label cannot feed both the
  // sidechain key and the amix main input in one graph.
  if (musicOn) {
    const vol = (options.musicVolume ?? 0.5).toFixed(3)
    const ducking = !!options.musicDucking && !!finalAudio
    if (ducking) {
      graph.push(`[${finalAudio}]asplit=2[voice_mix][voice_key];`)
    }
    const voiceMix = ducking ? 'voice_mix' : finalAudio
    const voiceKey = ducking ? 'voice_key' : finalAudio
    const musLabel = ducking ? 'musraw' : 'mus'
    graph.push(`[${musicInput}:a]atrim=duration=${editedDuration},asetpts=PTS-STARTPTS,volume=${vol}[${musLabel}];`)
    if (ducking) {
      graph.push(
        `[musraw][${voiceKey}]sidechaincompress=` +
          `threshold=${DUCK_THRESHOLD}:ratio=6:attack=${DUCK_ATTACK}:release=${DUCK_RELEASE}:makeup=1:knee=2[mus];`
      )
    }
    if (finalAudio) {
      graph.push(`[${voiceMix}][mus]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout];`)
      finalAudio = 'aout'
    } else {
      finalAudio = 'mus'
    }
  }

  // Whole-mix audio fade (covers voice + music together, mirroring the video
  // fade that fades the whole frame). Applied last on the final audio label.
  if (finalAudio && (fades.fadeIn > 0 || fades.fadeOut > 0)) {
    const aParts: string[] = []
    if (fades.fadeIn > 0) aParts.push(`afade=t=in:st=0:d=${fades.fadeIn}`)
    if (fades.fadeOut > 0) aParts.push(`afade=t=out:st=${(editedDuration - fades.fadeOut).toFixed(3)}:d=${fades.fadeOut}`)
    graph.push(`[${finalAudio}]${aParts.join(',')}[afin];`)
    finalAudio = 'afin'
  }

  let stage = 'rawv'

  if (options.autoZoom && mouse.length > 0) {
    const keys = resolveZoomKeyframes(zoomKeys.length ? zoomKeys : undefined, mouse, editedDuration)
    const z = buildZoompan(keys, W, H, fps)
    graph.push(`[${stage}]${z}[zoom];`)
    stage = 'zoom'
  } else {
    graph.push(`[${stage}]scale=${W}:${H},fps=${fps}[scaled];`)
    stage = 'scaled'
  }

  graph.push(maskChain(stage, 'masked', masks, W, H))
  stage = 'masked'

  if (options.motionBlur) {
    graph.push(`[${stage}]tmix=frames=3:weights='${motionBlurWeightsStr()}':scale=0[mb];`)
    stage = 'mb'
  }

  if (options.beauty.enabled && options.beauty.target === 'all') {
    graph.push(...buildBeautyGraphLines(stage, 'bmain', options.beauty, 'm', W, H))
    stage = 'bmain'
  }

  // On-screen annotations (highlight box / arrow / text callout). Rendered in
  // the WxH video-content stage — the same normalized coordinate space as the
  // masks above — so they stick to the recorded picture and ride the
  // background letterbox scale together with it. Placed here (after beauty,
  // before the canvas letterbox) so the marks stay crisp instead of getting
  // blurred by motion blur or smoothed by the all-frame beauty pass. The
  // preview draws them at the identical layer for WYSIWYG.
  if (annotations.length > 0) {
    const assContent = buildAnnotationAss(annotations, W, H)
    if (assContent) {
      const annPath = join(workDir, `annotations-${Date.now()}.ass`)
      writeFileSync(annPath, assContent, 'utf8')
      graph.push(`[${stage}]ass=filename=${quotedFilterPath(annPath)}[ann];`)
      stage = 'ann'
    }
  }

  const bg = options.background
  const bgActive = bg.enabled && bg.aspect !== 'original'
  let canvasW = W
  let canvasH = H
  if (bgActive) {
    const dims = aspectDims(bg.aspect, Math.max(W, H))
    canvasW = dims.w || W
    canvasH = dims.h || H
    const fg = 'fg'
    if (bg.blurFill) {
      graph.push(`[${stage}]split[cbg][cfg];`)
      graph.push(
        `[cbg]scale=${canvasW}:${canvasH}:force_original_aspect_ratio=increase,crop=${canvasW}:${canvasH},boxblur=30[bgblur];`
      )
      graph.push(`[cfg]scale=${canvasW}:${canvasH}:force_original_aspect_ratio=decrease[${fg}];`)
      graph.push(`[bgblur][${fg}]overlay=x=(W-w)/2:y=(H-h)/2:shortest=1[canv];`)
    } else {
      graph.push(`${gradientBgFilter(bg.color1, bg.color2, canvasW, canvasH)}[bgc];`)
      graph.push(`[${stage}]scale=${canvasW}:${canvasH}:force_original_aspect_ratio=decrease[${fg}];`)
      graph.push(`[bgc][${fg}]overlay=x=(W-w)/2:y=(H-h)/2:shortest=1[canv];`)
    }
    stage = 'canv'
  } else {
    canvasW = W
    canvasH = H
  }

  if (pipOn) {
    const pipH = Math.round(canvasH * options.camera.size)
    const pipW = Math.round(pipH)
    graph.push(`[1:v]scale=${pipW}:${pipH}:force_original_aspect_ratio=increase,crop=${pipW}:${pipH}:exact=1[cam_s];`)
    if (options.beauty.enabled) {
      graph.push(...buildBeautyGraphLines('cam_s', 'cam_b', options.beauty, 'c', pipW, pipH))
      graph.push(`[cam_b]${pipAlpha(options.camera.shape)}[cam];`)
    } else {
      graph.push(`[cam_s]${pipAlpha(options.camera.shape)}[cam];`)
    }
    const pos = options.camera.position
    const margin = Math.round((options.camera.margin / 1080) * canvasH)
    let ox: string
    let oy: string
    if (pos === 'tl') { ox = String(margin); oy = String(margin) }
    else if (pos === 'tr') { ox = `W-w-${margin}`; oy = String(margin) }
    else if (pos === 'bl') { ox = String(margin); oy = `H-h-${margin}` }
    else { ox = `W-w-${margin}`; oy = `H-h-${margin}` }
    graph.push(`[${stage}][cam]overlay=x=${ox}:y=${oy}[pip];`)
    stage = 'pip'
  }

  const customCursor = options.customCursor ?? false
  const cursorSpotlight = options.cursorSpotlight ?? true
  const cursorTrail = options.cursorTrail ?? true
  if ((options.cursorEffects || customCursor || cursorSpotlight || cursorTrail) && mouse.length > 0) {
    const assPath = buildCursorAss(mouse, canvasW, canvasH, workDir, customCursor, cursorSpotlight, cursorTrail, editedDuration, options.fps)
    if (assPath) {
      graph.push(`[${stage}]ass=filename=${quotedFilterPath(assPath)}[cur];`)
      stage = 'cur'
    }
  }

  if (subs.length > 0) {
    const srtPath = join(workDir, `subs-${Date.now()}.srt`)
    writeFileSync(srtPath, srtFromSubtitles(subs), 'utf8')
    const ss = meta.subtitleStyle || defaultSubtitleStyle()
    const scale = canvasH / 1080
    const scaled: typeof ss = {
      ...ss,
      fontSize: Math.max(1, Math.round(ss.fontSize * scale)),
      marginV: Math.max(0, Math.round(ss.marginV * scale)),
      outlineWidth: Math.max(0, Math.round(ss.outlineWidth * scale))
    }
    const forceStyle = buildSubtitleForceStyle(scaled)
    graph.push(
      `[${stage}]subtitles=filename=${quotedFilterPath(srtPath)}:force_style='${forceStyle}':fontsdir=${quotedFilterPath(macFontDir())}[out];`
    )
    stage = 'out'
  }

  if (keys.length > 0) {
    const kpPath = join(workDir, `keys-${Date.now()}.ass`)
    writeFileSync(kpPath, buildKeypressAssLines(keys, canvasW, canvasH).join('\n'), 'utf8')
    graph.push(`[${stage}]ass=filename=${quotedFilterPath(kpPath)}[kp];`)
    stage = 'kp'
  }

  // Whole-frame video fade (covers everything composited so far: video, PiP,
  // cursor, subtitles, keypresses) so it matches the whole-mix audio fade.
  if (fades.fadeIn > 0 || fades.fadeOut > 0) {
    const vParts: string[] = []
    if (fades.fadeIn > 0) vParts.push(`fade=t=in:st=0:d=${fades.fadeIn}`)
    if (fades.fadeOut > 0) vParts.push(`fade=t=out:st=${(editedDuration - fades.fadeOut).toFixed(3)}:d=${fades.fadeOut}`)
    graph.push(`[${stage}]${vParts.join(',')}[faded];`)
    stage = 'faded'
  }

  // Playback speed is applied LAST, after every effect is baked into the frame
  // and every track is mixed. Stretching the whole timeline uniformly here is
  // exactly what the preview does with <video>.playbackRate, so the on-screen
  // preview stays WYSIWYG with the export: zoom, cursor, subtitles and fades
  // all move faster/slower together instead of drifting apart.
  if (Math.abs(speed - 1) > 1e-9) {
    graph.push(`[${stage}]${speedVideoFilter(speed)}[vspd];`)
    stage = 'vspd'
    if (finalAudio) {
      const af = speedAudioFilters(speed)
      if (af) {
        graph.push(`[${finalAudio}]${af}[aspd];`)
        finalAudio = 'aspd'
      }
    }
  }

  args.push('-filter_complex', graph.join(''))
  args.push('-map', `[${stage}]`)
  if (finalAudio) args.push('-map', `[${finalAudio}]`)

  const candidates = await selectEncoders(options.hardwareEncode)
  let lastErr: unknown
  for (const enc of candidates) {
    if (signal?.aborted) throw new ExportAbortedError()
    const outArgs = [...args, '-c:v', enc.codec, ...enc.args, '-pix_fmt', 'yuv420p']
    if (finalAudio) outArgs.push('-c:a', 'aac', '-b:a', '192k')
    outArgs.push('-movflags', '+faststart', '-r', String(fps), options.outPath)
    try {
      await run(
        outArgs,
        (line) => {
          const m = line.match(/time=\s*(\d+):(\d+):(\d+\.\d+)/)
          if (m) {
            const cur = +m[1] * 3600 + +m[2] * 60 + parseFloat(m[3])
            if (outDuration > 0) reportProgress?.(Math.min(0.98, cur / outDuration))
          }
        },
        signal
      )
      onProgress?.(1)
      if (chapters.length > 0) {
        try {
          // Chapters live on the edited timeline; rescale them onto the
          // speed-stretched output timeline so markers stay glued to content.
          const scale = 1 / speed
          const scaled = chapters.map((c) => ({ ...c, start: c.start * scale }))
          await injectChapters(options.outPath, scaled, outDuration, signal)
        } catch {
        }
      }
      return
    } catch (e) {
      if (isExportAborted(e)) {
        // ffmpeg was killed mid-write; drop the partial file so the user is not
        // left with an unplayable truncated video.
        try {
          if (existsSync(options.outPath)) unlinkSync(options.outPath)
        } catch {
          /* best-effort cleanup */
        }
        throw e
      }
      lastErr = e
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
}

export interface GifOptions {
  fps?: number
  width?: number
}

// GIF export reuses the exact same filter graph as MP4 export by rendering to a
// temporary MP4 first, then converting to an optimized palette GIF. This keeps
// every effect (zoom, cursor, masks, background, subtitles, ...) identical
// between the MP4 and GIF outputs.
export async function exportGif(
  meta: ProjectMeta,
  options: ExportOptions,
  clips: Clip[] | undefined,
  gifOptions: GifOptions,
  onProgress?: (p: number) => void,
  signal?: AbortSignal
): Promise<void> {
  const tmpMp4 = join(dirname(options.outPath), `gif-src-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.mp4`)
  const reportProgress = onProgress ? throttleProgress(onProgress) : undefined
  try {
    await exportVideo(
      meta,
      { ...options, outPath: tmpMp4, hardwareEncode: false },
      clips,
      (p) => onProgress?.(p * 0.75),
      signal
    )

    const fps = Math.max(1, Math.min(30, gifOptions.fps ?? 15))
    const w = gifOptions.width ?? Math.min(960, options.width)
    const vf = `fps=${fps},scale=${w}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=256[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5`
    await run(
      ['-y', '-i', tmpMp4, '-vf', vf, '-loop', '0', options.outPath],
      (line) => {
        const m = line.match(/time=\s*(\d+):(\d+):(\d+\.\d+)/)
        if (m) {
          const cur = +m[1] * 3600 + +m[2] * 60 + parseFloat(m[3])
          const total = (clips ?? [{ end: meta.duration, start: 0 }]).reduce((s, c) => s + (c.end - c.start), 0)
          if (total > 0) reportProgress?.(0.75 + Math.min(0.24, (cur / total) * 0.24))
        }
      },
      signal
    )
    onProgress?.(1)
  } finally {
    if (existsSync(tmpMp4)) {
      try {
        unlinkSync(tmpMp4)
      } catch {
        /* ignore */
      }
    }
  }
}