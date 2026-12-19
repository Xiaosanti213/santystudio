import { net, protocol } from 'electron'
import { pathToFileURL } from 'url'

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

export function setupMediaProtocol(): void {
  protocol.handle('santy-media', (request) => {
    const raw = request.url.slice('santy-media://'.length)
    const filePath = decodeURIComponent(raw)
    // 转发浏览器发出的 Range 请求头：<video> 加载/拖动 mp4 依赖 206 响应。
    // 不转发时 Chromium 可能判定媒体不可加载并触发 onError。
    return net.fetch(pathToFileURL(filePath).toString(), { headers: request.headers })
  })
}