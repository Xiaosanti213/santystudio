import { randomUUID } from 'crypto'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { extname, isAbsolute, join, relative, resolve } from 'path'
import { projectsDir, projectPath } from './paths'
import { normalizeProject } from '../shared/defaults'
import { sanitizeProjectName } from '../shared/project-name'
import type { MediaField, MediaStatusEntry, PackageResult, ProjectMeta } from '../shared/types'

/** Media fields whose backing files may live outside the project directory. */
const MEDIA_FIELDS: { field: MediaField; label: string }[] = [
  { field: 'videoPath', label: '主视频' },
  { field: 'cameraPath', label: '摄像头视频' },
  { field: 'musicPath', label: '背景音乐' }
]

/** Sidecar JSON data files recorded alongside the video (mouse/key tracking). */
const DATA_FIELDS = ['mousePath', 'keyPath'] as const

type PathField = MediaField | (typeof DATA_FIELDS)[number]

function getPath(meta: ProjectMeta, field: PathField): string | undefined {
  return (meta as Record<PathField, string | undefined>)[field]
}

function setPath(meta: ProjectMeta, field: PathField, value: string): void {
  (meta as Record<PathField, string | undefined>)[field] = value
}

/** Resolve a stored path to absolute, resolving relative paths against `base`. */
function absPath(p: string | undefined, base: string): string {
  if (!p) return ''
  return isAbsolute(p) ? p : resolve(base, p)
}

/** After reading project.json, turn any relative paths absolute against the project dir. */
function resolveProjectPaths(meta: ProjectMeta, dir: string): ProjectMeta {
  const next = { ...meta }
  for (const { field } of MEDIA_FIELDS) {
    const v = getPath(next, field)
    if (v && !isAbsolute(v)) setPath(next, field, resolve(dir, v))
  }
  for (const field of DATA_FIELDS) {
    const v = getPath(next, field)
    if (v && !isAbsolute(v)) setPath(next, field, resolve(dir, v))
  }
  return next
}

/**
 * Write a JSON file atomically: serialize to a temp sibling first, then rename
 * it into place. rename is atomic on the same filesystem, so a crash, power
 * loss or full disk in the middle of a large write can never leave a
 * half-written project.json — the previous valid file stays intact and
 * loadProject never reads a corrupt document. This matters for long recordings
 * whose project.json carries tens of thousands of mouse/key samples, where a
 * plain writeFileSync can be interrupted mid-stream.
 */
function writeJsonAtomic(file: string, data: unknown): void {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    renameSync(tmp, file)
  } catch (e) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      // best-effort cleanup; a stray .tmp is harmless next to a valid file
    }
    throw e
  }
}

export function saveProject(meta: ProjectMeta): void {
  const dir = projectPath(meta.id)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeJsonAtomic(join(dir, 'project.json'), meta)
}

export function loadProject(id: string): ProjectMeta | null {
  const dir = projectPath(id)
  const file = join(dir, 'project.json')
  if (!existsSync(file)) return null
  try {
    const meta = normalizeProject(JSON.parse(readFileSync(file, 'utf8')))
    return resolveProjectPaths(meta, dir)
  } catch {
    return null
  }
}

export function listProjects(): ProjectMeta[] {
  const base = projectsDir()
  if (!existsSync(base)) return []
  const out: ProjectMeta[] = []
  for (const id of readdirSync(base)) {
    const dir = join(base, id)
    const file = join(dir, 'project.json')
    if (existsSync(file)) {
      try {
        const meta = normalizeProject(JSON.parse(readFileSync(file, 'utf8')))
        out.push(resolveProjectPaths(meta, dir))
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

export function renameProject(id: string, name: string): ProjectMeta | null {
  const meta = loadProject(id)
  if (!meta) return null
  const clean = sanitizeProjectName(name)
  if (!clean) return null
  const updated: ProjectMeta = { ...meta, name: clean }
  saveProject(updated)
  return updated
}

/** Directory inside a project where collected/imported media files are kept. */
export function projectMediaDir(id: string): string {
  return join(projectPath(id), 'media')
}

/** Report existence + self-contained status of every media file for a project. */
export function mediaStatus(meta: ProjectMeta): MediaStatusEntry[] {
  const projDir = projectPath(meta.id)
  return MEDIA_FIELDS.map(({ field, label }) => {
    const path = absPath(getPath(meta, field), projDir)
    const exists = !!path && existsSync(path)
    const internal = !!path && path.startsWith(projDir)
    return { field, label, path, exists, internal }
  })
}

/**
 * Point a media field at a new location. When `copyIntoProject` is true the
 * chosen file is copied into the project's media/ folder so the project no
 * longer depends on the original source path.
 */
export function relocateMedia(
  id: string,
  field: MediaField,
  newPath: string,
  copyIntoProject = false
): ProjectMeta | null {
  const meta = loadProject(id)
  if (!meta) return null
  if (!existsSync(newPath)) throw new Error('所选文件不存在')
  let target = newPath
  if (copyIntoProject) {
    mkdirSync(projectMediaDir(id), { recursive: true })
    const dest = join(projectMediaDir(id), `${field}${extname(newPath) || ''}`)
    copyFileSync(newPath, dest)
    target = dest
  }
  setPath(meta, field, target)
  saveProject(meta)
  return meta
}

/**
 * Copy every media/data file that lives outside the project directory into the
 * project directory and rewrite the stored paths, making the project
 * self-contained (no dependency on external source files).
 */
export function consolidateProject(id: string): ProjectMeta | null {
  const meta = loadProject(id)
  if (!meta) return null
  const projDir = projectPath(id)
  const mediaDir = projectMediaDir(id)
  let changed = false

  const collectMedia = (field: MediaField): void => {
    const raw = getPath(meta, field)
    if (!raw) return
    const abs = absPath(raw, projDir)
    if (!abs || !existsSync(abs) || abs.startsWith(projDir)) return
    mkdirSync(mediaDir, { recursive: true })
    const dest = join(mediaDir, `${field}${extname(abs) || ''}`)
    if (abs !== dest) copyFileSync(abs, dest)
    setPath(meta, field, dest)
    changed = true
  }
  for (const { field } of MEDIA_FIELDS) collectMedia(field)

  const collectData = (field: (typeof DATA_FIELDS)[number]): void => {
    const raw = getPath(meta, field)
    if (!raw) return
    const abs = absPath(raw, projDir)
    if (!abs || !existsSync(abs) || abs.startsWith(projDir)) return
    const dest = join(projDir, field === 'mousePath' ? 'mouse.json' : 'keys.json')
    if (abs !== dest) copyFileSync(abs, dest)
    setPath(meta, field, dest)
    changed = true
  }
  for (const field of DATA_FIELDS) collectData(field)

  if (changed) saveProject(meta)
  return meta
}

function countFiles(dir: string): number {
  let count = 0
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) count += countFiles(full)
    else count++
  }
  return count
}

/**
 * Export a self-contained copy of the project to `destDir`. All media/data
 * paths inside the copied project.json are rewritten to be relative to
 * `destDir`, so the folder can be moved, backed up or shared and reopened via
 * importProjectPackage on any machine.
 */
export function packageProject(id: string, destDir: string): PackageResult {
  const meta = loadProject(id)
  if (!meta) throw new Error('项目不存在')
  const consolidated = consolidateProject(id) ?? meta
  const projDir = projectPath(id)

  rmSync(destDir, { recursive: true, force: true })
  mkdirSync(destDir, { recursive: true })
  cpSync(projDir, destDir, { recursive: true })

  const packaged = { ...consolidated }
  const makeRelative = (field: PathField): void => {
    const v = getPath(packaged, field)
    if (!v) return
    const abs = absPath(v, projDir)
    if (abs && isAbsolute(abs) && abs.startsWith(projDir)) {
      setPath(packaged, field, relative(projDir, abs).split('\\').join('/'))
    }
  }
  for (const { field } of MEDIA_FIELDS) makeRelative(field)
  for (const field of DATA_FIELDS) makeRelative(field)
  writeJsonAtomic(join(destDir, 'project.json'), packaged)

  return { destDir, fileCount: countFiles(destDir) }
}

/**
 * Import a packaged project folder (produced by packageProject) as a new
 * project, copying it into the app's projects directory and turning its
 * relative paths back into absolute ones.
 */
export function importProjectPackage(srcDir: string): ProjectMeta {
  const file = join(srcDir, 'project.json')
  if (!existsSync(file)) throw new Error('所选文件夹不是有效的项目包')
  const raw = normalizeProject(JSON.parse(readFileSync(file, 'utf8')))
  const resolved = resolveProjectPaths(raw, srcDir)

  const newId = randomUUID()
  const newDir = projectPath(newId)
  mkdirSync(newDir, { recursive: true })
  cpSync(srcDir, newDir, { recursive: true })

  const imported = { ...resolved, id: newId }
  const absolutize = (field: PathField): void => {
    const v = getPath(imported, field)
    if (!v) return
    if (!isAbsolute(v)) {
      setPath(imported, field, resolve(newDir, v))
    } else if (v.startsWith(srcDir)) {
      setPath(imported, field, join(newDir, relative(srcDir, v)))
    }
  }
  for (const { field } of MEDIA_FIELDS) absolutize(field)
  for (const field of DATA_FIELDS) absolutize(field)
  saveProject(imported)
  return imported
}

/** Whether the project still references any file outside the project directory. */
export function isProjectSelfContained(meta: ProjectMeta): boolean {
  const projDir = projectPath(meta.id)
  const allFields: PathField[] = [...MEDIA_FIELDS.map((f) => f.field), ...DATA_FIELDS]
  return allFields.every((field) => {
    const p = getPath(meta, field)
    if (!p) return true
    return absPath(p, projDir).startsWith(projDir)
  })
}