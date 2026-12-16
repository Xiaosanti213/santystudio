// Shared project-name sanitisation. The renderer uses it for live feedback; the
// main process re-applies it as the source of truth so a blank/whitespace name
// can never be persisted.
export function sanitizeProjectName(name: unknown): string {
  if (typeof name !== 'string') return ''
  return name.replace(/\s+/g, ' ').trim()
}

/** Strip characters that are illegal in file/directory names on Windows/macOS. */
export function sanitizeFileName(name: unknown): string {
  const base = sanitizeProjectName(name).replace(/[\\/:*?"<>|]+/g, '_')
  return base || 'project'
}