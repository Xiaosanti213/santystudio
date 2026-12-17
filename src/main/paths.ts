import { app } from 'electron'
import { mkdirSync, existsSync, statfsSync } from 'fs'
import { join } from 'path'

export function userDataDir(): string {
  return app.getPath('userData')
}

export function recordingsDir(): string {
  return join(userDataDir(), 'recordings')
}

export function projectsDir(): string {
  return join(userDataDir(), 'projects')
}

export function modelsDir(): string {
  return join(userDataDir(), 'models')
}

export function ensureDataDirs(): void {
  for (const dir of [recordingsDir(), projectsDir(), modelsDir()]) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  }
}

export function projectPath(projectId: string): string {
  return join(projectsDir(), projectId)
}

// Free bytes available to a non-root user on the volume holding `dir`. The
// single biggest cause of a long recording silently dying mid-take is the disk
// filling up, so the recorder polls this while a session is live and the
// readiness probe surfaces it before the user hits record. Returns null on any
// failure (missing dir, unsupported platform) rather than throwing, so callers
// never crash on a probe error.
export function freeBytesOn(dir: string): number | null {
  try {
    const s = statfsSync(dir)
    return Number(s.bavail) * Number(s.bsize)
  } catch {
    return null
  }
}