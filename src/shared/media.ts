export function toMediaUrl(filePath: string): string {
  // 必须把路径放进 pathname（三斜杠），不能整体 encode 后塞进 host 位。
  // `santy-media://%2FUsers...` 会让 Chromium 把整条路径当 host 解析，
  // 导致请求在到达 protocol.handle 前就被拒绝，<video> 直接 onError。
  return `santy-media://${filePath.split('/').map(encodeURIComponent).join('/')}`
}