import { app } from 'electron'
import { mkdirSync, existsSync } from 'fs'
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