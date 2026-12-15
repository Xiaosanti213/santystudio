import { spawn } from 'child_process'
import { path as ffmpegStaticPath } from 'ffmpeg-static'
import { existsSync, writeFileSync } from 'fs'
import { join, dirname } from 'path'
import type { Clip, ExportOptions, MousePoint, ProjectMeta, SubtitleSegment } from '../shared/types'

function resolveFfmpeg(): string {
  const p = (ffmpegStaticPath as unknown as string) || ''
  if (p && existsSync(p)) return p
  return 'ffmpeg'
}

function run(args: string[], onProgress?: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const bin = resolveFfmpeg()
    const proc = spawn(bin, args, { windowsHide: true })
    let err = ''
    proc.stderr.on('data', (d) => {
      const line = d.toString()
      err += line
      if (onProgress) onProgress(line)
    })
    proc.stdout.on('data', () => {})
    proc.on('error', reject)
    proc.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`ffmpeg exited ${code}: ${err.slice(-1200)}`))
    })
  })
}

export interface VideoInfo {
  duration: number
  width: number
  height: number
  fps: number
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
      resolve({ duration, width, height, fps })
    })
  })
}

export async function transcodeToMp4(input: string, output: string): Promise<void> {
  await run([
    '-y',
    '-i',
    input,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    output
  ])
}

export async function cutClip(
  input: string,
  start: number,
  end: number,
  output: string
): Promise<void> {
  await run([
    '-y',
    '-ss',
    String(start),
    '-to',
    String(end),
    '-i',
    input,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    output
  ])
}

export async function concatFiles(list: string[], output: string): Promise<void> {
  const listPath = join(dirname(output), `concat-${Date.now()}.txt`)
  writeFileSync(listPath, list.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'))
  await run([
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    listPath,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    output
  ])
}

interface ZoomSegment {
  start: number
  end: number
  cx: number
  cy: number
}

export function buildZoomSegments(
  mouse: MousePoint[],
  duration: number,
  winMs = 4000
): ZoomSegment[] {
  const segs: ZoomSegment[] = []
  const windows = Math.max(1, Math.ceil((duration * 1000) / winMs))
  for (let i = 0; i < windows; i++) {
    const start = i * winMs
    const end = Math.min((i + 1) * winMs, duration * 1000)
    const pts = mouse.filter((p) => p.t >= start && p.t < end)
    let cx = 0.5
    let cy = 0.5
    if (pts.length) {
      const clicks = pts.filter((p) => p.click)
      const src = clicks.length ? clicks : pts
      cx = src.reduce((s, p) => s + p.x, 0) / src.length
      cy = src.reduce((s, p) => s + p.y, 0) / src.length
    }
    segs.push({ start: start / 1000, end: end / 1000, cx, cy })
  }
  return segs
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
  return subs
    .map((sub, i) => `${i + 1}\n${fmt(sub.start)} --> ${fmt(sub.end)}\n${sub.text}\n`)
    .join('\n')
}

function macFont(): string {
  if (process.platform === 'darwin') {
    return '/System/Library/Fonts/PingFang.ttc'
  }
  if (process.platform === 'win32') {
    return 'C\\:/Windows/Fonts/msyh.ttc'
  }
  return '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
}

export async function exportVideo(
  meta: ProjectMeta,
  options: ExportOptions,
  clips: Clip[],
  onProgress?: (p: number) => void
): Promise<void> {
  const outPath = options.outPath
  const workDir = dirname(outPath)
  const segFiles: string[] = []
  const zoomSegs = options.autoZoom
    ? buildZoomSegments(meta.mouse, meta.duration)
    : [{ start: 0, end: meta.duration, cx: 0.5, cy: 0.5 }]

  const effectiveClips = clips.length ? clips : [{ id: 'all', start: 0, end: meta.duration, sourceStart: 0 }]

  for (let i = 0; i < effectiveClips.length; i++) {
    const clip = effectiveClips[i]
    const segOut = join(workDir, `seg-${i}.mp4`)
    const zs = zoomSegs.find((z) => clip.sourceStart >= z.start && clip.sourceStart < z.end) || zoomSegs[0]
    const W = options.width
    const H = options.height
    const scale = 1.18
    const cw = Math.floor(W / scale)
    const ch = Math.floor(H / scale)
    let cx = zs.cx
    let cy = zs.cy
    if (cx > 1) cx = cx / meta.width
    if (cy > 1) cy = cy / meta.height
    const cropX = Math.max(0, Math.min(W - cw, Math.floor(cx * W - cw / 2)))
    const cropY = Math.max(0, Math.min(H - ch, Math.floor(cy * H - ch / 2)))
    const vf = options.autoZoom
      ? `crop=${cw}:${ch}:${cropX}:${cropY},scale=${W}:${H},fps=${options.fps}`
      : `scale=${W}:${H},fps=${options.fps}`
    await run([
      '-y',
      '-ss',
      String(clip.sourceStart),
      '-to',
      String(clip.sourceStart + (clip.end - clip.start)),
      '-i',
      meta.videoPath,
      '-vf',
      vf,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-an',
      segOut
    ])
    segFiles.push(segOut)
    onProgress?.((i + 1) / effectiveClips.length / 2)
  }

  const concatPath = join(workDir, `concat-${Date.now()}.mp4`)
  await concatFiles(segFiles, concatPath)

  const srtPath = join(workDir, `subs-${Date.now()}.srt`)
  writeFileSync(srtPath, srtFromSubtitles(meta.subtitles), 'utf8')

  const finalArgs = ['-y', '-i', concatPath]
  if (options.burnSubtitles && meta.subtitles.length) {
    finalArgs.push(
      '-vf',
      `subtitles=${srtPath.replace(/\\/g, '/').replace(/:/g, '\\:')}:force_style='FontName=PingFang SC,FontSize=22,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=0,MarginV=40':fontsdir=${dirname(macFont())}`
    )
  }
  finalArgs.push(
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    outPath
  )
  await run(finalArgs)
  onProgress?.(1)
}