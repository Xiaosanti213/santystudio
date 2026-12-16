import { mkdtempSync, statSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildCursorAss } from './src/main/ffmpeg.ts'
import type { MousePoint } from './src/shared/types.ts'

const dir = mkdtempSync(join(tmpdir(), 'santy-stress-'))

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

interface Result {
  label: string
  duration: number
  fps: number
  w: number
  h: number
  frames: number
  genMs: number
  peakHeapMB: number
  fileMB: number
  dialogueLines: number
}

const results: Result[] = []

for (const cfg of [
  { dur: 600, fps: 30, w: 1920, h: 1080, label: '10min 1080p30' },
  { dur: 600, fps: 60, w: 1920, h: 1080, label: '10min 1080p60' },
  { dur: 600, fps: 60, w: 3840, h: 2160, label: '10min 4K60' }
]) {
  const mouse = movingMouse(cfg.dur, cfg.fps)
  let peakHeap = 0
  const iv = setInterval(() => {
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed)
  }, 20)
  const t0 = performance.now()
  const path = buildCursorAss(mouse, cfg.w, cfg.h, dir, true, true, true, cfg.dur, cfg.fps)
  const genMs = performance.now() - t0
  clearInterval(iv)
  if (!path) throw new Error('buildCursorAss returned null')
  const stat = statSync(path)
  const content = readFileSync(path, 'utf8')
  const dialogueLines = (content.match(/^Dialogue:/gm) || []).length
  results.push({
    label: cfg.label,
    duration: cfg.dur,
    fps: cfg.fps,
    w: cfg.w,
    h: cfg.h,
    frames: Math.ceil(cfg.dur * cfg.fps),
    genMs: Math.round(genMs),
    peakHeapMB: Math.round(peakHeap / 1048576),
    fileMB: +(stat.size / 1048576).toFixed(1),
    dialogueLines
  })
  console.log(
    `${cfg.label}: frames=${results.at(-1)!.frames} ` +
    `gen=${results.at(-1)!.genMs}ms peakHeap=${results.at(-1)!.peakHeapMB}MB ` +
    `file=${results.at(-1)!.fileMB}MB lines=${results.at(-1)!.dialogueLines}`
  )
  rmSync(path, { force: true })
}

const csv = [
  'label,frames,genMs,peakHeapMB,fileMB,dialogueLines',
  ...results.map((r) => [r.label, r.frames, r.genMs, r.peakHeapMB, r.fileMB, r.dialogueLines].join(','))
].join('\n')
console.log('\n--- CSV ---')
console.log(csv)

rmSync(dir, { recursive: true, force: true })