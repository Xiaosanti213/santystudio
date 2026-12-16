import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ffmpegStatic from 'ffmpeg-static'

const bin = /** @type {string} */ (/** @type {unknown} */ (ffmpegStatic)) || 'ffmpeg'
const run = (args) => spawnSync(bin, args, { windowsHide: true })

const dir = mkdtempSync(join(tmpdir(), 'santy-debug-'))
const src = join(dir, 'rb.mp4')
run(['-f', 'lavfi', '-i', 'color=c=red:duration=2:size=320x240:rate=30',
  '-f', 'lavfi', '-i', 'color=c=blue:duration=2:size=320x240:rate=30',
  '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
  '-map', '[v]', '-pix_fmt', 'yuv420p', '-y', src])

const { exportVideo } = await import('../src/main/ffmpeg.ts')

const clips = [
  { id: 'red', sourceStart: 0, start: 0, end: 2 },
  { id: 'blue', sourceStart: 2, start: 2, end: 4 }
]
const baseMeta = (chapters) => ({
  id: 't', name: 't', createdAt: 0, videoPath: src, duration: 4,
  width: 320, height: 240, fps: 30, mousePath: '', mouse: [], subtitles: [],
  clips: [], masks: [], chapters, camera: { enabled: false }, background: { type: 'none' },
  beauty: { enabled: false }, subtitleStyle: {}, autoZoom: false, cursorEffects: false,
  motionBlur: false, hardwareEncode: false, removedSubs: []
})
const baseOpts = (out, extra = {}) => ({
  projectId: 't', outPath: out, width: 320, height: 240, fps: 30,
  autoZoom: false, cursorEffects: false, burnSubtitles: false, motionBlur: false,
  hardwareEncode: false, masks: [], camera: { enabled: false }, background: { type: 'none' },
  beauty: { enabled: false }, ...extra
})

const probeChapters = (out) => {
  const r = spawnSync('ffprobe', ['-hide_banner', '-i', out, '-show_chapters', '-of', 'default=nw=1'], { windowsHide: true })
  const txt = (r.stdout?.toString() || '')
  const out2 = []
  let cur = null
  for (const line of txt.split(/\r?\n/)) {
    const s = line.match(/^start_time=(\S+)/); if (s) { cur = { start: parseFloat(s[1]) } }
    const e = line.match(/^end_time=(\S+)/); if (e && cur) { cur.end = parseFloat(e[1]) }
    const t = line.match(/^TAG:title=(.*)/); if (t && cur) { cur.title = t[1]; out2.push(cur); cur = null }
  }
  return out2
}

// Case A: no transition, chapter at 3.0 (existing hard-cut path)
const a = join(dir, 'a.mp4')
await exportVideo(baseMeta([{ id: 'c', start: 3.0, title: 'Blue' }]), baseOpts(a), clips)
console.log('A no-transition chapter@3 ->', probeChapters(a))

// Case B: transition 1s, chapter at 3.0
const b = join(dir, 'b.mp4')
await exportVideo(baseMeta([{ id: 'c', start: 3.0, title: 'Blue' }]), baseOpts(b, { transitionDuration: 1 }), clips)
console.log('B transition chapter@3 ->', probeChapters(b))

// Case C: speed 2, chapters at 0 and 0.6 (the existing passing test)
const src1 = join(dir, 's1.mp4')
run(['-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x240:rate=30',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-shortest', '-pix_fmt', 'yuv420p', '-y', src1])
const c = join(dir, 'c.mp4')
await exportVideo(
  { ...baseMeta([{ id: 'c1', start: 0, title: 'Intro' }, { id: 'c2', start: 0.6, title: 'Mid' }]), videoPath: src1, duration: 1 },
  baseOpts(c, { speed: 2 })
)
console.log('C speed2 chapters@0,0.6 ->', probeChapters(c))

rmSync(dir, { recursive: true, force: true })