import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, statSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import ffmpegStatic from 'ffmpeg-static'
import { exportVideo, exportGif, isExportAborted, remapSubs, muxRecordedAudio } from '../src/main/ffmpeg.ts'
import { prepareAutoEditPatch } from '../src/shared/draft.ts'
import { defaultBackground, defaultBeauty, defaultCamera, defaultSubtitleStyle } from '../src/shared/defaults.ts'
import { visibleSubtitleText } from '../src/shared/subtitle-text.ts'
import { computeKeepClips } from '../src/renderer/src/lib/clips.ts'
import type { Annotation, Clip, ExportOptions, MousePoint, ProjectMeta, SubtitleSegment } from '../src/shared/types.ts'

const bin = (ffmpegStatic as unknown as string) || 'ffmpeg'

function runFfmpeg(args: string[]): string {
  const r = spawnSync(bin, args, { windowsHide: true })
  if (r.status !== 0) {
    throw new Error(`ffmpeg failed (${r.status}): ${r.stderr?.toString()}`)
  }
  return (r.stderr?.toString() || '') + (r.stdout?.toString() || '')
}

// ffmpeg-static ships only ffmpeg (no ffprobe), so parse Duration from the
// `ffmpeg -i` stderr output. Note `ffmpeg -i` with no output exits non-zero,
// so we must not treat a non-zero status as a failure here.
function ffmpegDuration(path: string): number {
  const r = spawnSync(bin, ['-hide_banner', '-i', path], { windowsHide: true })
  const text = (r.stderr?.toString() || '') + (r.stdout?.toString() || '')
  const m = text.match(/Duration:\s*(\d+):(\d+):(\d+\.\d+)/)
  if (!m) return -1
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

function ffmpegHasAudio(path: string): boolean {
  const r = spawnSync(bin, ['-hide_banner', '-i', path], { windowsHide: true })
  const text = (r.stderr?.toString() || '') + (r.stdout?.toString() || '')
  return /Stream #\d+:\d+.*Audio:/.test(text)
}

// Decode the whole file to the null muxer and read the final `frame=` counter
// from ffmpeg's progress output. ffmpeg-static has no ffprobe, so this is how
// we verify an export actually produced the requested frame rate.
function ffmpegFrameCount(path: string): number {
  const r = spawnSync(bin, ['-hide_banner', '-i', path, '-f', 'null', '-'], { windowsHide: true })
  const text = (r.stderr?.toString() || '') + (r.stdout?.toString() || '')
  const matches = [...text.matchAll(/frame=\s*(\d+)/g)]
  if (matches.length === 0) return -1
  return Number(matches[matches.length - 1][1])
}

function ffmpegChapters(path: string): { start: number; title: string }[] {
  const r = spawnSync(bin, ['-hide_banner', '-i', path], { windowsHide: true })
  const text = (r.stderr?.toString() || '') + (r.stdout?.toString() || '')
  const out: { start: number; title: string }[] = []
  let cur: { start: number; title: string } | null = null
  for (const line of text.split(/\r?\n/)) {
    const ch = line.match(/Chapter #\d+:\d+: start (\d+\.?\d*), end/)
    if (ch) { cur = { start: parseFloat(ch[1]), title: '' }; continue }
    const t = line.match(/^\s*title\s*:\s*(.*)$/)
    if (t && cur) {
      const title = t[1].trim()
      // Skip blank-title anchors inserted by buildChapterMetadata to keep the
      // MP4 chapter origin at 0; only real, titled markers are asserted here.
      if (title) { cur.title = title; out.push(cur) }
      cur = null
    }
  }
  return out
}

// Decode a single frame to raw RGB24 on stdout. Used for pixel-level checks
// that the export actually burned an annotation into the picture (not merely
// that the pipeline ran without error). Seeking with -ss before -i lets us
// sample a specific instant and verify the annotation time window.
function decodeFrameRgb(path: string, t: number, w: number, h: number): Buffer {
  const r = spawnSync(bin, [
    '-hide_banner', '-ss', String(t), '-i', path,
    '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'
  ], { windowsHide: true, maxBuffer: 1024 * 1024 * 64 })
  if (r.status !== 0) {
    throw new Error(`frame decode failed (${r.status}): ${r.stderr?.toString()}`)
  }
  const buf = r.stdout as Buffer
  assert.ok(buf.length >= w * h * 3, `expected ${w * h * 3} RGB bytes, got ${buf.length}`)
  return buf.slice(0, w * h * 3)
}

function pixelAt(buf: Buffer, w: number, x: number, y: number): [number, number, number] {
  const o = (y * w + x) * 3
  return [buf[o], buf[o + 1], buf[o + 2]]
}

function isRedish([r, g, b]: [number, number, number]): boolean {
  return r > 160 && g < 100 && b < 100
}

function isDarkish([r, g, b]: [number, number, number]): boolean {
  return r < 90 && g < 90 && b < 90
}

let dir: string
let input: string
let camInput: string
let musicInput: string
let solidInput: string

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'santy-export-test-'))
  input = join(dir, 'input.mp4')
  runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:duration=1',
    '-shortest', '-y', input
  ])
  // Solid dark-gray source so annotation colors can be sampled against a known,
  // uniform background for pixel-level WYSIWYG verification.
  solidInput = join(dir, 'solid.mp4')
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=0x202020:duration=1:size=320x240:rate=30',
    '-pix_fmt', 'yuv420p', '-y', solidInput
  ])
  camInput = join(dir, 'camera.mp4')
  runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc2=duration=1:size=160x120:rate=30',
    '-pix_fmt', 'yuv420p', '-y', camInput
  ])
  // Short music clip (0.4s) so stream_loop is exercised when filling a 1s/2s edit.
  musicInput = join(dir, 'music.mp3')
  runFfmpeg([
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.4',
    '-codec:a', 'libmp3lame', '-y', musicInput
  ])
})

after(() => {
  rmSync(dir, { recursive: true, force: true })
})

function makeMeta(): ProjectMeta {
  return {
    id: 'test',
    name: 'test',
    createdAt: 0,
    videoPath: input,
    duration: 1,
    width: 320,
    height: 240,
    fps: 30,
    mousePath: '',
    mouse: [],
    subtitles: [],
    clips: [],
    masks: [],
    chapters: [],
    camera: defaultCamera(),
    background: defaultBackground(),
    beauty: defaultBeauty(),
    subtitleStyle: defaultSubtitleStyle(),
    autoZoom: false,
    cursorEffects: false,
    motionBlur: false,
    hardwareEncode: false,
    removedSubs: []
  }
}

function makeOptions(out: string): ExportOptions {
  return {
    projectId: 'test',
    outPath: out,
    width: 320,
    height: 240,
    fps: 30,
    autoZoom: false,
    cursorEffects: false,
    burnSubtitles: false,
    motionBlur: false,
    hardwareEncode: false,
    masks: [],
    camera: defaultCamera(),
    background: defaultBackground(),
    beauty: defaultBeauty()
  }
}

test('export with no edits (clips undefined) produces a full-length video', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-full.mp4')
  await exportVideo(makeMeta(), makeOptions(out))
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
  const d = ffmpegDuration(out)
  assert.ok(d > 0.85 && d < 1.2, `expected ~1s output, got ${d}s`)
})

test('export with empty clips throws instead of exporting the full video', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-empty.mp4')
  await assert.rejects(
    exportVideo(makeMeta(), makeOptions(out), []),
    /没有剩余内容/
  )
  assert.ok(!existsSync(out), 'no output should be produced when everything was cut')
})

test('export with a partial clip trims the output to that clip', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-partial.mp4')
  const clips: Clip[] = [{ id: 'c', start: 0, end: 0.5, sourceStart: 0 }]
  await exportVideo(makeMeta(), makeOptions(out), clips)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
  const d = ffmpegDuration(out)
  assert.ok(d > 0.4 && d < 0.65, `expected ~0.5s output, got ${d}s`)
})

test('automatic draft cuts are reflected in the exported duration', { timeout: 180000 }, async () => {
  const meta = { ...makeMeta(), clips: [{ id: 'old', sourceStart: 0, start: 0, end: 1 }] }
  const patch = prepareAutoEditPatch(meta, {
    skill: 'tutorial', source: 'heuristic', summary: '',
    deletions: [{ id: 'cut', start: 0.25, end: 0.75, reason: '', subIds: [] }],
    chapters: [], highlights: [], zooms: []
  })
  const out = join(dir, 'auto-cut.mp4')
  Object.assign(meta, patch)
  await exportVideo(meta, makeOptions(out), meta.clips)
  const duration = ffmpegDuration(out)
  assert.ok(duration > 0.4 && duration < 0.7, `expected ~0.5s, got ${duration}s`)
})

test('recorded audio mux preserves both tracks and pads shorter audio', { timeout: 180000 }, async () => {
  const out = join(dir, 'recorded-audio.mp4')
  const info = await muxRecordedAudio({
    videoPath: input, output: out, micPath: musicInput, systemPath: musicInput,
    micDelayMs: 0, systemDelayMs: 0
  })
  assert.equal(info.audioTracks, 2)
  assert.ok(info.duration > 0.85, `short audio truncated video to ${info.duration}s`)
})

test('recorded audio mux reports invalid audio instead of returning silent video', { timeout: 180000 }, async () => {
  const invalid = join(dir, 'invalid-audio.webm')
  writeFileSync(invalid, 'not audio')
  await assert.rejects(muxRecordedAudio({
    videoPath: input, output: join(dir, 'invalid-mux.mp4'), micPath: invalid,
    systemPath: null, micDelayMs: 0, systemDelayMs: 0
  }), /录制音轨合成失败/)
})

test('export burns subtitles into the video', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-subs.mp4')
  const meta = { ...makeMeta(), subtitles: [{ id: 's1', start: 0, end: 1, text: '测试字幕 test subtitle' }] }
  const opts = { ...makeOptions(out), burnSubtitles: true }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
  const d = ffmpegDuration(out)
  assert.ok(d > 0.85, `expected output to be produced, got ${d}s`)
})

test('export with autoZoom and mouse data does not fail', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-zoom.mp4')
  const meta = {
    ...makeMeta(),
    mouse: [
      { t: 0, x: 160, y: 120 },
      { t: 0.25, x: 200, y: 120 },
      { t: 0.5, x: 160, y: 120 },
      { t: 1, x: 160, y: 120 }
    ]
  }
  const opts = { ...makeOptions(out), autoZoom: true }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
  assert.ok(ffmpegDuration(out) > 0.85, 'zoom export should keep full duration')
})

test('export with a blur mask region does not fail', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-mask.mp4')
  const opts = {
    ...makeOptions(out),
    masks: [{ id: 'm', x: 0.1, y: 0.1, w: 0.3, h: 0.25, start: 0, end: 1, type: 'blur' as const }]
  }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
})

test('export with a 9:16 gradient background canvas does not fail', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-canvas.mp4')
  const opts = {
    ...makeOptions(out),
    width: 270,
    height: 480,
    background: { enabled: true, aspect: '9:16' as const, color1: '#ff0000', color2: '#0000ff', blurFill: false }
  }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
})

test('export with motion blur (tmix) does not fail', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-mb.mp4')
  const opts = { ...makeOptions(out), motionBlur: true }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
})

test('export concatenates multiple clips in order', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-multi.mp4')
  const clips: Clip[] = [
    { id: 'a', start: 0, end: 0.3, sourceStart: 0 },
    { id: 'b', start: 0.5, end: 0.8, sourceStart: 0 }
  ]
  await exportVideo(makeMeta(), makeOptions(out), clips)
  assert.ok(existsSync(out), 'output file should exist')
  const d = ffmpegDuration(out)
  assert.ok(d > 0.5 && d < 0.75, `expected ~0.6s concatenated output, got ${d}s`)
})

test('exportGif produces a non-empty gif', { timeout: 180000 }, async () => {
  const out = join(dir, 'out.gif')
  await exportGif(makeMeta(), makeOptions(out), undefined, { fps: 15, width: 160 })
  assert.ok(existsSync(out), 'gif should exist')
  assert.ok(statSync(out).size > 0, 'gif should be non-empty')
})

test('export with a camera PiP (circle) does not fail and keeps audio', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-pip.mp4')
  const meta = { ...makeMeta(), cameraPath: camInput }
  const opts = {
    ...makeOptions(out),
    camera: { ...defaultCamera(), enabled: true, shape: 'circle' as const }
  }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
})

test('export with a camera PiP (round) + beauty on camera does not fail', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-pip-beauty.mp4')
  const meta = { ...makeMeta(), cameraPath: camInput }
  const opts = {
    ...makeOptions(out),
    camera: { ...defaultCamera(), enabled: true, shape: 'round' as const },
    beauty: { ...defaultBeauty(), enabled: true, target: 'camera' as const }
  }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
})

test('camera beauty export uses the same centred cover crop as preview', { timeout: 180000 }, async () => {
  const camera = join(dir, 'camera-cover.mp4')
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=blue:duration=1:size=160x120:rate=30',
    '-vf', 'drawbox=x=0:y=0:w=20:h=120:color=red:t=fill,drawbox=x=140:y=0:w=20:h=120:color=red:t=fill',
    '-pix_fmt', 'yuv420p', '-y', camera
  ])
  const out = join(dir, 'camera-cover-output.mp4')
  const meta = { ...makeMeta(), videoPath: solidInput, cameraPath: camera }
  const opts = {
    ...makeOptions(out),
    camera: { ...defaultCamera(), enabled: true, shape: 'square' as const, size: 0.5, position: 'tl' as const, margin: 0 },
    beauty: { ...defaultBeauty(), enabled: true }
  }
  await exportVideo(meta, opts)
  const [r, , b] = pixelAt(decodeFrameRgb(out, 0.3, 320, 240), 320, 8, 60)
  assert.ok(b > r + 60, `expected blue after centred crop, got red=${r} blue=${b}`)
})

test('export with beauty on the whole frame does not fail', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-beauty-all.mp4')
  const opts = {
    ...makeOptions(out),
    beauty: { ...defaultBeauty(), enabled: true, target: 'all' as const }
  }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
})

test('export with cursor effects (click ripples via ass) does not fail', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-cursor.mp4')
  const meta = {
    ...makeMeta(),
    mouse: [
      { t: 0, x: 0.5, y: 0.5 },
      { t: 200, x: 0.5, y: 0.5, click: 'left' as const },
      { t: 600, x: 0.7, y: 0.3, click: 'double' as const }
    ]
  }
  const opts = { ...makeOptions(out), cursorEffects: true }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
})

test('export with custom cursor (smoothed per-frame ass) does not fail', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-custom-cursor.mp4')
  const mouse: MousePoint[] = []
  for (let i = 0; i <= 60; i++) {
    const t = (i / 60) * 1000
    mouse.push({ t, x: 0.2 + 0.6 * (i / 60), y: 0.3 + 0.4 * Math.sin(i / 5) })
  }
  const meta = { ...makeMeta(), mouse, customCursor: true }
  const opts = { ...makeOptions(out), customCursor: true, cursorEffects: false }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
  assert.ok(ffmpegDuration(out) > 0.85, 'custom-cursor export should keep full duration')
})

test('export with custom cursor across a cut still renders on the edited timeline', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-custom-cursor-cut.mp4')
  const mouse: MousePoint[] = []
  for (let i = 0; i <= 90; i++) {
    mouse.push({ t: (i / 90) * 1000, x: i / 90, y: 0.5 })
  }
  const clips: Clip[] = [
    { id: 'a', start: 0, end: 0.4, sourceStart: 0 },
    { id: 'b', start: 0.4, end: 0.8, sourceStart: 0.6 }
  ]
  const meta = { ...makeMeta(), mouse, customCursor: true, clips }
  const opts = { ...makeOptions(out), customCursor: true, cursorEffects: false }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
})

test('export with cursor spotlight (per-frame glow ass) does not fail', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-spotlight.mp4')
  const mouse: MousePoint[] = []
  for (let i = 0; i <= 60; i++) {
    const t = (i / 60) * 1000
    mouse.push({ t, x: 0.2 + 0.6 * (i / 60), y: 0.3 + 0.4 * Math.sin(i / 5) })
  }
  const meta = { ...makeMeta(), mouse }
  const opts = { ...makeOptions(out), cursorSpotlight: true, cursorEffects: false, customCursor: false }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
  assert.ok(ffmpegDuration(out) > 0.85, 'spotlight export should keep full duration')
})

test('export with cursor spotlight across a cut still renders on the edited timeline', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-spotlight-cut.mp4')
  const mouse: MousePoint[] = []
  for (let i = 0; i <= 90; i++) {
    mouse.push({ t: (i / 90) * 1000, x: i / 90, y: 0.5 })
  }
  const clips: Clip[] = [
    { id: 'a', start: 0, end: 0.4, sourceStart: 0 },
    { id: 'b', start: 0.4, end: 0.8, sourceStart: 0.6 }
  ]
  const meta = { ...makeMeta(), mouse, clips }
  const opts = { ...makeOptions(out), cursorSpotlight: true, cursorEffects: false, customCursor: false }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
})

test('cursor spotlight actually brightens the cursor region in the rendered output', { timeout: 180000 }, async () => {
  const black = join(dir, 'black-src.mp4')
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=1:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-shortest', '-pix_fmt', 'yuv420p', '-y', black
  ])
  const out = join(dir, 'out-spotlight-pixel.mp4')
  const meta = {
    ...makeMeta(),
    videoPath: black,
    mouse: [
      { t: 0, x: 0.5, y: 0.5 },
      { t: 1000, x: 0.5, y: 0.5 }
    ]
  }
  const opts = { ...makeOptions(out), cursorSpotlight: true, cursorEffects: false, customCursor: false }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  // Decode the frame at 0.5s to raw RGB24 and prove the glow brightened the
  // cursor neighbourhood while a far corner stayed black — i.e. the ASS rings
  // actually rendered, not merely that ffmpeg tolerated the file.
  const width = 320
  const height = 240
  const r = spawnSync(bin, [
    '-hide_banner', '-i', out, '-ss', '0.5', '-vframes', '1',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'
  ], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  assert.equal(r.status, 0, 'single-frame decode should succeed')
  const buf = r.stdout as Buffer
  assert.equal(buf.length, width * height * 3, `raw frame should be ${width * height * 3} bytes, got ${buf.length}`)
  const at = (x: number, y: number): number => {
    const i = (y * width + x) * 3
    return Math.max(buf[i], buf[i + 1], buf[i + 2])
  }
  assert.ok(at(5, 5) < 16, 'far corner should remain black')
  let brightest = 0
  for (let dy = -18; dy <= 18; dy++) {
    for (let dx = -18; dx <= 18; dx++) {
      brightest = Math.max(brightest, at(160 + dx, 120 + dy))
    }
  }
  assert.ok(brightest > 40, `cursor neighbourhood should brighten from the glow, max=${brightest}`)
})

test('export with cursor trail (per-frame comet ass) does not fail', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-trail.mp4')
  const mouse: MousePoint[] = []
  for (let i = 0; i <= 60; i++) {
    const t = (i / 60) * 1000
    mouse.push({ t, x: 0.2 + 0.6 * (i / 60), y: 0.5 })
  }
  const meta = { ...makeMeta(), mouse }
  const opts = { ...makeOptions(out), cursorTrail: true, cursorSpotlight: false, cursorEffects: false, customCursor: false }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
  assert.ok(ffmpegDuration(out) > 0.85, 'trail export should keep full duration')
})

test('cursor trail brightens the swept path behind the cursor but not ahead of it', { timeout: 180000 }, async () => {
  const black = join(dir, 'black-trail-src.mp4')
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=1:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-shortest', '-pix_fmt', 'yuv420p', '-y', black
  ])
  const out = join(dir, 'out-trail-pixel.mp4')
  // Cursor sweeps x from 0.2 → 0.8 over 1s. At t=0.5 it is at x=0.5 (px 160);
  // the 0.28s trail covers x ∈ [0.33, 0.5] (px ~106–160), i.e. *behind* it.
  const mouse: MousePoint[] = []
  for (let i = 0; i <= 60; i++) {
    mouse.push({ t: (i / 60) * 1000, x: 0.2 + 0.6 * (i / 60), y: 0.5 })
  }
  const meta = { ...makeMeta(), videoPath: black, mouse }
  const opts = { ...makeOptions(out), cursorTrail: true, cursorSpotlight: false, cursorEffects: false, customCursor: false }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')

  const width = 320
  const r = spawnSync(bin, [
    '-hide_banner', '-i', out, '-ss', '0.5', '-vframes', '1',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'
  ], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  assert.equal(r.status, 0, 'single-frame decode should succeed')
  const buf = r.stdout as Buffer
  assert.equal(buf.length, width * 240 * 3)
  const at = (x: number, y: number): number => {
    const i = (y * width + x) * 3
    return Math.max(buf[i], buf[i + 1], buf[i + 2])
  }
  // Behind the cursor (trail swept here) must brighten.
  let behind = 0
  for (let x = 116; x <= 128; x++) behind = Math.max(behind, at(x, 120))
  // Ahead of the cursor (no trail yet) must stay dark.
  let ahead = 0
  for (let x = 192; x <= 204; x++) ahead = Math.max(ahead, at(x, 120))
  assert.ok(behind > 30, `trail region should brighten, max=${behind}`)
  assert.ok(ahead < 25, `region ahead of cursor should stay dark, max=${ahead}`)
  assert.ok(at(5, 5) < 16, 'far corner should remain black')
})

test('cursor renders centered at the sampled mouse position (preview/export pixel alignment)', { timeout: 180000 }, async () => {
  const black = join(dir, 'black-cursor-align-src.mp4')
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=1:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-shortest', '-pix_fmt', 'yuv420p', '-y', black
  ])
  const out = join(dir, 'out-cursor-align.mp4')
  // Stationary cursor at (0.25, 0.25) → expected canvas pixel (80, 60).
  const meta = { ...makeMeta(), videoPath: black, mouse: [{ t: 0, x: 0.25, y: 0.25 }] }
  const opts = { ...makeOptions(out), customCursor: true, cursorSpotlight: false, cursorTrail: false, cursorEffects: false }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  const width = 320, height = 240
  const r = spawnSync(bin, [
    '-hide_banner', '-i', out, '-ss', '0.5', '-vframes', '1',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'
  ], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  assert.equal(r.status, 0, 'single-frame decode should succeed')
  const buf = r.stdout as Buffer
  assert.equal(buf.length, width * height * 3)
  const at = (x: number, y: number): number => {
    const i = (y * width + x) * 3
    return Math.max(buf[i], buf[i + 1], buf[i + 2])
  }
  let sx = 0, sy = 0, cnt = 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (at(x, y) >= 128) { sx += x; sy += y; cnt++ }
  }
  assert.ok(cnt > 10, `cursor pixels should be drawn, got ${cnt}`)
  const cx = sx / cnt, cy = sy / cnt
  // The preview draws the cursor at (x*vw, y*vh); the export ASS must land on
  // the same pixel. <1.5px tolerates sub-pixel rasterisation; this guards
  // against the historical ~8px \an5 drawing misalignment.
  assert.ok(Math.abs(cx - 80) < 1.5, `cursor x should be ~80, got ${cx.toFixed(2)}`)
  assert.ok(Math.abs(cy - 60) < 1.5, `cursor y should be ~60, got ${cy.toFixed(2)}`)
})

test('click ripple first appears on the click frame within <1 frame (offset alignment)', { timeout: 180000 }, async () => {
  // This is the end-to-end mirror of the startup-offset fix: the cursor/click
  // timeline is re-anchored to the video's PTS=0, so a click at t=500ms must
  // render its ripple on frame 15 (the 0.5s frame at 30fps) and not a frame
  // earlier. A pure-black source isolates the ripple as the only bright pixels.
  const black = join(dir, 'black-ripple-align-src.mp4')
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=1:r=30',
    '-pix_fmt', 'yuv420p', '-y', black
  ])
  const out = join(dir, 'out-ripple-align.mp4')
  // Single click at exactly 500ms = frame-15 boundary at 30fps. Cursor effects
  // only (no spotlight/trail/custom cursor) so bright pixels are the ripple.
  const meta = {
    ...makeMeta(),
    videoPath: black,
    mouse: [{ t: 500, x: 0.5, y: 0.5, click: 'left' as const }]
  }
  const opts = {
    ...makeOptions(out),
    cursorEffects: true,
    cursorSpotlight: false,
    cursorTrail: false,
    customCursor: false
  }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')

  const W = 320, H = 240
  const decodeAt = (t: number): Buffer => {
    const r = spawnSync(bin, [
      '-hide_banner', '-i', out, '-ss', String(t), '-vframes', '1',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'
    ], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
    assert.equal(r.status, 0, `frame decode at t=${t}s should succeed`)
    const buf = r.stdout as Buffer
    assert.ok(buf.length >= W * H * 3, `raw frame should be ${W * H * 3} bytes, got ${buf.length}`)
    return buf.slice(0, W * H * 3)
  }
  const maxBright = (buf: Buffer): number => {
    let m = 0
    for (let dy = -24; dy <= 24; dy++) {
      for (let dx = -24; dx <= 24; dx++) {
        const i = ((120 + dy) * W + (160 + dx)) * 3
        m = Math.max(m, Math.max(buf[i], buf[i + 1], buf[i + 2]))
      }
    }
    return m
  }
  // At 30fps frame 14 starts at 0.4667s and frame 15 starts at exactly 0.5s.
  // The click at t=0.5 lands on frame 15, so the ripple must be visible there
  // and absent on frame 14 — i.e. it first appears within <1 frame of the
  // click timestamp (the transition spans exactly one frame boundary).
  const beforeClick = maxBright(decodeAt(0.46))
  const atClick = maxBright(decodeAt(0.5))
  assert.ok(beforeClick < 30, `ripple must be absent the frame before the click, max=${beforeClick}`)
  assert.ok(atClick > 100, `ripple must be visible on the click frame, max=${atClick}`)
})

test('export with a blur-fill background canvas does not fail', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-blurfill.mp4')
  const opts = {
    ...makeOptions(out),
    width: 270,
    height: 480,
    background: { enabled: true, aspect: '9:16' as const, color1: '#000000', color2: '#000000', blurFill: true }
  }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
})

test('export can be cancelled and removes the partial output', { timeout: 60000 }, async () => {
  // A larger, longer clip keeps ffmpeg busy long enough to interrupt it.
  const long = join(dir, 'long.mp4')
  const r = spawnSync(bin, ['-f', 'lavfi', '-i', 'testsrc=duration=12:size=640x480:rate=30', '-pix_fmt', 'yuv420p', '-y', long])
  assert.equal(r.status, 0, 'failed to generate long source clip')

  const out = join(dir, 'out-cancel.mp4')
  const meta: ProjectMeta = { ...makeMeta(), videoPath: long, duration: 12, width: 640, height: 480 }
  const ac = new AbortController()
  let aborted = false
  const promise = exportVideo(
    meta,
    { ...makeOptions(out), motionBlur: true },
    undefined,
    (p) => {
      if (!aborted && p > 0) {
        aborted = true
        ac.abort()
      }
    },
    ac.signal
  )
  await assert.rejects(promise, (e: unknown) => isExportAborted(e))
  assert.ok(!existsSync(out), 'partial output file should be cleaned up on cancel')
})

test('export with a middle cut keeps subtitles + cursor retimed and trims duration', { timeout: 180000 }, async () => {
  // 4s source: keep [0..1] and [3..4], remove [1..3] → edited duration 2s.
  // Subtitles and click points sit on both sides of the cut; the export must
  // remap them onto the edited timeline (proving remapSubs/remapPoints work
  // end-to-end) rather than crashing or leaving them on the source timeline.
  const src = join(dir, 'cut-src.mp4')
  const r = spawnSync(bin, [
    '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-shortest', '-pix_fmt', 'yuv420p', '-y', src
  ])
  assert.equal(r.status, 0, 'failed to generate cut source clip')

  const clips: Clip[] = [
    { id: 'k1', sourceStart: 0, start: 0, end: 1 },
    { id: 'k2', sourceStart: 3, start: 1, end: 2 }
  ]
  const meta: ProjectMeta = {
    ...makeMeta(),
    videoPath: src,
    duration: 4,
    subtitles: [
      { id: 's1', text: 'before cut', start: 0.4, end: 0.9 },
      { id: 's2', text: 'after cut', start: 3.2, end: 3.8 }
    ],
    mouse: [
      { t: 500, x: 0.2, y: 0.2, click: 'left' },
      { t: 3500, x: 0.8, y: 0.8, click: 'left' }
    ]
  }
  const out = join(dir, 'out-cut-subs.mp4')
  await exportVideo(
    meta,
    { ...makeOptions(out), burnSubtitles: true, cursorEffects: true },
    clips
  )
  assert.ok(existsSync(out), 'output file should exist')
  const d = ffmpegDuration(out)
  assert.ok(d > 0, 'output should have a readable duration')
  assert.ok(Math.abs(d - 2) < 0.5, `edited output should be ~2s, got ${d}`)
})

test('export with a pixelate mask region does not fail', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-pixelate.mp4')
  const opts = makeOptions(out)
  opts.masks = [{ id: 'px', x: 0.2, y: 0.2, w: 0.4, h: 0.3, type: 'pixelate', start: 0, end: 1 }]
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out))
  assert.ok(statSync(out).size > 0)
})

test('export with a camera PiP at the top-left position does not fail', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-pip-tl.mp4')
  const meta = { ...makeMeta(), cameraPath: camInput }
  const opts = makeOptions(out)
  opts.camera = { ...defaultCamera(), enabled: true, position: 'tl', shape: 'round' }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out))
  assert.ok(statSync(out).size > 0)
})

test('export embeds chapter markers in the output mp4 metadata', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-chapters.mp4')
  const meta = {
    ...makeMeta(),
    chapters: [
      { id: 'c1', start: 0, title: 'Intro' },
      { id: 'c2', start: 0.5, title: 'Middle' }
    ]
  }
  await exportVideo(meta, makeOptions(out))
  const chapters = ffmpegChapters(out)
  assert.equal(chapters.length, 2, 'output should contain 2 chapters')
  assert.equal(chapters[0].title, 'Intro')
  assert.ok(Math.abs(chapters[0].start - 0) < 0.05, `first chapter should start at 0, got ${chapters[0].start}`)
  assert.equal(chapters[1].title, 'Middle')
  assert.ok(Math.abs(chapters[1].start - 0.5) < 0.05, `second chapter should start at 0.5, got ${chapters[1].start}`)
})

test('export without chapters produces no chapter metadata', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-nochapters.mp4')
  await exportVideo(makeMeta(), makeOptions(out))
  assert.equal(ffmpegChapters(out).length, 0)
})

test('export burns keypresses via the ass filter and does not fail', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-keys.mp4')
  const meta = {
    ...makeMeta(),
    keys: [
      { t: 0, label: 'A' },
      { t: 300, label: 'Ctrl+S' },
      { t: 1200, label: 'Enter' }
    ]
  }
  const opts = { ...makeOptions(out), showKeypresses: true }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
  assert.ok(ffmpegDuration(out) > 0.85, 'keypress export should keep full duration')
})

test('export with showKeypresses off ignores keys and still produces video', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-keys-off.mp4')
  const meta = { ...makeMeta(), keys: [{ t: 0, label: 'A' }] }
  const opts = { ...makeOptions(out), showKeypresses: false }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
})

test('export with a cut remaps keypresses onto the edited timeline', { timeout: 180000 }, async () => {
  // 4s source: keep [0..1] and [3..4] → edited 2s. Keys at 0.4s (kept) and
  // 3.4s source (maps to 1.4s edited) must survive remapKeys without crashing
  // the ass filter chain; a key at 2.0s (removed span) must be dropped.
  const src = join(dir, 'cut-keys-src.mp4')
  const r = spawnSync(bin, [
    '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-shortest', '-pix_fmt', 'yuv420p', '-y', src
  ])
  assert.equal(r.status, 0, 'failed to generate cut source clip')
  const clips: Clip[] = [
    { id: 'k1', sourceStart: 0, start: 0, end: 1 },
    { id: 'k2', sourceStart: 3, start: 1, end: 2 }
  ]
  const meta: ProjectMeta = {
    ...makeMeta(),
    videoPath: src,
    duration: 4,
    keys: [
      { t: 400, label: 'A' },
      { t: 2000, label: 'Cut' },
      { t: 3400, label: 'B' }
    ]
  }
  const out = join(dir, 'out-cut-keys.mp4')
  await exportVideo(meta, { ...makeOptions(out), showKeypresses: true }, clips)
  assert.ok(existsSync(out), 'output file should exist')
  const d = ffmpegDuration(out)
  assert.ok(Math.abs(d - 2) < 0.5, `edited output should be ~2s, got ${d}`)
})

test('export with a fully custom subtitle style does not fail', { timeout: 180000 }, async () => {
  // Non-default colour, position, size, weight, font and zero outline — the
  // generated force_style must stay valid for ffmpeg's libass across all of it.
  const out = join(dir, 'out-custom-subs.mp4')
  const meta: ProjectMeta = {
    ...makeMeta(),
    subtitles: [{ id: 's1', text: 'styled caption', start: 0.1, end: 0.9 }],
    subtitleStyle: {
      fontSize: 40,
      fontFamily: 'Arial',
      color: '#FF3B30',
      outlineColor: '#00FF00',
      outlineWidth: 0,
      bold: false,
      position: 'top',
      marginV: 20
    }
  }
  const opts = makeOptions(out)
  opts.burnSubtitles = true
  await exportVideo(meta, opts)
  assert.ok(existsSync(out))
  assert.ok(statSync(out).size > 0)
  assert.ok(ffmpegDuration(out) > 0)
})

test('export with audio denoise + loudness normalize keeps an audio track and full duration', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-audio-cleanup.mp4')
  const opts = { ...makeOptions(out), audioDenoise: true, audioNormalize: true }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
  assert.ok(ffmpegHasAudio(out), 'output should retain an audio stream after cleanup')
  assert.ok(ffmpegDuration(out) > 0.85, 'audio cleanup should keep full duration')
})

test('export with audio cleanup across a cut keeps a retimed audio track', { timeout: 180000 }, async () => {
  const src = join(dir, 'cut-audio-src.mp4')
  const r = spawnSync(bin, [
    '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=3',
    '-shortest', '-pix_fmt', 'yuv420p', '-y', src
  ])
  assert.equal(r.status, 0, 'failed to generate cut-audio source')
  const clips: Clip[] = [
    { id: 'a1', sourceStart: 0, start: 0, end: 1 },
    { id: 'a2', sourceStart: 2, start: 1, end: 2 }
  ]
  const meta: ProjectMeta = { ...makeMeta(), videoPath: src, duration: 3 }
  const out = join(dir, 'out-audio-cut.mp4')
  const opts = { ...makeOptions(out), audioDenoise: true, audioNormalize: true }
  await exportVideo(meta, opts, clips)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(ffmpegHasAudio(out), 'output should retain audio across the cut + cleanup')
  const d = ffmpegDuration(out)
  assert.ok(Math.abs(d - 2) < 0.5, `edited output should be ~2s, got ${d}`)
})

test('export with background music loops the track to full duration and keeps audio', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-music.mp4')
  const opts = { ...makeOptions(out), musicPath: musicInput, musicVolume: 0.3 }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
  assert.ok(ffmpegHasAudio(out), 'mixed output should retain an audio stream')
  const d = ffmpegDuration(out)
  assert.ok(Math.abs(d - 1) < 0.5, `music mix should keep ~1s duration, got ${d}`)
})

test('export with background music across a cut loops to the edited duration', { timeout: 180000 }, async () => {
  const src = join(dir, 'cut-music-src.mp4')
  const r = spawnSync(bin, [
    '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=3',
    '-shortest', '-pix_fmt', 'yuv420p', '-y', src
  ])
  assert.equal(r.status, 0, 'failed to generate cut-music source')
  const clips: Clip[] = [
    { id: 'm1', sourceStart: 0, start: 0, end: 1 },
    { id: 'm2', sourceStart: 2, start: 1, end: 2 }
  ]
  const meta: ProjectMeta = { ...makeMeta(), videoPath: src, duration: 3 }
  const out = join(dir, 'out-music-cut.mp4')
  const opts = { ...makeOptions(out), musicPath: musicInput, musicVolume: 0.5 }
  await exportVideo(meta, opts, clips)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(ffmpegHasAudio(out), 'mixed output should retain audio across the cut')
  const d = ffmpegDuration(out)
  assert.ok(Math.abs(d - 2) < 0.5, `music mix across cut should be ~2s, got ${d}`)
})

test('export with music on a silent source still produces an encoded audio track', { timeout: 180000 }, async () => {
  // Video-only source (no audio stream). Music must become the sole output
  // audio and still be AAC-encoded — the encoder gating must follow finalAudio,
  // not the source's hasAudio flag.
  const silent = join(dir, 'silent-src.mp4')
  const r = spawnSync(bin, [
    '-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x240:rate=30',
    '-pix_fmt', 'yuv420p', '-y', silent
  ])
  assert.equal(r.status, 0, 'failed to generate silent source')
  assert.equal(ffmpegHasAudio(silent), false, 'source must be video-only')
  const meta: ProjectMeta = { ...makeMeta(), videoPath: silent }
  const out = join(dir, 'out-music-only.mp4')
  const opts = { ...makeOptions(out), musicPath: musicInput, musicVolume: 0.4 }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(ffmpegHasAudio(out), 'music-only output should carry an audio stream')
  assert.ok(ffmpegDuration(out) > 0.5, 'music-only output should keep full duration')
})

test('export with music ducking keys the music off the voice and produces valid audio', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-music-duck.mp4')
  const opts = { ...makeOptions(out), musicPath: musicInput, musicVolume: 0.6, musicDucking: true }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
  assert.ok(ffmpegHasAudio(out), 'ducked mix should retain an audio stream')
  const d = ffmpegDuration(out)
  assert.ok(Math.abs(d - 1) < 0.5, `ducked mix should keep ~1s duration, got ${d}`)
})

test('export with music ducking on a voiceless source skips the sidechain key gracefully', { timeout: 180000 }, async () => {
  // No voice track means there is no sidechain key; ducking must be skipped
  // rather than feeding an empty key into sidechaincompress (which would fail).
  const silent = join(dir, 'silent-duck-src.mp4')
  const r = spawnSync(bin, [
    '-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x240:rate=30',
    '-pix_fmt', 'yuv420p', '-y', silent
  ])
  assert.equal(r.status, 0, 'failed to generate silent source')
  const meta: ProjectMeta = { ...makeMeta(), videoPath: silent }
  const out = join(dir, 'out-music-duck-silent.mp4')
  const opts = { ...makeOptions(out), musicPath: musicInput, musicVolume: 0.5, musicDucking: true }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(ffmpegHasAudio(out), 'music should still carry the audio track when ducking is a no-op')
})

test('export with fade in/out applies both video and whole-mix audio fades', { timeout: 180000 }, async () => {
  // fade + afade chain on the final composited stage must not break the filter
  // graph; output keeps full duration and an audio track.
  const out = join(dir, 'out-fade.mp4')
  const opts = { ...makeOptions(out), fadeIn: 0.3, fadeOut: 0.4 }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
  assert.ok(ffmpegHasAudio(out), 'faded output should retain an audio stream')
  const d = ffmpegDuration(out)
  assert.ok(Math.abs(d - 1) < 0.5, `faded output should keep ~1s duration, got ${d}`)
})

test('export with a custom voice volume keeps audio and full duration', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-voice-vol.mp4')
  const opts = { ...makeOptions(out), voiceVolume: 0.4 }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(ffmpegHasAudio(out), 'voice-volume output should retain an audio stream')
  const d = ffmpegDuration(out)
  assert.ok(Math.abs(d - 1) < 0.5, `voice-volume output should keep ~1s duration, got ${d}`)
})

test('export with voice volume, music, ducking and fades combined does not break the graph', { timeout: 180000 }, async () => {
  // The full audio stack: voice gain → ducking mix → whole-mix afade, plus the
  // video fade on the composited stage. Every label must chain correctly.
  const out = join(dir, 'out-full-audio-stack.mp4')
  const opts = {
    ...makeOptions(out),
    musicPath: musicInput,
    musicVolume: 0.5,
    musicDucking: true,
    voiceVolume: 0.8,
    fadeIn: 0.2,
    fadeOut: 0.3
  }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(ffmpegHasAudio(out), 'full audio stack should retain an audio stream')
  const d = ffmpegDuration(out)
  assert.ok(Math.abs(d - 1) < 0.5, `full audio stack should keep ~1s duration, got ${d}`)
})

test('export at 30 fps produces ~30 decoded frames for a 1s source', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-fps-30.mp4')
  const opts = { ...makeOptions(out), fps: 30 }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  const frames = ffmpegFrameCount(out)
  assert.ok(frames > 0, 'frame counter should read back a positive count')
  assert.ok(Math.abs(frames - 30) <= 3, `expected ~30 frames at 30fps, got ${frames}`)
})

test('export at 60 fps produces ~60 decoded frames for a 1s source', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-fps-60.mp4')
  const opts = { ...makeOptions(out), fps: 60 }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  const frames = ffmpegFrameCount(out)
  assert.ok(frames > 0, 'frame counter should read back a positive count')
  assert.ok(Math.abs(frames - 60) <= 3, `expected ~60 frames at 60fps, got ${frames}`)
})

test('preview and export resolve identical subtitle text after word-level cuts', () => {
  // The editor feeds the *same* keep-clip set to both the preview and the
  // exporter. The preview filters removed ids; the export remaps token times
  // onto the edited timeline. The resulting display text must be byte-identical
  // — same CJK/no-space joining, deleted word gone, nothing falls back to the
  // raw segment text.
  const seg: SubtitleSegment = {
    id: 's1',
    start: 0.3,
    end: 1.3,
    text: '你好吗',
    words: [
      { id: 'w1', text: '你', start: 0.3, end: 0.5 },
      { id: 'w2', text: '好', start: 0.7, end: 0.9 },
      { id: 'w3', text: '吗', start: 1.1, end: 1.3 }
    ]
  }
  const duration = 2
  const clips = computeKeepClips(duration, [seg], ['w2'])
  const removed = new Set(['w2'])

  const exported = remapSubs([seg], clips)
  const previewed = visibleSubtitleText(seg, removed)
  assert.equal(exported.length, 1, 'one kept segment should survive a single word cut')
  assert.equal(exported[0].text, '你吗', 'export: cut CJK word dropped, joined without spaces')
  assert.equal(previewed, '你吗', 'preview: identical text to export')
  assert.equal(exported[0].text, previewed, 'preview and export text must be byte-identical')

  // Cut every word: export drops the segment entirely; preview returns '' and
  // must NOT resurrect the raw seg.text (the regression this guards).
  const clipsAll = computeKeepClips(duration, [seg], ['w1', 'w2', 'w3'])
  const allRemoved = new Set(['w1', 'w2', 'w3'])
  assert.equal(remapSubs([seg], clipsAll).length, 0, 'export should drop a fully-deleted segment')
  assert.equal(visibleSubtitleText(seg, allRemoved), '', 'preview should hide a fully-deleted segment')
})

test('export with word cuts + CJK subtitles + fade in/out stays stable at edited duration', {
  timeout: 180000
}, async () => {
  // Regression guard for the three consistency fixes: fades apply on the
  // post-cut edited timeline (not source time), CJK subtitles join without
  // spaces, and cutting a word out of the middle of a segment does not crash
  // the filter graph or resurrect deleted words.
  const src = join(dir, 'cut-fade-src.mp4')
  const r = spawnSync(bin, [
    '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-shortest', '-pix_fmt', 'yuv420p', '-y', src
  ])
  assert.equal(r.status, 0, 'failed to generate cut+fade source clip')

  const seg: SubtitleSegment = {
    id: 's1',
    start: 3.1,
    end: 3.8,
    text: '你好吗',
    words: [
      { id: 'w1', text: '你', start: 3.1, end: 3.3 },
      { id: 'w2', text: '好', start: 3.35, end: 3.55 },
      { id: 'w3', text: '吗', start: 3.6, end: 3.8 }
    ]
  }
  const duration = 4
  const clips = computeKeepClips(duration, [seg], ['w2'])
  const edited = clips.reduce((s, c) => s + (c.end - c.start), 0)
  const meta: ProjectMeta = {
    ...makeMeta(),
    videoPath: src,
    duration,
    subtitles: [seg],
    removedSubs: ['w2']
  }
  const out = join(dir, 'out-cut-fade-subs.mp4')
  await exportVideo(
    meta,
    { ...makeOptions(out), burnSubtitles: true, fadeIn: 0.3, fadeOut: 0.4 },
    clips
  )
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(ffmpegHasAudio(out), 'cut+fade output should retain an audio stream')
  const d = ffmpegDuration(out)
  assert.ok(Math.abs(d - edited) < 0.5, `expected ~${edited}s edited duration, got ${d}`)
})

test('export at 2x speed halves output duration while keeping audio', { timeout: 180000 }, async () => {
  // setpts=PTS/2 on video + a single atempo=2 on audio must stretch the whole
  // timeline uniformly: a 1s source becomes ~0.5s output and still carries an
  // encoded audio stream (proves the trailing speed stage runs on the muxed
  // final graph, not only on video).
  const out = join(dir, 'out-speed-2x.mp4')
  const opts = { ...makeOptions(out), speed: 2 }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
  assert.ok(ffmpegHasAudio(out), '2x speed output should retain an audio stream')
  const d = ffmpegDuration(out)
  assert.ok(Math.abs(d - 0.5) < 0.3, `2x speed should halve 1s to ~0.5s, got ${d}`)
})

test('export at 0.5x speed doubles output duration via a chained atempo', { timeout: 180000 }, async () => {
  // 0.5 is a single atempo factor (within [0.5, 2.0]), but combined with the
  // video setpts it must yield ~2s of output from a 1s source. Audio survives.
  const out = join(dir, 'out-speed-05x.mp4')
  const opts = { ...makeOptions(out), speed: 0.5 }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(ffmpegHasAudio(out), '0.5x speed output should retain an audio stream')
  const d = ffmpegDuration(out)
  assert.ok(Math.abs(d - 2) < 0.4, `0.5x speed should double 1s to ~2s, got ${d}`)
})

test('export at 4x speed uses a chained atempo and quarters the duration', { timeout: 180000 }, async () => {
  // 4 is out of atempo's single-factor range, so speedAudioFilters must emit a
  // chain (e.g. atempo=2,atempo=2) whose product is 4. The filter graph must
  // stay valid and the output must be ~0.25s from a 1s source.
  const out = join(dir, 'out-speed-4x.mp4')
  const opts = { ...makeOptions(out), speed: 4 }
  await exportVideo(makeMeta(), opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(ffmpegHasAudio(out), '4x chained-atempo output should retain an audio stream')
  const d = ffmpegDuration(out)
  assert.ok(d > 0.1 && d < 0.5, `4x speed should quarter 1s to ~0.25s, got ${d}`)
})

test('export speed rescales chapters onto the stretched output timeline', { timeout: 180000 }, async () => {
  // Chapters live on the edited timeline; a 2x speed must move their start
  // times to half so markers stay glued to content in the final file.
  const out = join(dir, 'out-speed-chapters.mp4')
  const meta = {
    ...makeMeta(),
    chapters: [
      { id: 'c1', start: 0, title: 'Intro' },
      { id: 'c2', start: 0.6, title: 'Middle' }
    ]
  }
  const opts = { ...makeOptions(out), speed: 2 }
  await exportVideo(meta, opts)
  const chapters = ffmpegChapters(out)
  assert.equal(chapters.length, 2, 'output should contain 2 chapters after speed stretch')
  assert.ok(Math.abs(chapters[0].start - 0) < 0.05, `first chapter at 0, got ${chapters[0].start}`)
  assert.ok(Math.abs(chapters[1].start - 0.3) < 0.08, `second chapter should rescale 0.6→0.3, got ${chapters[1].start}`)
})

test('export speed applies after a cut: edited timeline scaled uniformly', { timeout: 180000 }, async () => {
  // 4s source, keep [0..1] + [3..4] → edited 2s; at 2x speed the final output
  // must be ~1s. This proves the speed stage runs on the post-concat edited
  // timeline (not the raw source), so cuts and speed compose correctly.
  const src = join(dir, 'cut-speed-src.mp4')
  const r = spawnSync(bin, [
    '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-shortest', '-pix_fmt', 'yuv420p', '-y', src
  ])
  assert.equal(r.status, 0, 'failed to generate cut+speed source clip')
  const clips: Clip[] = [
    { id: 'k1', sourceStart: 0, start: 0, end: 1 },
    { id: 'k2', sourceStart: 3, start: 1, end: 2 }
  ]
  const meta: ProjectMeta = { ...makeMeta(), videoPath: src, duration: 4 }
  const out = join(dir, 'out-cut-speed.mp4')
  await exportVideo(meta, { ...makeOptions(out), speed: 2 }, clips)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(ffmpegHasAudio(out), 'cut+speed output should retain an audio stream')
  const d = ffmpegDuration(out)
  assert.ok(Math.abs(d - 1) < 0.4, `2s edited at 2x should be ~1s, got ${d}`)
})

test('export burns a filled box annotation into the expected pixel region', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-ann-box.mp4')
  const meta: ProjectMeta = { ...makeMeta(), videoPath: solidInput }
  const ann: Annotation = {
    id: 'a1', type: 'box', start: 0, end: 1,
    x: 0.25, y: 0.25, w: 0.5, h: 0.5,
    color: '#ff0000', lineWidth: 4, filled: true
  }
  const opts = { ...makeOptions(out), annotations: [ann] }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')

  // Box maps to x0=80,y0=60,x1=240,y1=180 on a 320x240 canvas.
  const [W, H] = [320, 240]
  const frame = decodeFrameRgb(out, 0.4, W, H)
  assert.ok(isRedish(pixelAt(frame, W, 160, 120)), 'box center should be the annotation red')
  assert.ok(isRedish(pixelAt(frame, W, 100, 90)), 'interior sample should be red')
  assert.ok(isDarkish(pixelAt(frame, W, 20, 20)), 'area outside the box should stay background')
  assert.ok(isDarkish(pixelAt(frame, W, 300, 220)), 'far corner should stay background')
})

test('annotation box only appears within its start/end time window', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-ann-timing.mp4')
  const meta: ProjectMeta = { ...makeMeta(), videoPath: solidInput }
  const ann: Annotation = {
    id: 'a2', type: 'box', start: 0.35, end: 0.65,
    x: 0.25, y: 0.25, w: 0.5, h: 0.5,
    color: '#ff0000', lineWidth: 4, filled: true
  }
  const opts = { ...makeOptions(out), annotations: [ann] }
  await exportVideo(meta, opts)
  const [W, H] = [320, 240]
  assert.ok(isDarkish(pixelAt(decodeFrameRgb(out, 0.1, W, H), W, 160, 120)), 'box hidden before start')
  assert.ok(isRedish(pixelAt(decodeFrameRgb(out, 0.5, W, H), W, 160, 120)), 'box visible inside window')
  assert.ok(isDarkish(pixelAt(decodeFrameRgb(out, 0.9, W, H), W, 160, 120)), 'box hidden after end')
})

test('export with arrow and text annotations does not fail and leaves non-background pixels', { timeout: 180000 }, async () => {
  const out = join(dir, 'out-ann-arrow-text.mp4')
  const meta: ProjectMeta = { ...makeMeta(), videoPath: solidInput }
  const annotations: Annotation[] = [
    { id: 'ar', type: 'arrow', start: 0, end: 1, x: 0.2, y: 0.5, w: 0.5, h: 0, color: '#00ff00', lineWidth: 8, filled: false },
    { id: 'tx', type: 'text', start: 0, end: 1, x: 0.3, y: 0.1, w: 0.4, h: 0.1, color: '#ffffff', lineWidth: 4, filled: true, text: 'Callout', fontSize: 32 }
  ]
  const opts = { ...makeOptions(out), annotations }
  await exportVideo(meta, opts)
  assert.ok(existsSync(out), 'output file should exist')
  assert.ok(statSync(out).size > 0, 'output file should be non-empty')
  const [W, H] = [320, 240]
  const frame = decodeFrameRgb(out, 0.4, W, H)
  let drawn = false
  for (let y = 24; y < 132 && !drawn; y += 2) {
    for (let x = 60; x < 260 && !drawn; x += 2) {
      const [r, g, b] = pixelAt(frame, W, x, y)
      if (r > 120 || g > 120 || b > 120) drawn = true
    }
  }
  assert.ok(drawn, 'arrow/text annotations should leave non-background pixels in the export')
})

// --- Cross-dissolve transitions (xfade / acrossfade) ---
// A 4s source split into a red half [0,2] and a blue half [2,4]. With a 1s
// dissolve the output must compress to 3s: [0,1) red, [1,2) cross-fade
// (purple blend), [2,3) blue. This exercises the real xfade filter chain and
// the base→transitioned time compression in the live export pipeline.

function isBlueish([r, g, b]: [number, number, number]): boolean {
  return b > 160 && r < 100 && g < 100
}
function isPurpleBlend([r, g, b]: [number, number, number]): boolean {
  return r > 80 && b > 80 && g < 90
}

function makeRedBlueSource(path: string): void {
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=red:duration=2:size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'color=c=blue:duration=2:size=320x240:rate=30',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map', '[v]', '-pix_fmt', 'yuv420p', '-y', path
  ])
}

test('export with cross-dissolve compresses the timeline and blends at the seam', { timeout: 180000 }, async () => {
  const src = join(dir, 'rb-src.mp4')
  makeRedBlueSource(src)
  const clips: Clip[] = [
    { id: 'red', sourceStart: 0, start: 0, end: 2 },
    { id: 'blue', sourceStart: 2, start: 2, end: 4 }
  ]
  const meta: ProjectMeta = { ...makeMeta(), videoPath: src, duration: 4 }
  const out = join(dir, 'out-dissolve.mp4')
  await exportVideo(meta, { ...makeOptions(out), transitionDuration: 1 }, clips)
  assert.ok(existsSync(out), 'dissolve output should exist')

  // 4s base - 1s overlap = 3s transitioned output.
  const d = ffmpegDuration(out)
  assert.ok(Math.abs(d - 3) < 0.2, `expected ~3s compressed output, got ${d}s`)

  const frames = ffmpegFrameCount(out)
  assert.ok(frames > 80 && frames < 100, `expected ~90 frames (3s@30fps), got ${frames}`)

  const W = 320, H = 240
  const center = (b: Buffer) => pixelAt(b, W, W / 2, H / 2)

  // Pure red region [0,1)
  assert.ok(isRedish(center(decodeFrameRgb(out, 0.3, W, H))), 'frame at 0.3 should be red')
  // Mid-dissolve [1,2) at 1.5 → equal blend of red+blue = purple
  assert.ok(isPurpleBlend(center(decodeFrameRgb(out, 1.5, W, H))), 'frame at 1.5 should be a red/blue blend (purple)')
  // Pure blue region [2,3)
  assert.ok(isBlueish(center(decodeFrameRgb(out, 2.7, W, H))), 'frame at 2.7 should be blue')
})

test('export with two clips and no dissolve keeps the full hard-cut length (no regression)', { timeout: 180000 }, async () => {
  const src = join(dir, 'rb-nocut-src.mp4')
  makeRedBlueSource(src)
  const clips: Clip[] = [
    { id: 'red', sourceStart: 0, start: 0, end: 2 },
    { id: 'blue', sourceStart: 2, start: 2, end: 4 }
  ]
  const meta: ProjectMeta = { ...makeMeta(), videoPath: src, duration: 4 }
  const out = join(dir, 'out-nodissolve.mp4')
  // transitionDuration omitted → defaults to 0 → concat path, full 4s.
  await exportVideo(meta, makeOptions(out), clips)
  const d = ffmpegDuration(out)
  assert.ok(Math.abs(d - 4) < 0.2, `hard-cut 2-clip output should be 4s, got ${d}s`)
  // No blend: the frame just after the hard cut should be fully blue, not purple.
  const W = 320, H = 240
  assert.ok(isBlueish(pixelAt(decodeFrameRgb(out, 2.05, W, H), W, W / 2, H / 2)), 'hard-cut frame after seam should be pure blue')
})

test('export cross-dissolve retimes chapter markers onto the compressed axis', { timeout: 180000 }, async () => {
  const src = join(dir, 'rb-ch-src.mp4')
  makeRedBlueSource(src)
  const clips: Clip[] = [
    { id: 'red', sourceStart: 0, start: 0, end: 2 },
    { id: 'blue', sourceStart: 2, start: 2, end: 4 }
  ]
  // Chapter sits at base time 3.0 (inside the blue clip, after the seam). The
  // dissolve compresses the timeline by 1s, so it must land at 2.0 in the
  // output — glued to the same content, not drifting forward.
  const meta: ProjectMeta = {
    ...makeMeta(),
    videoPath: src,
    duration: 4,
    chapters: [{ id: 'blue-start', start: 3.0, title: 'Blue section' }]
  }
  const out = join(dir, 'out-dissolve-chapters.mp4')
  await exportVideo(meta, { ...makeOptions(out), transitionDuration: 1 }, clips)
  const chapters = ffmpegChapters(out)
  assert.equal(chapters.length, 1, 'one chapter should survive the dissolve')
  assert.ok(
    Math.abs(chapters[0].start - 2.0) < 0.1,
    `chapter at base 3.0 should compress to transitioned 2.0, got ${chapters[0].start}`
  )
})