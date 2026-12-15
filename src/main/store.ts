import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { projectsDir, projectPath } from './paths'
import type { ProjectMeta } from '../shared/types'

export function saveProject(meta: ProjectMeta): void {
  const dir = projectPath(meta.id)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'project.json'), JSON.stringify(meta, null, 2), 'utf8')
}

export function loadProject(id: string): ProjectMeta | null {
  const file = join(projectPath(id), 'project.json')
  if (!existsSync(file)) return null
  return JSON.parse(readFileSync(file, 'utf8')) as ProjectMeta
}

export function listProjects(): ProjectMeta[] {
  const base = projectsDir()
  if (!existsSync(base)) return []
  const out: ProjectMeta[] = []
  for (const id of readdirSync(base)) {
    const file = join(base, id, 'project.json')
    if (existsSync(file)) {
      try {
        out.push(JSON.parse(readFileSync(file, 'utf8')) as ProjectMeta)
      } catch {
        /* ignore */
      }
    }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt)
}

export function deleteProject(id: string): void {
  const dir = projectPath(id)
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
}