import { useEffect, useState } from 'react'
import { useSettings } from '../store/settings'
import { useStore } from '../store/useStore'
import { toast } from '../store/toast'
import { formatBytes } from '../../../shared/audio-check'
import { isValidWhisperModel } from '../../../shared/whisper-setup'
import type { WhisperDownloadProgress, WhisperSetupReport } from '../../../shared/whisper-setup'
import {
  DEFAULT_HOTKEYS,
  acceleratorLabel,
  eventToAccelerator,
  normalizeAccelerator,
  validateAccelerator,
  type HotkeyAction
} from '../../../shared/hotkeys'

interface HotkeyStatusEntry {
  action: HotkeyAction
  accel: string
  ok: boolean
  error?: string
}

export default function Settings(): JSX.Element {
  const settings = useSettings((s) => s.settings)
  const loaded = useSettings((s) => s.loaded)
  const load = useSettings((s) => s.load)
  const update = useSettings((s) => s.update)
  const refreshStatus = useSettings((s) => s.refreshStatus)
  const whisper = useSettings((s) => s.whisper)
  const llm = useSettings((s) => s.llm)
  const encryptionAvailable = useSettings((s) => s.encryptionAvailable)
  const setView = useStore((s) => s.setView)

  const [local, setLocal] = useState(settings)
  // Which binding is being captured ('toggle' | 'pause') or null when idle.
  const [capturing, setCapturing] = useState<'toggle' | 'pause' | null>(null)
  const [hotkeyStatus, setHotkeyStatus] = useState<HotkeyStatusEntry[] | null>(null)
  // In-app one-click Whisper prep state (download progress, install busy, probe).
  const [setup, setSetup] = useState<WhisperSetupReport | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [dlProgress, setDlProgress] = useState<WhisperDownloadProgress | null>(null)
  const [installBusy, setInstallBusy] = useState(false)
  // navigator.platform returns "MacIntel" on macOS, "Win32" on Windows — enough
  // to pick the right modifier glyphs (⌘ vs Ctrl) for hotkey labels.
  const platform: NodeJS.Platform = /Mac/.test(navigator.platform) ? 'darwin' : 'win32'

  const refreshHotkeyStatus = async (): Promise<void> => {
    try {
      setHotkeyStatus(await window.api.hotkeyStatus())
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    if (!loaded) load()
  }, [loaded, load])

  useEffect(() => {
    setLocal(settings)
  }, [settings])

  useEffect(() => {
    if (loaded) refreshHotkeyStatus()
  }, [loaded])

  const refreshSetup = async (): Promise<void> => {
    try {
      setSetup(await window.api.checkWhisperSetup())
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    if (loaded) refreshSetup()
  }, [loaded])

  useEffect(() => window.api.onWhisperProgress(setDlProgress), [])

  const handleDownloadModel = async (): Promise<void> => {
    const model = local.whisperModel
    if (!isValidWhisperModel(model)) {
      toast.error('不支持的模型')
      return
    }
    setDownloading(true)
    setDlProgress(null)
    try {
      const res = await window.api.downloadWhisperModel(model)
      toast.success(`模型已下载 ← ${new URL(res.mirror).host}`)
      await refreshStatus()
      await refreshSetup()
    } catch (e) {
      toast.error('模型下载失败：' + String(e))
    } finally {
      setDownloading(false)
    }
  }

  const handleInstallBin = async (): Promise<void> => {
    setInstallBusy(true)
    try {
      const res = await window.api.installWhisperBin()
      if (res.ok && res.binPath) {
        await update({ whisperBin: res.binPath })
        toast.success('whisper-cpp 已安装并配置')
        await refreshSetup()
      } else {
        toast.error(res.reason || '安装失败')
      }
    } catch (e) {
      toast.error('安装失败：' + String(e))
    } finally {
      setInstallBusy(false)
    }
  }

  // While capturing, swallow every keydown and convert it into an accelerator.
  // Pure-modifier presses are ignored (wait for the primary key); Esc cancels.
  useEffect(() => {
    if (!capturing) return
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setCapturing(null)
        return
      }
      const raw = eventToAccelerator({
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        key: e.key
      })
      if (!raw) return
      const normalized = normalizeAccelerator(raw)
      const v = validateAccelerator(normalized)
      if (!v.ok) {
        toast.error(v.reason)
        setCapturing(null)
        return
      }
      const field = capturing === 'toggle' ? 'hotkeyToggleRecord' : 'hotkeyPauseRecord'
      set({ [field]: normalized })
      setCapturing(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [capturing])

  const set = (patch: Partial<typeof local>): void => setLocal((p) => ({ ...p, ...patch }))

  const save = async (): Promise<void> => {
    await update(local)
    // update() re-registers global hotkeys in the main process; pull the
    // outcome so the UI can flag a binding that failed to register.
    await refreshHotkeyStatus()
    toast.success('设置已保存')
  }

  const resetHotkeys = (): void => {
    set({
      hotkeyToggleRecord: DEFAULT_HOTKEYS['toggle-record'],
      hotkeyPauseRecord: DEFAULT_HOTKEYS['pause-record']
    })
  }

  const statusFor = (action: HotkeyAction): HotkeyStatusEntry | undefined =>
    hotkeyStatus?.find((r) => r.action === action)

  const renderHotkeyField = (
    action: HotkeyAction,
    value: string,
    label: string,
    captureKey: 'toggle' | 'pause'
  ): JSX.Element => {
    const status = statusFor(action)
    const isCapturing = capturing === captureKey
    return (
      <div className="field">
        <label>{label}</label>
        <button
          className="btn"
          style={{ minWidth: 180, fontFamily: 'monospace' }}
          onClick={() => setCapturing(isCapturing ? null : captureKey)}
        >
          {isCapturing ? '按下快捷键… (Esc 取消)' : acceleratorLabel(value, platform)}
        </button>
        {status && (
          <span className={`badge ${status.ok ? 'ok' : 'warn'}`}>
            {status.ok ? '已生效' : `未生效：${status.error ?? '未知错误'}`}
          </span>
        )}
      </div>
    )
  }

  const pickBin = async (): Promise<void> => {
    const p = await window.api.pickFile('选择 whisper.cpp 可执行文件')
    if (p) set({ whisperBin: p })
  }

  if (!loaded) return <div className="empty" style={{ padding: 60 }}>加载中…</div>

  return (
    <div className="settings">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div>
          <h1>设置</h1>
          <p className="sub">配置本地转写、AI 服务与默认导出选项。使用远程 LLM 时，字幕文本会发送至所配置的服务。</p>
        </div>
        <button className="btn ghost" onClick={() => setView('home')}>← 返回</button>
      </div>

      <div className="card">
        <h3>本地 Whisper 字幕引擎</h3>
        <div className="field">
          <label>状态</label>
          <span className={`badge ${whisper?.ready ? 'ok' : 'warn'}`}>
            {whisper?.ready ? '就绪' : '未就绪'} · 可执行文件 {whisper?.bin ? '✓' : '✗'} · 模型 {whisper?.model ? '✓' : '✗'}
          </span>
        </div>
        <div className="field">
          <label>可执行文件</label>
          <input type="text" value={local.whisperBin} placeholder="例如 C:/tools/whisper-cli.exe" onChange={(e) => set({ whisperBin: e.target.value })} />
          <button className="btn" onClick={pickBin}>浏览…</button>
        </div>
        <div className="field">
          <label>模型</label>
          <select value={local.whisperModel} onChange={(e) => set({ whisperModel: e.target.value })}>
            <option value="tiny">tiny</option>
            <option value="base">base</option>
            <option value="small">small</option>
            <option value="medium">medium</option>
            <option value="large-v3">large-v3</option>
          </select>
        </div>
        <div className="field">
          <label>一键准备</label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button className="btn primary" disabled={downloading || installBusy} onClick={handleDownloadModel}>
              {downloading ? '下载中…' : setup?.modelReady ? '重新下载模型' : '下载模型'}
            </button>
            {setup?.canAutoInstallBin && (
              <button className="btn" disabled={downloading || installBusy} onClick={handleInstallBin}>
                {installBusy ? '安装中…' : setup?.binReady ? '重新安装 whisper-cpp' : '安装 whisper-cpp'}
              </button>
            )}
            {downloading && dlProgress && !dlProgress.finished && (
              <span className="hint" style={{ fontSize: 12 }}>
                {dlProgress.percent != null ? `${dlProgress.percent}%` : formatBytes(dlProgress.receivedBytes)}
                {dlProgress.totalBytes ? ` / ${formatBytes(dlProgress.totalBytes)}` : ''}
                {' '}← {dlProgress.mirror.replace('https://', '')}
              </span>
            )}
          </div>
          {setup && !setup.ready && (
            <p className="hint" style={{ marginTop: 6 }}>
              {setup.canAutoInstallBin
                ? '点「安装 whisper-cpp」+「下载模型」即可开始离线转写，全程无需命令行。'
                : setup.platform === 'darwin'
                  ? '未检测到 Homebrew，请到 brew.sh 安装后重试；或手动 brew install whisper-cpp 再点「浏览」选择。'
                  : '请手动安装 whisper.cpp 后点「浏览」选择可执行文件，再点「下载模型」。'}
            </p>
          )}
        </div>
        <p className="hint">将 ggml-{local.whisperModel}.bin 放入模型目录即可识别。当前模型路径：{whisper?.modelPath}</p>
      </div>

      <div className="card">
        <h3>AI 章节生成（LLM）</h3>
        <div className="field">
          <label>状态</label>
          <span className={`badge ${llm?.configured ? 'ok' : 'warn'}`}>{llm?.configured ? `已配置 · ${llm.model}` : '未配置（将使用启发式生成）'}</span>
        </div>
        <div className="field">
          <label>API Key</label>
          <input type="password" value={local.llmApiKey} placeholder="sk-..." onChange={(e) => set({ llmApiKey: e.target.value })} />
          {!encryptionAvailable && (
            <span className="hint" style={{ color: '#d97706' }}>
              当前系统环境无法加密，API Key 将以明文保存在 settings.json
            </span>
          )}
        </div>
        <div className="field">
          <label>Base URL</label>
          <input type="text" value={local.llmBaseUrl} onChange={(e) => set({ llmBaseUrl: e.target.value })} />
        </div>
        <div className="field">
          <label>模型</label>
          <input type="text" value={local.llmModel} onChange={(e) => set({ llmModel: e.target.value })} />
        </div>
      </div>

      <div className="card">
        <h3>全局录制快捷键</h3>
        <p className="hint">全局生效，切到其他应用时也能开始/停止、暂停/继续录制。点击按钮后按下想要的组合键，Esc 取消。</p>
        {renderHotkeyField('toggle-record', local.hotkeyToggleRecord, '开始 / 停止录制', 'toggle')}
        {renderHotkeyField('pause-record', local.hotkeyPauseRecord, '暂停 / 继续录制', 'pause')}
        <div className="field">
          <label />
          <button className="btn ghost" onClick={resetHotkeys}>恢复默认</button>
        </div>
        <p className="hint">macOS 首次使用需在「系统设置 → 隐私与安全性 → 输入监控」授权；若某个组合被其他程序占用会显示「未生效」。</p>
      </div>

      <div className="card">
        <h3>默认导出</h3>
        <div className="field">
          <label>默认分辨率宽</label>
          <select value={local.defaultExportWidth} onChange={(e) => set({ defaultExportWidth: +e.target.value })}>
            <option value={1280}>1280（720p）</option>
            <option value={1920}>1920（1080p）</option>
            <option value={2560}>2560（2K）</option>
            <option value={3840}>3840（4K）</option>
          </select>
        </div>
        <div className="field">
          <label>默认帧率</label>
          <select value={local.defaultFps} onChange={(e) => set({ defaultFps: +e.target.value })}>
            <option value={24}>24</option>
            <option value={30}>30</option>
            <option value={60}>60</option>
          </select>
        </div>
        <div className="field">
          <label>硬件加速编码</label>
          <input type="checkbox" checked={local.defaultHardwareEncode} onChange={(e) => set({ defaultHardwareEncode: e.target.checked })} />
        </div>
        <div className="field">
          <label>默认自动缩放</label>
          <input type="checkbox" checked={local.defaultAutoZoom} onChange={(e) => set({ defaultAutoZoom: e.target.checked })} />
        </div>
        <div className="field">
          <label>默认光标特效</label>
          <input type="checkbox" checked={local.defaultCursorEffects} onChange={(e) => set({ defaultCursorEffects: e.target.checked })} />
        </div>
      </div>

      <div style={{ display: 'flex', gap: 10 }}>
        <button className="btn primary" onClick={save}>保存设置</button>
        <button className="btn ghost" onClick={() => setLocal(settings)}>还原</button>
      </div>
    </div>
  )
}