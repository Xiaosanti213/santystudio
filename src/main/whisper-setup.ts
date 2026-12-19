import https from 'https'
import http from 'http'
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'fs'
import { dirname, join } from 'path'
import { spawn, execSync } from 'child_process'
import { modelsDir } from './paths'
import { resolveBrewPath } from '../shared/brew-path'
import { loadSettings, saveSettings } from './settings'
import {
  assessWhisperSetup,
  modelDownloadUrl,
  modelFilename,
  modelMirrors,
  isValidWhisperModel,
  type WhisperDownloadProgress,
  type WhisperInstallResult,
  type WhisperModel,
  type WhisperSetupReport
} from '../shared/whisper-setup'

// The binary name whisper.cpp installs under differs by OS; this also matches
// the default the transcribe runner tries when no absolute path is configured.
function defaultBinName(): string {
  return process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cpp'
}

function which(bin: string): string | null {
  try {
    const out = execSync(process.platform === 'win32' ? `where ${bin}` : `command -v ${bin}`, {
      encoding: 'utf8'
    })
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || null
  } catch {
    return null
  }
}

function brewPrefix(): string | null {
  const brew = resolveBrewPath()
  if (!brew) return null
  try {
    return execSync(`${brew} --prefix`, { encoding: 'utf8' }).trim()
  } catch {
    return null
  }
}

function hasBrew(): boolean {
  return resolveBrewPath() !== null
}

function safeSize(p: string): number {
  try {
    return statSync(p).size
  } catch {
    return 0
  }
}

// Snapshot of the current whisper readiness. Called on demand from IPC; cheap
// enough to call every time the Settings/Editor panel mounts.
export function checkWhisperSetup(): WhisperSetupReport {
  const s = loadSettings()
  const model = (isValidWhisperModel(s.whisperModel) ? s.whisperModel : 'base') as WhisperModel
  const modelPath = join(modelsDir(), modelFilename(model))
  const configuredBin = s.whisperBin || ''
  return assessWhisperSetup({
    platform: process.platform,
    configuredBin,
    configuredBinExists: configuredBin.length > 0 && existsSync(configuredBin),
    defaultBinOnPath: which(defaultBinName()),
    model,
    modelPath,
    modelExists: existsSync(modelPath),
    modelSizeBytes: existsSync(modelPath) ? safeSize(modelPath) : 0,
    hasBrew: process.platform === 'darwin' ? hasBrew() : false
  })
}

// Follow up to 8 redirects (HF resolve → 302 → CDN), stream to a .part file,
// then atomically rename. Emits progress via the callback roughly every 300ms
// and on completion/error. Zero third-party deps — same approach as
// scripts/setup.mjs, but lives in the app so end users get it without running
// any script.
function downloadToFile(
  url: string,
  dest: string,
  model: WhisperModel | string,
  mirror: string,
  onProgress?: (p: WhisperDownloadProgress) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    mkdirSync(dirname(dest), { recursive: true })
    const tmp = `${dest}.part`
    if (existsSync(tmp)) rmSync(tmp, { force: true })

    const start = Date.now()
    let lastPrint = 0

    const emit = (received: number, total: number | null, extra: Partial<WhisperDownloadProgress> = {}): void => {
      const now = Date.now()
      if (!extra.finished && !extra.error && now - lastPrint < 300) return
      lastPrint = now
      onProgress?.({
        model,
        mirror,
        receivedBytes: received,
        totalBytes: total,
        percent: total && total > 0 ? Math.round((received / total) * 100) : null,
        ...extra
      })
      void start
    }

    const doRequest = (u: string, redirects: number): void => {
      if (redirects > 8) {
        reject(new Error('下载重定向次数过多'))
        return
      }
      const lib = u.startsWith('https') ? https : http
      const req = lib.get(u, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode ?? 0) && res.headers.location) {
          res.resume()
          doRequest(new URL(res.headers.location, u).href, redirects + 1)
          return
        }
        if (res.statusCode !== 200) {
          res.resume()
          reject(new Error(`HTTP ${res.statusCode} 下载失败`))
          return
        }
        const total = parseInt(res.headers['content-length'] || '0', 10) || null
        let got = 0
        const file = createWriteStream(tmp)
        res.on('data', (chunk: Buffer) => {
          got += chunk.length
          file.write(chunk)
          emit(got, total)
        })
        res.on('end', () => {
          file.end(() => {
            if (existsSync(dest)) rmSync(dest, { force: true })
            renameSync(tmp, dest)
            emit(got, total, { finished: true })
            resolve()
          })
        })
        res.on('error', (e) => {
          file.destroy()
          reject(e)
        })
        file.on('error', (e) => {
          res.destroy()
          reject(e)
        })
      })
      req.on('error', reject)
      req.setTimeout(120000, () => req.destroy(new Error('下载超时')))
    }
    doRequest(url, 0)
  })
}

// Download the model, trying each mirror in order. The first success wins;
// failures are retried on the next mirror. Returns the mirror that served it.
export async function downloadModel(
  model: WhisperModel,
  onProgress?: (p: WhisperDownloadProgress) => void
): Promise<{ mirror: string; modelPath: string }> {
  if (!isValidWhisperModel(model)) throw new Error(`不支持的模型: ${model}`)
  const dest = join(modelsDir(), modelFilename(model))
  const mirrors = modelMirrors()
  let lastErr: unknown
  for (const mirror of mirrors) {
    try {
      await downloadToFile(modelDownloadUrl(model, mirror), dest, model, mirror, onProgress)
      return { mirror, modelPath: dest }
    } catch (e) {
      lastErr = e
      const part = `${dest}.part`
      if (existsSync(part)) rmSync(part, { force: true })
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('模型下载失败')
}

// Install whisper-cpp via Homebrew on macOS and persist the absolute path into
// settings (the GUI app's PATH does not include /opt/homebrew/bin, so a bare
// `whisper-cpp` would not be found — same reason setup.mjs writes the absolute
// path). Returns a structured result the renderer can render guidance from.
export async function installWhisperBin(): Promise<WhisperInstallResult> {
  if (process.platform !== 'darwin') {
    return { ok: false, reason: '当前平台请手动安装 whisper.cpp，然后在上方「浏览」选择可执行文件。' }
  }
  if (!hasBrew()) {
    return {
      ok: false,
      reason:
        '未检测到 Homebrew。请先到 brew.sh 安装 Homebrew，再点此按钮；或手动 brew install whisper-cpp 后在上方「浏览」选择。'
    }
  }
  const ok = await new Promise<boolean>((resolve) => {
    const proc = spawn(resolveBrewPath() ?? 'brew', ['install', 'whisper-cpp'], { stdio: 'inherit' })
    proc.on('error', () => resolve(false))
    proc.on('close', (code) => resolve(code === 0))
  })
  if (!ok) {
    return { ok: false, reason: 'brew install whisper-cpp 失败，请在终端手动执行后重试。' }
  }
  const prefix = brewPrefix()
  const binPath = prefix ? join(prefix, 'bin', 'whisper-cpp') : null
  if (binPath && existsSync(binPath)) {
    saveSettings({ whisperBin: binPath })
    return { ok: true, binPath }
  }
  return { ok: false, reason: '安装完成但未找到 whisper-cpp，请在上方「浏览」手动选择。' }
}