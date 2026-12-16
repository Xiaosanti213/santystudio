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

// Opt-in stress suite for long-video / high-resolution export stability.
//
// Activation & profiles:
//   * RUN_STRESS=1            enable the suite (skipped by default so the
//                             normal `npm test` stays fast and stays out of CI).
//   * STRESS_PROFILE=ci|full  pick the workload:
//       - ci   : 3 min 1080p (ASS: 1080p30 + 1080p60; export: 1080p30).
//                Tuned to finish well inside a 10-minute CI job. Auto-selected
//                when the CI env var is set.
//       - full : 10 min (ASS: 1080p30, 4K30, 4K60; export: 1080p30). The local
//                deep-check profile. Default when CI is not set.
//
// CI integration (owned by Task B): run `RUN_STRESS=1 STRESS_PROFILE=ci npm test`
// — or simply `RUN_STRESS=1 npm test` inside a CI runner, since the CI env var
// auto-selects the ci profile — with a job timeout of ~10 minutes. The ci
// profile is bounded so a healthy run completes in a few minutes; the per-test
// timeout below is the backstop that fails loudly instead of hanging the job.
const ENABLED = process.env.RUN_STRESS === '1'
const PROFILE_NAME = (process.env.STRESS_PROFILE || (process.env.CI ? 'ci' : 'full')).toLowerCase()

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

interface RssSample { t: number; rss: number }

// Best-effort peak + time-series RSS sampler for a child pid, in MB. Non-fatal:
// a failed sample just isn't recorded (metrics are advisory), but the peak /
// monotonic assertions below turn the series into a hard gate.
function startRssSampler(pid: number): { stop: () => { peak: number; samples: RssSample[] } } {
  const samples: RssSample[] = []
  let stopped = false
  const t0 = performance.now()
  const sample = (mb: number) => { if (!stopped) samples.push({ t: performance.now() - t0, rss: mb }) }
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
  return {
    stop: () => {
      stopped = true
      clearInterval(iv)
      const peak = samples.reduce((m, s) => Math.max(m, s.rss), 0)
      return { peak: Math.round(peak), samples }
    }
  }
}

interface AssCase {
  label: string
  w: number
  h: number
  fps: number
  duration: number
}

interface StressProfile {
  name: string
  assCases: AssCase[]
  exportSec: number
  exportW: number
  exportH: number
  exportFps: number
  // Hard gates:
  ffmpegRssCapMB: number // ffmpeg/libass peak RSS must stay under this
  nodeRssCapMB: number // Node RSS right after streaming ASS generation (proves the write is not building the whole file in RAM)
  durationTol: number // relative tolerance for exported duration (0.01 = 1%)
  timeoutMs: number // per-test backstop
}

const CI_PROFILE: StressProfile = {
  name: 'ci',
  assCases: [
    { label: '3min 1080p30', w: 1920, h: 1080, fps: 30, duration: 180 },
    { label: '3min 1080p60', w: 1920, h: 1080, fps: 60, duration: 180 }
  ],
  exportSec: 180,
  exportW: 1920,
  exportH: 1080,
  exportFps: 30,
  ffmpegRssCapMB: 1500,
  nodeRssCapMB: 200,
  durationTol: 0.01,
  timeoutMs: 9 * 60 * 1000
}

const FULL_PROFILE: StressProfile = {
  name: 'full',
  assCases: [
    { label: '10min 1080p30', w: 1920, h: 1080, fps: 30, duration: 600 },
    { label: '10min 4K30', w: 3840, h: 2160, fps: 30, duration: 600 },
    { label: '10min 4K60', w: 3840, h: 2160, fps: 60, duration: 600 }
  ],
  exportSec: 600,
  exportW: 1920,
  exportH: 1080,
  exportFps: 30,
  ffmpegRssCapMB: 2500,
  nodeRssCapMB: 320,
  durationTol: 0.01,
  timeoutMs: 25 * 60 * 1000
}

const PROFILE: StressProfile = PROFILE_NAME === 'full' ? FULL_PROFILE : CI_PROFILE

// RSS gate: peak under the profile cap AND no unbounded monotonic climb. Skip
// the first 10% of samples (warmup ramp) then compare the two halves of the
// remainder — a leak shows the second half markedly higher than the first,
// while a healthy process plateaus (or even drops after init). The tolerance is
// deliberately generous so normal frame-buffer / GC jitter never false-positives;
// a genuine leak climbs many-fold over minutes and trips it easily.
function assertRssBounded(samples: RssSample[], capMB: number, label: string): void {
  if (samples.length === 0) return
  const peak = Math.max(...samples.map((s) => s.rss))
  assert.ok(peak < capMB, `${label}: peak RSS ${peak}MB exceeds cap ${capMB}MB`)
  if (samples.length < 8) return
  const body = samples.slice(Math.floor(samples.length * 0.1))
  if (body.length < 4) return
  const mid = Math.floor(body.length / 2)
  const avg = (arr: RssSample[]): number => arr.reduce((s, x) => s + x.rss, 0) / arr.length
  const firstAvg = avg(body.slice(0, mid))
  const secondAvg = avg(body.slice(mid))
  assert.ok(
    secondAvg <= firstAvg * 2.5 + 100,
    `${label}: RSS climbed monotonically (first-half avg ${Math.round(firstAvg)}MB -> second-half avg ${Math.round(secondAvg)}MB), possible leak`
  )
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
  rssSamples: RssSample[]
  renderedFrames: number
  ok: boolean
  errTail: string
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
      '-nostats',
      '-progress', 'pipe:1',
      '-f', 'lavfi', '-i', `color=c=black:s=${c.w}x${c.h}:d=${c.duration}:r=${c.fps}`,
      '-vf', `ass=${quoteFilterPath(assPath as string)}`,
      '-f', 'null', '-'
    ]
    const child = spawn(bin, args, { windowsHide: true })
    const sampler = startRssSampler(child.pid as number)
    const start = performance.now()
    let firstFrameAt = 0
    let lastFrame = 0
    let errBuf = ''
    // -progress pipe:1 emits key=value lines (frame=, out_time=, ...) line
    // buffered on stdout, so the first `frame=` line marks the true first-frame
    // instant — unlike stderr which is block-buffered when piped.
    let outBuf = ''
    const onLine = (line: string) => {
      const m = line.match(/^frame=(\d+)/)
      if (m) {
        const f = Number(m[1])
        if (f > 0 && !firstFrameAt) firstFrameAt = performance.now() - start
        if (f > lastFrame) lastFrame = f
      }
    }
    child.stdout.on('data', (d) => {
      outBuf += d.toString()
      const lines = outBuf.split(/\r?\n/)
      outBuf = lines.pop() || ''
      for (const line of lines) onLine(line)
    })
    child.stderr.on('data', (d) => { errBuf += d.toString() })
    child.on('close', (code) => {
      const total = performance.now() - start
      const { peak, samples } = sampler.stop()
      resolve({
        label: c.label,
        assMB,
        frames,
        genMs,
        nodeHeapMB: Math.round((afterHeap.heapUsed - beforeHeap.heapUsed) / 1048576),
        nodeRssMB: Math.round(afterHeap.rss / 1048576),
        initMs: Math.round(firstFrameAt),
        renderMs: Math.round(total - firstFrameAt),
        ffmpegPeakRssMB: peak,
        rssSamples: samples,
        renderedFrames: lastFrame,
        ok: code === 0,
        errTail: errBuf.slice(-2000)
      })
    })
  })
}

test(`stress: ASS generation + libass render for long video (${PROFILE.name} profile)`, {
  timeout: PROFILE.timeoutMs,
  skip: !ENABLED
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'santy-stress-'))
  try {
    const rows: AssMetrics[] = []
    for (const c of PROFILE.assCases) {
      const m = await runAssCase(c, dir)
      rows.push(m)
      const totalMs = m.initMs + m.renderMs
      const fps = m.renderMs > 0 ? Math.round(m.frames / (m.renderMs / 1000)) : 0
      console.log(
        `\n=== ${m.label} (${PROFILE.name}) ===\n` +
        `  ASS file: ${m.assMB} MB | frames=${m.frames}\n` +
        `  generate: ${m.genMs}ms | node heap delta=${m.nodeHeapMB}MB | node rss=${m.nodeRssMB}MB\n` +
        `  ffmpeg: ok=${m.ok} init(first-frame)=${m.initMs}ms render=${m.renderMs}ms total=${totalMs}ms (${fps} fps) peakRSS=${m.ffmpegPeakRssMB}MB frames=${m.renderedFrames}`
      )
      if (!m.ok) console.error(`  ffmpeg stderr tail:\n${m.errTail}`)

      // Correctness: every frame rendered, exit 0, non-empty ASS.
      assert.equal(m.ok, true, `${m.label}: ffmpeg should exit 0`)
      assert.equal(m.renderedFrames, m.frames, `${m.label}: should render all frames`)
      assert.ok(m.assMB > 0, `${m.label}: ASS file should be non-empty`)
      // Memory: streaming ASS write must keep the Node process small (a
      // regression to building the whole file in RAM would blow this cap), and
      // ffmpeg/libass must not exceed the profile RSS cap or leak monotonically.
      assert.ok(m.nodeRssMB < PROFILE.nodeRssCapMB, `${m.label}: node RSS ${m.nodeRssMB}MB exceeds cap ${PROFILE.nodeRssCapMB}MB (ASS write should stream)`)
      assertRssBounded(m.rssSamples, PROFILE.ffmpegRssCapMB, m.label)
    }

    console.log('\n--- stress summary (long-video ASS path) ---')
    console.log('case            | ASS(MB) | genMs | nodeHeapΔMB | nodeRSSMB | ffmpegInitMs | ffmpegRenderMs | ffmpegPeakRSSMB')
    for (const m of rows) {
      console.log(
        `${m.label.padEnd(15)} | ${String(m.assMB).padStart(7)} | ${String(m.genMs).padStart(5)} | ` +
        `${String(m.nodeHeapMB).padStart(11)} | ${String(m.nodeRssMB).padStart(9)} | ` +
        `${String(m.initMs).padStart(12)} | ${String(m.renderMs).padStart(14)} | ${String(m.ffmpegPeakRssMB).padStart(15)}`
      )
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test(`stress: full exportVideo end-to-end (${PROFILE.name}: ${PROFILE.exportSec}s ${PROFILE.exportW}x${PROFILE.exportH}@${PROFILE.exportFps}, cursor fx on)`, {
  timeout: PROFILE.timeoutMs,
  skip: !ENABLED
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'santy-stress-export-'))
  try {
    const src = join(dir, 'src.mp4')
    // Uniform source: fast to generate/encode, isolates the cursor-overhead cost.
    runFfmpeg([
      '-f', 'lavfi', '-i', `color=c=0x202020:duration=${PROFILE.exportSec}:size=${PROFILE.exportW}x${PROFILE.exportH}:rate=${PROFILE.exportFps}`,
      '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-y', src
    ])

    const duration = PROFILE.exportSec
    const trace = syntheticTrace(duration, PROFILE.exportFps, PROFILE.exportW, PROFILE.exportH)
    const meta: ProjectMeta = {
      id: 'stress',
      name: 'stress',
      createdAt: 0,
      videoPath: src,
      duration,
      width: PROFILE.exportW,
      height: PROFILE.exportH,
      fps: PROFILE.exportFps,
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
      width: PROFILE.exportW,
      height: PROFILE.exportH,
      fps: PROFILE.exportFps,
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
    const expectedFrames = duration * PROFILE.exportFps
    console.log(
      `\n=== full export ${PROFILE.name} (${PROFILE.exportW}x${PROFILE.exportH}@${PROFILE.exportFps}, ${duration}s, cursor fx on) ===\n` +
      `  wall time: ${(wallMs / 1000).toFixed(1)}s | output: ${sizeMB} MB\n` +
      `  output duration: ${dur.toFixed(2)}s (expected ~${duration}s) | frames: ${frames} (expected ~${expectedFrames})`
    )

    // Duration accuracy: exported length and frame count must match the edited
    // timeline within the profile tolerance (1%). A drift beyond this signals
    // frame-rate / concat / speed-filter misbehavior on long timelines.
    assert.ok(dur > 0, 'exported file should have a readable duration')
    const durErr = Math.abs(dur - duration) / duration
    assert.ok(durErr < PROFILE.durationTol, `export duration error ${(durErr * 100).toFixed(2)}% >= ${(PROFILE.durationTol * 100).toFixed(0)}% (expected ~${duration}s, got ${dur.toFixed(2)}s)`)
    assert.ok(
      frames >= expectedFrames * (1 - PROFILE.durationTol) && frames <= expectedFrames * (1 + PROFILE.durationTol),
      `expected ~${expectedFrames} frames (±${(PROFILE.durationTol * 100).toFixed(0)}%), got ${frames}`
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})