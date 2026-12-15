export function toMediaUrl(filePath: string): string {
  return `santy-media://${encodeURIComponent(filePath)}`
}