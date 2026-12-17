#!/usr/bin/env node
// SantyStudio one-shot environment setup.
// Zero third-party deps: runs with plain Node (>= 18), even before `npm install`.
// Idempotent: existing deps are skipped; safe to re-run; failures are retryable.

import { existsSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, statSync, renameSync } from 'fs'
import { join, dirname, basename } from 'path'
import { fileURLToPath } from 'url'
import { homedir, platform, arch } from 'os'
import { spawnSync, execSync } from 'child_process'
import https from 'https'
import http from 'http'
import { createWriteStream } from 'fs'

const APP_NAME_DEFAULT = 'SantyStudio'
const VALID_MODELS = ['tiny', 'base', 'small', 'medium', 'large-v3']
const MODEL_URL_BASE_DEFAULT = 'https://huggingface.co'
const MODEL_REPO = 'ggerganov/whisper.cpp'

// ----------------------------- arg parsing -----------------------------

function parseArgs(argv) {
  const out = {
    model: process.env.SANTY_MODEL || 'base',
    appName: process.env.SANTY_APP_NAME || APP_NAME_DEFAULT,
    modelMirror: process.env.SANTY_MODEL_MIRROR || MODEL_URL_BASE_DEFAULT,
    skipModel: false,
    skipWhisper: false,
    skipBlackHole: false,
    skipIcon: false,
    installBlackHole: false,
    force: false,
    yes: false,
    help: false
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => argv[++i]
    switch (a) {
      case '--model': out.model = next(); break
      case '--app-name': out.appName = next(); break
      case '--model-mirror': out.modelMirror = next(); break
      case '--skip-model': out.skipModel = true; break
      case '--skip-whisper': out.skipWhisper = true; break
      case '--skip-blackhole': out.skipBlackHole = true; break
      case '--skip-icon': out.skipIcon = true; break
      case '--install-blackhole': out.installBlackHole = true; break
      case '--force': out.force = true; break
      case '-y': case '--yes': out.yes = true; break
      case '-h': case '--help': out.help = true; break
      default:
        if (a.startsWith('--model=')) out.model = a.slice('--model='.length)
        else if (a.startsWith('--app-name=')) out.appName = a.slice('--app-name='.length)
        else if (a.startsWith('--model-mirror=')) out.modelMirror = a.slice('--model-mirror='.length)
    }
  }
  return out
}

const args = parseArgs(process.argv.slice(2))

if (args.help) {
  console.log(`SantyStudio 环境一键准备脚本
用法: node scripts/setup.mjs [选项]

选项:
  --model <name>          下载的 whisper 模型 (tiny|base|small|medium|large-v3)，默认 base
  --app-name <name>       应用 userData 目录名，默认 SantyStudio（打包后）；dev 模式传 santystudio
  --model-mirror <url>    模型下载镜像 host，默认 https://huggingface.co；国内可用 https://hf-mirror.com
  --install-blackhole     mac 上自动 brew install blackhole-2ch
  --skip-model            不下载模型
  --skip-whisper          不配置 whisper 二进制
  --skip-blackhole        不检测 BlackHole
  --skip-icon             不检测图标
  --force                 重新下载已存在的模型
  -y, --yes               非交互，自动确认
  -h, --help              显示帮助

环境变量: SANTY_MODEL, SANTY_APP_NAME, SANTY_MODEL_MIRROR`)
  process.exit(0)
}

// ----------------------------- logging -----------------------------

const C = {
  reset: '\x1b[0m', green: '\x1b[32m', red: '\x1b[31m', yellow: '\x1b[33m',
  cyan: '\x1b[36m', dim: '\x1b[2m', bold: '\x1b[1m'
}
const log = (m) => console.log(m)
const info = (m) => console.log(`${C.cyan}▸${C.reset} ${m}`)
const ok = (m) => console.log(`${C.green}✔${C.reset} ${m}`)
const warn = (m) => console.log(`${C.yellow}!${C.reset} ${m}`)
const err = (m) => console.log(`${C.red}✖${C.reset} ${m}`)
const section = (m) => console.log(`\n${C.bold}── ${m} ──${C.reset}`)

// ----------------------------- paths -----------------------------
// Mirror Electron's app.getPath('userData') without importing electron, so this
// script runs before `npm install` and outside the packaged app.

function userDataDir(appName) {
  const home = homedir()
  switch (platform()) {
    case 'darwin': return join(home, 'Library', 'Application Support', appName)
    case 'win32': return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), appName)
    default: return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), appName)
  }
}

function modelsDir(appName) { return join(userDataDir(appName), 'models') }
function settingsPath(appName) { return join(userDataDir(appName), 'settings.json') }

// Dev mode (electron-vite dev) uses package.json `name` ("santystudio", lowercase)
// as the app name; packaged builds use productName ("SantyStudio"). Detect both
// and keep them in sync so the same dep works in `npm run dev` and the .app.
function allUserDataDirs(appName) {
  const dirs = [userDataDir(appName)]
  const lower = userDataDir(appName.toLowerCase())
  if (lower.toLowerCase() !== userDataDir(appName).toLowerCase() && existsSync(lower)) {
    dirs.push(lower)
  }
  return dirs
}

// ----------------------------- helpers -----------------------------

function ensureDir(p) { if (!existsSync(p)) mkdirSync(p, { recursive: true }) }

function fileSize(p) { try { return statSync(p).size } catch { return 0 } }

function run(cmd, a, opts = {}) {
  return spawnSync(cmd, a, { stdio: opts.silent ? 'pipe' : 'inherit', encoding: 'utf8', ...opts })
}

function which(bin) {
  try {
    const out = execSync(platform() === 'win32' ? `where ${bin}` : `command -v ${bin}`, { encoding: 'utf8' })
    const first = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean)[0]
    return first || null
  } catch { return null }
}

function brewPrefix() {
  try { return execSync('brew --prefix', { encoding: 'utf8' }).trim() } catch { return null }
}

function hasBrew() { return !!brewPrefix() }

// ----------------------------- downloader -----------------------------
// Manual HTTPS with redirect following (huggingface resolve → 302 → CDN).
// No third-party deps.

function download(url, dest, label) {
  return new Promise((resolve, reject) => {
    ensureDir(dirname(dest))
    const tmp = `${dest}.part`
    if (existsSync(tmp)) rmSync(tmp, { force: true })

    const start = Date.now()
    let lastPrint = 0
    const doRequest = (u, redirects) => {
      if (redirects > 8) return reject(new Error('too many redirects'))
      const lib = u.startsWith('https') ? https : http
      const req = lib.get(u, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume()
          return doRequest(new URL(res.headers.location, u).href, redirects + 1)
        }
        if (res.statusCode !== 200) {
          res.resume()
          return reject(new Error(`HTTP ${res.statusCode} for ${u}`))
        }
        const total = parseInt(res.headers['content-length'] || '0', 10)
        let got = 0
        const file = createWriteStream(tmp)
        res.on('data', (chunk) => {
          got += chunk.length
          file.write(chunk)
          const now = Date.now()
          if (now - lastPrint > 300 || got === total) {
            lastPrint = now
            const pct = total ? Math.round((got / total) * 100) : 0
            const mb = (got / 1048576).toFixed(1)
            const speed = (got / 1048576 / Math.max(0.1, (now - start) / 1000)).toFixed(1)
            process.stdout.write(`\r  ${label || '下载'} ${pct}% (${mb} MB, ${speed} MB/s)   `)
          }
        })
        res.on('end', () => {
          file.end(() => {
            process.stdout.write('\n')
            if (existsSync(dest)) rmSync(dest, { force: true })
            renameSync(tmp, dest)
            resolve(dest)
          })
        })
        res.on('error', (e) => { file.destroy(); reject(e) })
        file.on('error', (e) => { res.destroy(); reject(e) })
      })
      req.on('error', reject)
      req.setTimeout(120000, () => req.destroy(new Error('download timeout')))
    }
    doRequest(url, 0)
  })
}

// ----------------------------- model -----------------------------

const HF_MIRROR = 'https://hf-mirror.com'

function modelUrl(model, mirror) {
  const base = (mirror || args.modelMirror).replace(/\/$/, '')
  return `${base}/${MODEL_REPO}/resolve/main/ggml-${model}.bin`
}

async function downloadModel(model, dest) {
  const mirrors = [args.modelMirror]
  const norm = (m) => m.replace(/\/$/, '')
  if (norm(args.modelMirror) !== norm(HF_MIRROR)) mirrors.push(HF_MIRROR)
  let lastErr
  for (const mirror of mirrors) {
    const url = modelUrl(model, mirror)
    try {
      await download(url, dest, `ggml-${model}.bin [${new URL(mirror).host}]`)
      return mirror
    } catch (e) {
      lastErr = e
      warn(`${new URL(mirror).host} 下载失败: ${e.message}`)
      if (existsSync(`${dest}.part`)) rmSync(`${dest}.part`, { force: true })
    }
  }
  throw lastErr || new Error('下载失败')
}

async function ensureModel() {
  section('Whisper 模型')
  if (!VALID_MODELS.includes(args.model)) {
    err(`不支持的模型: ${args.model}（可选: ${VALID_MODELS.join(', ')}）`)
    return false
  }
  const dirs = allUserDataDirs(args.appName)
  let anyOk = false
  for (const ud of dirs) {
    const mdir = join(ud, 'models')
    const dest = join(mdir, `ggml-${args.model}.bin`)
    const tag = ud.split(/[\\/]/).pop()
    if (existsSync(dest) && fileSize(dest) > 0 && !args.force) {
      ok(`${tag}: 模型已存在 (${(fileSize(dest) / 1048576).toFixed(1)} MB)，跳过`)
      anyOk = true
      continue
    }
    info(`${tag}: 下载 ggml-${args.model}.bin（失败会自动换 hf-mirror 重试）`)
    try {
      const used = await downloadModel(args.model, dest)
      if (platform() !== 'win32') { try { chmodSync(dest, 0o644) } catch {} }
      ok(`${tag}: 模型已保存 ← ${used} (${(fileSize(dest) / 1048576).toFixed(1)} MB)`)
      anyOk = true
    } catch (e) {
      err(`${tag}: 模型下载失败: ${e.message}`)
      warn(`可手动换镜像: --model-mirror https://hf-mirror.com （或检查网络后重试）`)
    }
  }
  return anyOk
}

// ----------------------------- settings.json -----------------------------
// Read/merge settings.json. We must NOT re-encrypt or clobber the existing
// `llmApiKey` (stored as "enc:<base64>" by the app's safeStorage); we only
// touch whisperBin / whisperModel and write the rest back verbatim.

function readSettings(appName) {
  const p = settingsPath(appName)
  if (!existsSync(p)) return {}
  try { return JSON.parse(readFileSync(p, 'utf8')) || {} } catch { return {} }
}

function writeSettings(appName, patch) {
  const ud = userDataDir(appName)
  ensureDir(ud)
  const cur = readSettings(appName)
  const next = { ...cur, ...patch }
  writeFileSync(settingsPath(appName), JSON.stringify(next, null, 2), 'utf8')
}

function syncWhisperBinToAll(binPath, model) {
  const dirs = allUserDataDirs(args.appName)
  for (const ud of dirs) {
    const appName = ud.split(/[\\/]/).pop()
    writeSettings(appName, { whisperBin: binPath || '', ...(model ? { whisperModel: model } : {}) })
  }
}

// ----------------------------- whisper binary -----------------------------

function whisperBinName() {
  return platform() === 'win32' ? 'whisper-cli.exe' : 'whisper-cpp'
}

function configuredBin() {
  // Prefer what the app already saved, as long as the file exists.
  for (const ud of allUserDataDirs(args.appName)) {
    const appName = ud.split(/[\\/]/).pop()
    const s = readSettings(appName)
    if (s.whisperBin && existsSync(s.whisperBin)) return s.whisperBin
  }
  return null
}

function macBrewWhisperPath() {
  const prefix = brewPrefix()
  if (!prefix) return null
  const cand = join(prefix, 'bin', 'whisper-cpp')
  return existsSync(cand) ? cand : null
}

async function ensureWhisper() {
  section('Whisper 可执行文件')
  const name = whisperBinName()

  let bin = configuredBin()
  if (bin) { ok(`已配置: ${bin}`); return true }

  // 1) on PATH (terminal context)
  const onPath = which(name)
  if (onPath) {
    info(`在 PATH 中找到: ${onPath}`)
    // Persist absolute path so the GUI app (whose PATH lacks /opt/homebrew/bin) can find it.
    syncWhisperBinToAll(onPath, args.model)
    ok(`已写入 settings.json: whisperBin=${onPath}`)
    return true
  }

  // 2) macOS: brew install whisper-cpp
  if (platform() === 'darwin' && hasBrew()) {
    info('未找到 whisper-cpp，尝试通过 Homebrew 安装（brew install whisper-cpp）…')
    const r = run('brew', ['install', 'whisper-cpp'])
    if (r.status === 0) {
      const p = macBrewWhisperPath() || which(name)
      if (p) {
        syncWhisperBinToAll(p, args.model)
        ok(`已通过 Homebrew 安装，并写入 settings.json: whisperBin=${p}`)
        return true
      }
    }
    err('brew install whisper-cpp 失败，请手动执行后重试')
    return false
  }

  // 3) fallthrough guidance
  err(`未找到 ${name}，且无法自动安装。请手动安装后重试：`)
  if (platform() === 'darwin') {
    console.log(`   ${C.dim}brew install whisper-cpp${C.reset}`)
    warn('若未安装 Homebrew: /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"')
  } else if (platform() === 'win32') {
    console.log(`   ${C.dim}winget install --id=whisper-cpp  （或从源码编译 whisper-cli.exe）${C.reset}`)
  } else {
    console.log(`   ${C.dim}从源码编译: https://github.com/ggml-org/whisper.cpp${C.reset}`)
  }
  return false
}

// ----------------------------- BlackHole (mac) -----------------------------

function blackholeInstalled() {
  try {
    execSync('brew list blackhole-2ch', { stdio: 'pipe' })
    return true
  } catch { return false }
}

function ensureBlackHole() {
  section('系统音频：BlackHole')
  if (platform() !== 'darwin') { info('非 macOS，跳过 BlackHole 检测'); return }
  if (args.skipBlackHole) { info('已跳过'); return }
  if (blackholeInstalled()) { ok('BlackHole 2ch 已安装') }
  else if (args.installBlackHole) {
    info('自动安装 BlackHole 2ch…')
    const r = run('brew', ['install', 'blackhole-2ch'])
    if (r.status !== 0) err('安装失败，请手动 brew install blackhole-2ch')
    else ok('已安装 BlackHole 2ch')
  } else {
    warn('未检测到 BlackHole（系统声音录制需要）。')
    console.log(`   安装: ${C.dim}brew install blackhole-2ch${C.reset}  （或带 --install-blackhole 自动装）`)
  }
  console.log(`   ${C.dim}安装后：打开「音频 MIDI 设置」→ 新建「多输出设备」→ 勾选 BlackHole 2ch + 你的扬声器；`)
  console.log(`   ${C.dim}把系统输出设为该多输出设备；在应用录制页「输入设备」选 BlackHole 即可录制系统声音。${C.reset}`)
}

// ----------------------------- icon check -----------------------------

function ensureIcons() {
  section('应用图标（可选，不影响功能）')
  if (args.skipIcon) { info('已跳过'); return }
  const root = dirname(dirname(fileURLToPath(import.meta.url)))
  const checks = [
    { p: join(root, 'build', 'icon.icns'), need: platform() === 'darwin' },
    { p: join(root, 'build', 'icon.ico'), need: platform() === 'win32' }
  ]
  for (const c of checks) {
    if (!c.need) continue
    if (existsSync(c.p)) ok(`${basename(c.p)} 已存在`)
    else warn(`缺少 ${basename(c.p)}（${c.p}）：打包会用默认 Electron 图标，不影响功能；可运行 node scripts/build-icon.mjs 自动生成白底纸飞机图标（零依赖），或将自定义图标放到该路径。`)
  }
}

// ----------------------------- main -----------------------------

async function main() {
  console.log(`${C.bold}SantyStudio 环境准备${C.reset}  (platform=${platform()} arch=${arch()})`)
  console.log(`  应用目录: ${userDataDir(args.appName)}`)
  const lower = userDataDir(args.appName.toLowerCase())
  if (lower.toLowerCase() !== userDataDir(args.appName).toLowerCase()) {
    console.log(`  dev 目录: ${lower}${existsSync(lower) ? '（已存在，将同步）' : ''}`)
  }

  let modelOk = true, whisperOk = true
  if (!args.skipModel) modelOk = await ensureModel()
  if (!args.skipWhisper) whisperOk = await ensureWhisper()
  ensureBlackHole()
  ensureIcons()

  console.log(`\n${C.bold}── 汇总 ──${C.reset}`)
  console.log(`  模型:      ${modelOk ? C.green + '就绪' + C.reset : C.red + '未就绪' + C.reset}`)
  console.log(`  whisper:   ${whisperOk ? C.green + '就绪' + C.reset : C.red + '未就绪' + C.reset}`)
  console.log(`  系统音频:  ${platform() === 'darwin' ? (blackholeInstalled() ? C.green + 'BlackHole 已装' + C.reset : C.yellow + '需手动配置' + C.reset) : C.dim + '不适用' + C.reset}`)

  if (!modelOk || !whisperOk) {
    console.log(`\n${C.yellow}部分依赖未就绪，修复后可重新运行本脚本（幂等，已完成的会跳过）。${C.reset}`)
    process.exit(1)
  }
  console.log(`\n${C.green}环境准备完成。现在可以 npm run dev 或 npm run dist:mac 了。${C.reset}`)
}

main().catch((e) => { err(`意外错误: ${e.stack || e.message}`); process.exit(1) })