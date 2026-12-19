import { protocol } from 'electron'
import { createReadStream, statSync } from 'fs'
import { Readable } from 'stream'

export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'santy-media',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        bypassCSP: true
      }
    }
  ])
}

// 正确支持 HTTP Range：<video> 拖动/seek 依赖 206 Partial Content。
// net.fetch(file://) 会忽略 Range 头、始终返回 200 全文件，导致 Chromium 无法 seek，
// 表现为"点进度条播放头动了，但一播放就回到开头"。这里改为手动解析 Range 并返回字节区间。
function mimeFor(filePath: string): string {
  const ext = filePath.toLowerCase().split('.').pop()
  if (ext === 'mp4' || ext === 'm4v') return 'video/mp4'
  if (ext === 'webm') return 'video/webm'
  if (ext === 'mp3') return 'audio/mpeg'
  if (ext === 'm4a' || ext === 'aac') return 'audio/mp4'
  if (ext === 'wav') return 'audio/wav'
  if (ext === 'png') return 'image/png'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'gif') return 'image/gif'
  return 'application/octet-stream'
}

export function setupMediaProtocol(): void {
  protocol.handle('santy-media', (request) => {
    const raw = request.url.slice('santy-media://'.length)
    const filePath = decodeURIComponent(raw)
    let size: number
    try {
      size = statSync(filePath).size
    } catch {
      return new Response('Not Found', { status: 404 })
    }

    const mime = mimeFor(filePath)
    const range = request.headers.get('range')

    if (!range) {
      // 无 Range：返回完整文件（带 Accept-Ranges 告知可分段，便于后续 seek）。
      const stream = createReadStream(filePath)
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Content-Length': String(size),
          'Accept-Ranges': 'bytes'
        }
      })
    }

    // 解析 bytes=start-end / bytes=start- / bytes=-suffix
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
    if (!match) {
      return new Response('Invalid Range', {
        status: 416,
        headers: { 'Content-Range': `bytes */${size}` }
      })
    }

    let start: number
    let end: number
    const [, g1, g2] = match
    if (g1 === '' && g2 === '') {
      return new Response('Invalid Range', {
        status: 416,
        headers: { 'Content-Range': `bytes */${size}` }
      })
    } else if (g1 === '') {
      // suffix: bytes=-N 表示最后 N 字节
      const suffix = parseInt(g2, 10)
      if (suffix <= 0 || suffix > size) {
        return new Response('Invalid Range', {
          status: 416,
          headers: { 'Content-Range': `bytes */${size}` }
        })
      }
      start = size - suffix
      end = size - 1
    } else {
      start = parseInt(g1, 10)
      end = g2 === '' ? size - 1 : parseInt(g2, 10)
    }

    if (isNaN(start) || isNaN(end) || start > end || start >= size) {
      return new Response('Range Not Satisfiable', {
        status: 416,
        headers: { 'Content-Range': `bytes */${size}` }
      })
    }
    end = Math.min(end, size - 1)
    const chunkSize = end - start + 1

    const stream = createReadStream(filePath, { start, end })
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: 206,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(chunkSize),
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Accept-Ranges': 'bytes'
      }
    })
  })
}
