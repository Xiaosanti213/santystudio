import { mkdtempSync, statSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawn } from 'node:child_process'
import ffmpegStatic from 'ffmpeg-static'
import { buildCursorAss } from './src/main/ffmpeg.ts'
import type { MousePoint } from './src/shared/types.ts'

const bin = (ffmpegStatic as unknown as string) || 'ffmpeg'
const dir = mkdtempSync(join(tmpdir(), 'santy-stress2-'))
const assDir = join(dir, 'assout')
import { mkdirSync } from 'node:fs'
mkdirSync(assDir, { recursive: true })

function movingMouse(durationSec: number, hz: number): MousePoint[] {
  const n = Math.floor(durationSec * hz)
  const pts: MousePoint[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / hz
    const phase = t * 0.5
    pts.push({
      t: t * 1000,
      x: 0.5 + 0.35 * Math.sin(phase),
      y: 0.5 + 0.3 * Math.cos(phase * 1.3)
    })
  }
  return pts
}

function escapeFilterPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/:/g, '\\:')
}
function quotedFilterPath(p: string): string {
  return `'${escapeFilterPath(p)}'`
}

// Poll a child process peak working set (Windows) via PowerShell Get-Process
// (wmic was removed in recent Windows builds). Failures are swallowed so a
// missing probe never aborts the stress run.
function pollPeakMem(pid: number, onSample: (bytes: number) => void): () => void {
  let stopped = false
  const tick = () => {
    if (stopped) return
    const r = spawn(
      'powershell.exe',
      ['-NoProfile', '-Command', `try { (Get-Process -Id ${pid} -ErrorAction Stop).WorkingSet64 } catch { 0 }`],
      { windowsHide: true }
    )
    let out = ''
    r.stdout.on('data', (d) => (out += d.toString()))
    r.on('error', () => {})
    r.on('close', () => {
      const m = out.match(/(\d+)/)
      if (m) {
        const v = parseInt(m[1], 10)
        if (v > 0) onSample(v)
      }
      if (!stopped) setTimeout(tick, 1000)
    })
  }
  tick()
  return () => {
    stopped = true
  }
}

async function runFfmpeg(assPath: string, w: number, h: number, fps: number, dur: number, timeoutMs: number): Promise<{
  ok: boolean
  initMs: number
  totalMs: number
  peakRSSMB: number
  lastFrame: number
  reason: string
}> {
  return new Promise((resolve) => {
    const src = `color=c=black:s=${w}x${h}:d=${dur}:r=${fps}`
    const vf = `ass=filename=${quotedFilterPath(assPath)}`
    const args = ['-y', '-hide_banner', '-f', 'lavfi', '-i', src, '-vf', vf, '-f', 'null', '-']
    const proc = spawn(bin, args, { windowsHide: true })
    let peakRSS = 0
    let lastFrame = 0
    let firstFrameAt = -1
    const t0 = Date.now()
    const stopPoll = pollPeakMem(proc.pid!, (b) => {
      peakRSS = Math.max(peakRSS, b)
    })
    let err = ''
    proc.stderr.on('data', (d) => {
      const s = d.toString()
      err += s
      const m = s.match(/frame=\s*(\d+)/)
      if (m) {
        lastFrame = Math.max(lastFrame, parseInt(m[1], 10))
        if (firstFrameAt < 0) firstFrameAt = Date.now() - t0
      }
    })
    let done = false
    const finish = (ok: boolean, reason: string) => {
      if (done) return
      done = true
      stopPoll()
      try { proc.kill() } catch {}
      resolve({
        ok,
        initMs: firstFrameAt < 0 ? -1 : firstFrameAt,
        totalMs: Date.now() - t0,
        peakRSSMB: Math.round(peakRSS / 1048576),
        lastFrame,
        reason
      })
    }
    const timer = setTimeout(() => finish(false, `timeout after ${timeoutMs}ms`), timeoutMs)
    proc.on('error', (e) => finish(false, `spawn error: ${e.message}`))
    proc.on('close', (code) => {
      clearTimeout(timer)
      finish(code === 0, `exit ${code}` + (code !== 0 ? `: ${err.slice(-400)}` : ''))
    })
  })
}

const cases = [
  { dur: 600, fps: 60, w: 3840, h: 2160, label: '10min 4K60' },
  { dur: 600, fps: 30, w: 1920, h: 1080, label: '10min 1080p30' }
]

for (const c of cases) {
  const mouse = movingMouse(c.dur, c.fps)
  const memBefore = process.memoryUsage()
  const tg = Date.now()
  const assPath = buildCursorAss(mouse, c.w, c.h, assDir, true, true, true, c.dur, c.fps)
  const genMs = Date.now() - tg
  const memAfter = process.memoryUsage()
  const fileMB = +(statSync(assPath!).size / 1048576).toFixed(1)
  console.log(`\n=== ${c.label} ===`)
  console.log(`  ASS file: ${fileMB} MB, frames=${Math.ceil(c.dur * c.fps)}`)
  console.log(`  generate: ${genMs} ms | heapUsed before=${(memBefore.heapUsed / 1048576).toFixed(0)}MB after=${(memAfter.heapUsed / 1048576).toFixed(0)}MB | rss before=${(memBefore.rss / 1048576).toFixed(0)}MB after=${(memAfter.rss / 1048576).toFixed(0)}MB`)

  const res = await runFfmpeg(assPath!, c.w, c.h, c.fps, c.dur, 600_000)
  console.log(`  ffmpeg: ok=${res.ok} reason=${res.reason}`)
  console.log(`  init(first-frame)=${res.initMs}ms total=${res.totalMs}ms peakRSS=${res.peakRSSMB}MB frames=${res.lastFrame}`)
  rmSync(assPath!, { force: true })
}

rmSync(dir, { recursive: true, force: true })
console.log('\nDONE')