// Pure, dependency-free helpers for the first-run readiness wizard. The actual
// OS probing (mic / camera / screen permissions, brew / BlackHole install
// state, free disk) runs in the main process; the renderer merges that probe
// with its own device enumeration and (optionally) live meter readings, then
// calls `buildWizardReport` to get the rows + tips + readiness flags. Keeping
// the report logic pure makes the guidance copy unit-testable without booting
// Electron, so the Mac M2 acceptance run can assert the onboarding copy.

export type MediaPermission = 'granted' | 'denied' | 'unknown'
export type ScreenPermission = MediaPermission | 'not-applicable'
export type RowLevel = 'ok' | 'warn' | 'error' | 'info'

export interface AudioCheckRow {
  key: string
  label: string
  level: RowLevel
  message: string
}

// Raw probe returned by the main process. Only OS-level facts the renderer
// cannot observe itself; everything else (device list, live levels) is known
// to the renderer and fed into `buildWizardReport` alongside this.
export interface AudioProbeResult {
  platform: string
  micPermission: MediaPermission
  cameraPermission: MediaPermission
  screenPermission: ScreenPermission
  blackholeInstalled: boolean
  brewAvailable: boolean
  // Free bytes on the recordings volume; null when it could not be determined.
  diskFreeBytes: number | null
}

// A "sufficiently loud" RMS reading for the meter to count as a live signal.
// AnalyserNode RMS on a quiet room is ~0.001–0.005; real speech sits 0.02+.
export const METER_SIGNAL_THRESHOLD = 0.004

// Recognises a BlackHole virtual audio device from its label / deviceId. macOS
// exposes it as a regular audioinput after install; variants are "BlackHole
// 2ch" and "BlackHole 16ch". Case-insensitive so renamed devices still match.
export function isBlackHoleDevice(d: { label?: string; deviceId?: string }): boolean {
  return `${d.label ?? ''} ${d.deviceId ?? ''}`.toLowerCase().includes('blackhole')
}

export function findBlackHoleDevice<T extends { label?: string; deviceId?: string }>(
  devices: T[]
): T | undefined {
  return devices.find((d) => isBlackHoleDevice(d))
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = bytes
  let u = 0
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024
    u += 1
  }
  return `${v.toFixed(v >= 10 || u === 0 ? 0 : 1)} ${units[u]}`
}

export interface WizardReportInput {
  probe: AudioProbeResult
  hasBlackHoleDevice: boolean
  systemAudioOn: boolean
  cameraOn: boolean
  // Live RMS readings in [0,1]; -1 means "not metered / meter off".
  micLevel: number
  systemLevel: number
}

export interface WizardReport {
  rows: AudioCheckRow[]
  tips: string[]
  micReady: boolean
  systemReady: boolean
  cameraReady: boolean
  diskReady: boolean
}

function levelRow(key: string, label: string, level: RowLevel, message: string): AudioCheckRow {
  return { key, label, level, message }
}

function signalMessage(level: number, kind: string): string {
  if (level < 0) return `${kind}未测试`
  if (level >= METER_SIGNAL_THRESHOLD) return `${kind}正在拾音（峰值正常）`
  if (level > 0.0001) return `${kind}信号偏弱，请调大输入音量`
  return `${kind}无信号，请检查设备是否静音或被占用`
}

// Build the wizard's status rows + step-by-step tips from the merged view of
// (main-process probe) + (renderer device list + live meters). Pure so the
// copy is unit-testable.
export function buildWizardReport(i: WizardReportInput): WizardReport {
  const { probe } = i
  const isMac = probe.platform === 'darwin'
  const isWin = probe.platform === 'win32'
  const rows: AudioCheckRow[] = []
  const tips: string[] = []

  // --- Rows ---
  const micRow = (() => {
    if (probe.micPermission === 'granted') return levelRow('mic', '麦克风权限', 'ok', '已授权')
    if (probe.micPermission === 'denied')
      return levelRow('mic', '麦克风权限', 'error', '未授权')
    return levelRow('mic', '麦克风权限', 'warn', '未检测，点「测试电平」触发授权')
  })()
  rows.push(micRow)

  if (isMac) {
    const s = probe.screenPermission
    if (s === 'granted') rows.push(levelRow('screen', '屏幕录制权限', 'ok', '已授权'))
    else if (s === 'denied') rows.push(levelRow('screen', '屏幕录制权限', 'error', '未授权'))
    else rows.push(levelRow('screen', '屏幕录制权限', 'warn', '未检测'))
  } else {
    rows.push(levelRow('screen', '屏幕录制权限', 'info', '当前平台不需要'))
  }

  if (i.cameraOn) {
    const c = probe.cameraPermission
    if (c === 'granted') rows.push(levelRow('camera', '摄像头权限', 'ok', '已授权'))
    else if (c === 'denied') rows.push(levelRow('camera', '摄像头权限', 'error', '未授权'))
    else rows.push(levelRow('camera', '摄像头权限', 'warn', '未检测，点「请求权限」触发授权'))
  }

  if (isMac) {
    if (probe.blackholeInstalled)
      rows.push(levelRow('blackhole', 'BlackHole 虚拟音频', 'ok', '已安装'))
    else if (!i.systemAudioOn)
      // 没开系统声音就不该把 BlackHole 报成错误，否则检查清单一直挂着
      // 「终端安装」按钮和一条假 error，用户以为必须先装驱动才能录制。
      rows.push(levelRow('blackhole', 'BlackHole 虚拟音频', 'info', '未启用系统声音，暂不需要'))
    else
      rows.push(
        levelRow(
          'blackhole',
          'BlackHole 虚拟音频',
          'error',
          probe.brewAvailable ? '未安装，可一键安装' : '未安装，需先安装 Homebrew'
        )
      )
  } else if (isWin) {
    rows.push(levelRow('blackhole', '系统声音采集', 'info', 'Windows 可直接采集，无需 BlackHole'))
  } else {
    rows.push(levelRow('blackhole', '系统声音采集', 'info', '当前平台支持情况未知'))
  }

  if (i.systemAudioOn) {
    if (isMac) {
      rows.push(
        i.hasBlackHoleDevice
          ? levelRow('sysdev', '系统声设备', 'ok', '已检测到 BlackHole 输入设备')
          : levelRow('sysdev', '系统声设备', 'warn', '输入列表中未见 BlackHole，安装后请重启应用')
      )
    }
  }

  // Disk row: a full disk is the #1 cause of a long recording silently dying
  // mid-take, so surface it before the user hits record.
  if (probe.diskFreeBytes != null) {
    const gb = probe.diskFreeBytes / 1024 / 1024 / 1024
    if (gb < 1)
      rows.push(
        levelRow('disk', '磁盘可用空间', 'error', `仅 ${formatBytes(probe.diskFreeBytes)}，长录制/导出可能失败`)
      )
    else if (gb < 5)
      rows.push(
        levelRow('disk', '磁盘可用空间', 'warn', `${formatBytes(probe.diskFreeBytes)}，建议清理以应对长录制`)
      )
    else rows.push(levelRow('disk', '磁盘可用空间', 'ok', `充足（${formatBytes(probe.diskFreeBytes)}）`))
  } else {
    rows.push(levelRow('disk', '磁盘可用空间', 'info', '无法获取'))
  }

  // Meter row (always present once the user has metered at least one track).
  if (i.micLevel >= 0 || i.systemLevel >= 0) {
    const parts: string[] = []
    let anyHot = false
    if (i.micLevel >= 0) {
      parts.push(signalMessage(i.micLevel, '人声'))
      if (i.micLevel > 0.95) anyHot = true
    }
    if (i.systemLevel >= 0) {
      parts.push(signalMessage(i.systemLevel, '系统声'))
      if (i.systemLevel > 0.95) anyHot = true
    }
    rows.push(
      levelRow(
        'meter',
        '电平测试',
        anyHot ? 'warn' : 'ok',
        parts.join('；') + (anyHot ? '（峰值过载，请降低音量）' : '')
      )
    )
  } else {
    rows.push(levelRow('meter', '电平测试', 'info', '未测试，建议录制前点「测试电平」'))
  }

  // --- Tips ---
  tips.push(
    '开启「系统声音」后，人声与系统声会录成两条独立音轨，剪辑时可分别调节音量，互不干扰。'
  )

  if (probe.micPermission === 'denied')
    tips.push('请在「系统设置 → 隐私与安全性 → 麦克风」中授权本应用，然后重启。')
  if (i.cameraOn && probe.cameraPermission === 'denied')
    tips.push('请在「系统设置 → 隐私与安全性 → 摄像头」中授权本应用。')
  if (isMac && probe.screenPermission === 'denied')
    tips.push('请在「系统设置 → 隐私与安全性 → 屏幕录制」中授权本应用，然后重启（屏幕录制授权后必须重启应用才生效）。')
  if (probe.diskFreeBytes != null && probe.diskFreeBytes < 1024 * 1024 * 1024)
    tips.push('磁盘可用空间不足 1 GB，请清理后再录制/导出，避免文件写满导致长录制中途中断。')

  if (i.systemAudioOn && isMac) {
    if (!probe.blackholeInstalled) {
      tips.push(
        probe.brewAvailable
          ? '① 安装 BlackHole：点「一键安装 BlackHole」（等价于 brew install blackhole-2ch）。'
          : '① 安装 Homebrew（brew.sh），再运行 brew install blackhole-2ch。'
      )
    }
    if (!i.hasBlackHoleDevice) tips.push('② 安装完成后重启本应用，让 BlackHole 出现在输入设备列表。')
    tips.push(
      '③ 打开「音频 MIDI 设置」→ 点 ➕ →「新建多输出设备」→ 同时勾选 BlackHole 2ch 与你的扬声器/耳机 → 右键设为默认输出。这样系统声进 BlackHole 被录制，同时你仍能听到声音。'
    )
    tips.push('④ 回到本页，在「系统声」下拉中选择 BlackHole 2ch，点「测试电平」确认有波形。')
  } else if (i.systemAudioOn && isWin) {
    tips.push('Windows 直接采集系统输出；若电平表无信号，请确认系统音量未静音且未被独占。')
  }

  if (i.micLevel < 0 && i.systemLevel < 0)
    tips.push('开始录制前请确认麦克风已授权；需要系统声音时按上述步骤配置 BlackHole。')

  const micReady = probe.micPermission !== 'denied'
  const cameraReady = !i.cameraOn || probe.cameraPermission !== 'denied'
  const systemReady = !i.systemAudioOn || (isMac ? probe.blackholeInstalled && i.hasBlackHoleDevice : true)
  const diskReady = probe.diskFreeBytes === null || probe.diskFreeBytes >= 1024 * 1024 * 1024

  return { rows, tips, micReady, systemReady, cameraReady, diskReady }
}