import { existsSync } from 'fs'
import { spawnSync } from 'child_process'

// GUI 启动的 Electron 进程 PATH 通常只有 /usr/bin:/bin:/usr/sbin:/sbin，
// 不含 /opt/homebrew/bin，所以裸 `brew` 会误判成「未安装 Homebrew」。
// 显式探测 Apple Silicon / Intel 的默认安装路径，再退回 PATH。
export function resolveBrewFrom(candidates: (string | undefined)[]): string | null {
  for (const p of candidates) {
    if (!p) continue
    if (p !== 'brew') {
      if (existsSync(p)) return p
      continue
    }
    try {
      if (spawnSync('brew', ['--prefix'], { stdio: 'pipe' }).status === 0) return 'brew'
    } catch {
      /* not on PATH */
    }
  }
  return null
}

export function resolveBrewPath(): string | null {
  return resolveBrewFrom([
    process.env.SANTY_BREW_PATH,
    '/opt/homebrew/bin/brew',
    '/usr/local/bin/brew',
    'brew'
  ])
}
