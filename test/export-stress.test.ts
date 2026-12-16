import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, statSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import ffmpegStatic from 'ffmpeg-static'
import { buildCursorAss, exportVideo } from '../src/main/ffmpeg.ts'
import { defaultBackground, defaultBeauty, defaultCamera, defaultSubtitleStyle } from '../src/shared/defaults.ts'
import type { ExportOptions, MousePoint, ProjectMeta } from '../src/shared/types.ts'

// Opt-in stress suite. Run with:  $env:RUN_STRESS='1'; npm test -- --test-name-pattern stress
// (or `node --test --test-name-pattern stress`). Skipped by default so the
// normal `npm test` stays fast; this intentionally exercises multi-minute,
// multi-hundred-MB paths that would drown CI.
const ENABLED = process.env.RUN_STRESS === '1'

const bin = (ffmpegStatic as unknown as string) || 'ffmpeg'

// Mirror of ffmpeg.ts quotedFilterPath: backslashes -> '/', colons escaped,
// wrapped in single quotes so Windows drive letters don't split the option.
function quoteFilterPath(p: string): string {
  return `'${p.replace(/\\/g, '/').replace(/:/g, '\\:')}'`
}

function runFfmpeg(args: string[]): string {
  const r = spawnSync(bin, args, { windowsHide: true })
  if (r.status !== 0) {
    throw new Error(`ffmpeg failed (${r.status}): ${r.stderr?.toString()}`)
  }
  return (r.stderr?.toString() || '') + (r.stdout?.toString() || '')
}

function ffmpegDuration(path: string): number {
  const r = spawnSync(bin, ['-hide_banner', '-i', path], { windowsHide: true })
  const text = (r.stderr?.toString() || '') + (r.stdout?.toString() || '')
  const m = text.match(/Duration:\s*(\d+):(\d+):(\d+\.\d+)/)
  if (!m) return -1
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

function ffmpegFrameCount(path: string): number {
  const r = spawnSync(bin, ['-hide_banner', '-i', path, '-f', 'null', '-'], { windowsHide: true })
  const text = (r.stderr?.toString() || '') + (r.stdout?.toString() || '')
  const matches = [...text.matchAll(/frame=\s*(\d+)/g)]
  if (matches.length === 0) return -1
  return Number(matches[matches.length - 1][1])
}

// A smoothly moving cursor so every frame produces the full set of cursor /
// spotlight / trail ASS events (worst case for event count and libass load).
function syntheticTrace(duration: number, fps: number, w: number, h: number): MousePoint[] {
  const points: MousePoint[] = []
  const n = Math.round(duration * fps)
  for (let i = 0; i <= n; i++) {
    const t = i / fps
    const x = w / 2 + Math.sin(t * 0.7) * (w * 0.35) + Math.sin(t * 1.3) * (w * 0.08)
    const y = h / 2 + Math.cos(t * 0.5) * (h * 0.35) + Math.cos(t * 1.1) * (h * 0.08)
    points.push({ x, y, t: i * 1000 })
  }
  return points
}

// Best-effort peak RSS sampler for a child pid. Returns MB. Non-fatal: a
// failed sample just doesn't update the peak (the metric is advisory).
function startRssSampler(pid: number): { stop: () => number } {
  let peak = 0
  let stopped = false
  const sample = (mb: number) => { if (!stopped && mb > peak) peak = mb }
  const tick = () => {
    if (stopped) return
    if (process.platform === 'win32') {
      const ps = spawn(
        'powershell',
        ['-NoProfile', '-Command', `Get-Process -Id ${pid} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty WorkingSet64`],
        { windowsHide: true }
      )
      let out = ''
      ps.stdout.on('data', (d) => { out += d.toString() })
      ps.on('close', () => { const v = parseFloat(out); if (!Number.isNaN(v)) sample(v / 1048576) })
    } else {
      const ps = spawn('sh', ['-c', `awk '/VmRSS/{print $2}' /proc/${pid}/status`], { windowsHide: false })
      let out = ''
      ps.stdout.on('data', (d) => { out += d.toString() })
      ps.on('close', () => { const v = parseFloat(out); if (!Number.isNaN(v)) sample(v / 1024) })
    }
  }
  const iv = setInterval(tick, 1000)
  tick()
  return { stop: () => { stopped = true; clearInterval(iv); return Math.round(peak) } }
}

interface AssCase {
  label: string
  w: number
  h: number
  fps: number
  duration: number
}

interface AssMetrics {
  label: string
  assMB: number
  frames: number
  genMs: number
  nodeHeapMB: number
  nodeRssMB: number
  initMs: number
  renderMs: number
  ffmpegPeakRssMB: number
  renderedFrames: number
  ok: boolean
}

function runAssCase(c: AssCase, dir: string): Promise<AssMetrics> {
  return new Promise((resolve) => {
    const trace = syntheticTrace(c.duration, c.fps, c.w, c.h)
    const frames = Math.round(c.duration * c.fps)

    const beforeHeap = process.memoryUsage()
    const genStart = performance.now()
    const assPath = buildCursorAss(trace, c.w, c.h, dir, true, true, true, c.duration, c.fps)
    const genMs = Math.round(performance.now() - genStart)
    const afterHeap = process.memoryUsage()
    const assMB = Math.round((statSync(assPath as string).size / 1048576) * 10) / 10

    const args = [
      '-hide_banner',
      '-f', 'lavfi', '-i', `color=c=black:s=${c.w}x${c.h}:d=${c.duration}:r=${c.fps}`,
      '-vf', `ass=${quoteFilterPath(assPath as string)}`,
      '-f', 'null', '-'
    ]
    const child = spawn(bin, args, { windowsHide: true })
    const sampler = startRssSampler(child.pid as number)
    const start = performance.now()
    let firstFrameAt = 0
    let lastFrame = 0
    let buf = ''
    child.stderr.on('data', (d) => {
      buf += d.toString()
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() || ''
      for (const line of lines) {
        const m = line.match(/frame=\s*(\d+)/)
        if (m) {
          if (!firstFrameAt) firstFrameAt = performance.now() - start
          lastFrame = Number(m[1])
        }
      }
    })
    child.on('close', (code) => {
      const total = performance.now() - start
      const peakRss = sampler.stop()
      resolve({
        label: c.label,
        assMB,
        frames,
        genMs,
        nodeHeapMB: Math.round((afterHeap.heapUsed - beforeHeap.heapUsed) / 1048576),
        nodeRssMB: Math.round(afterHeap.rss / 1048576),
        initMs: Math.round(firstFrameAt),
        renderMs: Math.round(total - firstFrameAt),
        ffmpegPeakRssMB: peakRss,
        renderedFrames: lastFrame,
        ok: code === 0
      })
    })
  })
}

test('stress: ASS generation + libass render for long 4K video', {
  timeout: 1_800_000,
  skip: !ENABLED
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'santy-stress-'))
  const cases: AssCase[] = [
    { label: '10min 1080p30', w: 1920, h: 1080, fps: 30, duration: 600 },
    { label: '10min 4K30', w: 3840, h: 2160, fps: 30, duration: 600 },
    { label: '10min 4K60', w: 3840, h: 2160, fps: 60, duration: 600 }
  ]

  const rows: AssMetrics[] = []
  for (const c of cases) {
    const m = await runAssCase(c, dir)
    rows.push(m)
    console.log(
      `\n=== ${m.label} ===\n` +
      `  ASS file: ${m.assMB} MB | frames=${m.frames}\n` +
      `  generate: ${m.genMs}ms | node heap delta=${m.nodeHeapMB}MB | node rss=${m.nodeRssMB}MB\n` +
      `  ffmpeg: ok=${m.ok} init(first-frame)=${m.initMs}ms render=${m.renderMs}ms peakRSS=${m.ffmpegPeakRssMB}MB frames=${m.renderedFrames}`
    )
    assert.equal(m.ok, true, `${m.label}: ffmpeg should exit 0`)
    assert.equal(m.renderedFrames, m.frames, `${m.label}: should render all frames`)
    assert.ok(m.assMB > 0, `${m.label}: ASS file should be non-empty`)
  }

  console.log('\n--- stress summary (long-video ASS path) ---')
  console.log('case            | ASS(MB) | genMs | nodeHeapΔMB | ffmpegInitMs | ffmpegRenderMs | ffmpegPeakRSSMB')
  for (const m of rows) {
    console.log(
      `${m.label.padEnd(15)} | ${String(m.assMB).padStart(7)} | ${String(m.genMs).padStart(5)} | ` +
      `${String(m.nodeHeapMB).padStart(11)} | ${String(m.initMs).padStart(12)} | ` +
      `${String(m.renderMs).padStart(14)} | ${String(m.ffmpegPeakRssMB).padStart(15)}`
    )
  }
  rmSync(dir, { recursive: true, force: true })
})

test('stress: full exportVideo end-to-end (1080p30, 10min, cursor fx on)', {
  timeout: 1_800_000,
  skip: !ENABLED
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'santy-stress-export-'))
  const src = join(dir, 'src.mp4')
  // Uniform source: fast to generate/encode, isolates the cursor-overhead cost.
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=0x202020:duration=600:size=1920x1080:rate=30',
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-y', src
  ])

  const duration = 600
  const trace = syntheticTrace(duration, 30, 1920, 1080)
  const meta: ProjectMeta = {
    id: 'stress',
    name: 'stress',
    createdAt: 0,
    videoPath: src,
    duration,
    width: 1920,
    height: 1080,
    fps: 30,
    mousePath: '',
    mouse: trace,
    subtitles: [],
    clips: [],
    masks: [],
    chapters: [],
    camera: defaultCamera(),
    background: defaultBackground(),
    beauty: defaultBeauty(),
    subtitleStyle: defaultSubtitleStyle(),
    autoZoom: false,
    cursorEffects: true,
    customCursor: true,
    motionBlur: false,
    hardwareEncode: false,
    removedSubs: []
  }
  const out = join(dir, 'out.mp4')
  const options: ExportOptions = {
    projectId: 'stress',
    outPath: out,
    width: 1920,
    height: 1080,
    fps: 30,
    autoZoom: false,
    cursorEffects: true,
    customCursor: true,
    cursorSpotlight: true,
    cursorTrail: true,
    burnSubtitles: false,
    motionBlur: false,
    hardwareEncode: false,
    masks: [],
    camera: defaultCamera(),
    background: defaultBackground(),
    beauty: defaultBeauty()
  }

  const start = performance.now()
  await exportVideo(meta, options)
  const wallMs = Math.round(performance.now() - start)

  const sizeMB = Math.round((statSync(out).size / 1048576) * 10) / 10
  const dur = ffmpegDuration(out)
  const frames = ffmpegFrameCount(out)
  console.log(
    `\n=== full export 1080p30 10min (cursor fx on) ===\n` +
    `  wall time: ${(wallMs / 1000).toFixed(1)}s | output: ${sizeMB} MB\n` +
    `  output duration: ${dur.toFixed(1)}s | frames: ${frames} (expected ~18000)`
  )

  assert.ok(dur > 590 && dur < 610, `export duration should be ~600s, got ${dur}`)
  assert.ok(frames >= 17900, `export should produce ~18000 frames, got ${frames}`)
  rmSync(dir, { recursive: true, force: true })
})