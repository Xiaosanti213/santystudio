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
    return net.fetch(pathToFileURL(filePath).toString())
  })
}