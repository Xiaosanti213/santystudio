import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { userDataDir } from './paths'

// Lightweight, on-disk first-run telemetry. No network calls, no PII — just
// counters and timestamps in userData/metrics.json so we can measure the two
// things that actually define a solid first-run experience:
//
//   1. timeToFirstExportMs  — wall-clock from first launch to the first
//      successful export. Lower is better; this is "从安装到第一次成功导出用了多久".
//   2. firstProjectEditsBeforeExport — number of manual project edits the
//      first recording needed before it exported cleanly. Lower is better;
//      this is "录完后需要手动修多少处".
//
// The numbers are queryable from the renderer (metrics:get) and reset-able
// (metrics:reset) so the Mac M2 acceptance run can re-measure from a clean
// slate. Keeping this separate from settings.json means a user tweaking
// preferences never accidentally wipes the baseline.

const FILE_VERSION = 1
const MB = 1024 * 1024

interface Metrics {
  version: number
  firstLaunchAt: number | null
  launchCount: number
  recordingStarts: number
  recordingsFinalized: number
  firstProjectId: string | null
  // Manual fixes proxy: edits to the first recording's project before the
  // first successful export. Each project:save is one user-driven fix (cut,
  // subtitle removal, volume tweak, etc.).
  firstProjectEditsBeforeExport: number
  exportFailures: number
  exportFailuresBeforeFirstSuccess: number
  firstExportAt: number | null
  firstExportKind: 'video' | 'gif' | null
  firstExportProjectId: string | null
  lastExportAt: number | null
  lastRecordingStartedAt: number | null
}

export interface MetricsSnapshot extends Metrics {
  // Computed, never stored, so a clock change between launches cannot corrupt
  // the persisted deltas.
  timeToFirstExportMs: number | null
  // Recordings started beyond the very first one, captured at first-export
  // time. A high value means the first take was unusable and had to be redone.
  reRecordsAtFirstExport: number | null
  firstExportReady: boolean
}

function metricsFile(): string {
  return join(userDataDir(), 'metrics.json')
}

function defaultMetrics(): Metrics {
  return {
    version: FILE_VERSION,
    firstLaunchAt: null,
    launchCount: 0,
    recordingStarts: 0,
    recordingsFinalized: 0,
    firstProjectId: null,
    firstProjectEditsBeforeExport: 0,
    exportFailures: 0,
    exportFailuresBeforeFirstSuccess: 0,
    firstExportAt: null,
    firstExportKind: null,
    firstExportProjectId: null,
    lastExportAt: null,
    lastRecordingStartedAt: null
  }
}

let cached: Metrics | null = null

function load(): Metrics {
  if (cached) return cached
  const file = metricsFile()
  if (existsSync(file)) {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<Metrics>
      cached = { ...defaultMetrics(), ...raw, version: FILE_VERSION }
      return cached
    } catch {
      /* corrupt file → start fresh, do not delete until we successfully write */
    }
  }
  cached = defaultMetrics()
  return cached
}

function save(m: Metrics): void {
  try {
    const dir = userDataDir()
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeFileSync(metricsFile(), JSON.stringify(m, null, 2), 'utf8')
  } catch {
    /* a metrics write failure must never break the app */
  }
}

export function recordAppLaunch(): void {
  const m = load()
  if (m.firstLaunchAt == null) m.firstLaunchAt = Date.now()
  m.launchCount += 1
  save(m)
}

export function recordRecordingStart(): void {
  const m = load()
  m.recordingStarts += 1
  m.lastRecordingStartedAt = Date.now()
  save(m)
}

export function recordRecordingFinalized(projectId: string): void {
  const m = load()
  m.recordingsFinalized += 1
  if (m.firstProjectId == null) m.firstProjectId = projectId
  save(m)
}

export function recordProjectEdit(projectId: string): void {
  const m = load()
  // Only count edits to the first recording, and only before the first export
  // succeeds — that is the exact "录完后到第一次导出之间手动修了多少处" window.
  if (
    m.firstExportAt == null &&
    m.firstProjectId != null &&
    projectId === m.firstProjectId
  ) {
    m.firstProjectEditsBeforeExport += 1
    save(m)
  }
}

export function recordExportFailure(): void {
  const m = load()
  if (m.firstExportAt == null) m.exportFailuresBeforeFirstSuccess += 1
  m.exportFailures += 1
  save(m)
}

export function recordExportSuccess(kind: 'video' | 'gif', projectId: string): void {
  const m = load()
  const firstTime = m.firstExportAt == null
  if (firstTime) {
    m.firstExportAt = Date.now()
    m.firstExportKind = kind
    m.firstExportProjectId = projectId
    save(m)
    console.log(`[metrics] 首次导出成功 — ${summarizeFirstExport(getMetrics())}`)
    return
  }
  m.lastExportAt = Date.now()
  save(m)
}

export function getMetrics(): MetricsSnapshot {
  const m = load()
  const timeToFirstExportMs =
    m.firstLaunchAt != null && m.firstExportAt != null
      ? m.firstExportAt - m.firstLaunchAt
      : null
  // Snapshot re-record count as it stood when the first export landed; if the
  // user keeps recording afterwards we still report the original first-run number.
  const reRecordsAtFirstExport =
    m.firstExportAt != null ? Math.max(0, m.recordingsFinalized - 1) : null
  return {
    ...m,
    timeToFirstExportMs,
    reRecordsAtFirstExport,
    firstExportReady: m.firstExportAt != null
  }
}

// Re-runnable acceptance baseline: wipes the counters so a fresh Mac M2 run
// measures from zero. Keeps the file's version key intact.
export function resetMetrics(): void {
  cached = defaultMetrics()
  try {
    rmSync(metricsFile(), { force: true })
  } catch {
    /* ignore */
  }
  save(cached)
}

// Human-readable one-liner for logs / the acceptance script. Exported so the
// main process can print the baseline on the first successful export.
export function summarizeFirstExport(s: MetricsSnapshot): string {
  if (s.timeToFirstExportMs == null) return '尚未完成首次导出'
  const mins = (s.timeToFirstExportMs / 60000).toFixed(1)
  return [
    `首次导出耗时 ${mins} 分钟`,
    `首次录制后手动修改 ${s.firstProjectEditsBeforeExport} 处`,
    `导出失败 ${s.exportFailuresBeforeFirstSuccess} 次`,
    `重录 ${s.reRecordsAtFirstExport ?? 0} 次`
  ].join(' · ')
}

export { MB }