import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from '../store/useStore'
import type { BeautyConfig, KeyPrivacyMode, ProjectMeta, SourceBounds } from '../../../shared/types'
import { beautyBlurRadius, blendBeautyPixels } from '../../../shared/beauty'
import { defaultBeauty } from '../../../shared/defaults'
import {
  createPauseState,
  pauseRecording,
  recordingElapsed,
  resumeRecording,
  type PauseState
} from '../../../shared/recording-time'
import {
  clampCrop,
  cropToDisplay,
  displayToCrop,
  normalizeRect,
  type Crop
} from '../../../shared/region-mapping'
import {
  buildWizardReport,
  findBlackHoleDevice,
  formatBytes,
  METER_SIGNAL_THRESHOLD,
  type AudioProbeResult
} from '../../../shared/audio-check'
import { registerRecordingController } from '../recording-controller'

interface Source { id: string; name: string; thumbnail: string; bounds: SourceBounds }

const selectStyle: React.CSSProperties = {
  background: 'var(--bg-3)',
  color: 'var(--text)',
  border: '1px solid var(--border)',
  borderRadius: 6,
  padding: '4px 8px'
}
const numStyle: React.CSSProperties = {
  width: 64,
  background: 'var(--bg-3)',
  color: 'var(--text)',
  border: '1px solid var(--border)',
  borderRadius: 4,
  padding: '2px 6px'
}

export default function Recorder(): JSX.Element {
  const setView = useStore((s) => s.setView)
  const setProject = useStore((s) => s.setProject)
  const [sources, setSources] = useState<Source[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [audio, setAudio] = useState(true)
  const [systemAudio, setSystemAudio] = useState(false)
  const [audioDevice, setAudioDevice] = useState<string>('')
  // Which audioinput device feeds the system track. On Mac this is the BlackHole
  // virtual device; defaults to it the moment the user enables system audio.
  const [systemAudioDevice, setSystemAudioDevice] = useState<string>('')
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [cameraOn, setCameraOn] = useState(true)
  // What-you-see circular camera preview. Beauty defaults ON so the user can
  // actually see the effect while positioning their face; the same config is
  // persisted into the project so the editor/export match this preview.
  const [beauty, setBeauty] = useState<BeautyConfig>(() => ({ ...defaultBeauty(), enabled: true }))
  const [mouseTracking, setMouseTracking] = useState(true)
  const [keyTracking, setKeyTracking] = useState(false)
  const [keyPrivacyMode, setKeyPrivacyMode] = useState<KeyPrivacyMode>('shortcuts')
  const keyConsentRef = useRef(false)
  const [cropEnabled, setCropEnabled] = useState(false)
  const [crop, setCrop] = useState({ x: 0, y: 0, w: 1280, h: 720 })
  // Bumped when the preview thumbnail loads or the window resizes, so the
  // selection overlay recomputes its pixel position against the real img size.
  const [imgTick, setImgTick] = useState(0)
  const [recording, setRecording] = useState(false)
  const [countdownEnabled, setCountdownEnabled] = useState(true)
  const [countdown, setCountdown] = useState<number | null>(null)
  const [seconds, setSeconds] = useState(0)
  const [paused, setPaused] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [hookOk, setHookOk] = useState(true)
  // First-run readiness probe (permissions / BlackHole / disk) from the main
  // process. The banner is rendered from `buildWizardReport(probe, ...)`; when
  // null (main not ready yet) the banner simply stays hidden.
  const [probe, setProbe] = useState<AudioProbeResult | null>(null)
  const [probeBusy, setProbeBusy] = useState(false)
  const [readinessDismissed, setReadinessDismissed] = useState(false)
  // Long-recording disk guard state, pushed from the main process while a
  // session is live. The warn banner is rendered from this; the critical event
  // (main process already finalized the file) is handled inline by stopping the
  // local encoders and sending the user home.
  const [diskWarn, setDiskWarn] = useState<{ freeBytes: number; warnBytes: number } | null>(null)
  // First-run baseline metrics (time-to-first-export, manual-fix count). Polled
  // lightly so the readout stays live through a record → edit → export session.
  const [metrics, setMetrics] = useState<Awaited<ReturnType<typeof window.api.getMetrics>> | null>(null)
  // Pre-record level test. RMS in [0,1]; -1 means "not metered yet". The live
  // meter updates these every frame while the test runs; the last reading is
  // kept afterwards so the readiness report's "电平测试" row reflects reality.
  const [metering, setMetering] = useState(false)
  const [micLevel, setMicLevel] = useState(-1)
  const [systemLevel, setSystemLevel] = useState(-1)

  const mediaRef = useRef<MediaRecorder | null>(null)
  const camMediaRef = useRef<MediaRecorder | null>(null)
  const micMediaRef = useRef<MediaRecorder | null>(null)
  const systemMediaRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const camStreamRef = useRef<MediaStream | null>(null)
  // Live circular camera preview (what you see = what gets recorded). Uses its
  // own MediaStream opened on mount; when a real recording starts we reuse this
  // same stream as the recording camera track so there is only one capture.
  const previewStreamRef = useRef<MediaStream | null>(null)
  const previewVideoRef = useRef<HTMLVideoElement | null>(null)
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const beautyBaseRef = useRef<HTMLCanvasElement | null>(null)
  const beautySmoothRef = useRef<HTMLCanvasElement | null>(null)
  const micStreamRef = useRef<MediaStream | null>(null)
  const systemStreamRef = useRef<MediaStream | null>(null)
  const sessionRef = useRef<string | null>(null)
  const timerRef = useRef<number | null>(null)
  const countdownTimerRef = useRef<number | null>(null)
  // Drives the on-screen record timer from the SAME pause-offset math the main
  // process uses for mouse/key timestamps, so the displayed duration always
  // equals the real media duration (paused time is never counted).
  const startedAtRef = useRef<number>(0)
  const pauseStateRef = useRef<PauseState>(createPauseState())
  const previewRef = useRef<HTMLDivElement | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const dragRef = useRef<{
    mode: 'create' | 'move' | 'resize'
    anchorX: number
    anchorY: number
    start: Crop
  } | null>(null)
  // Live pre-record level meter: one AudioContext + two AnalyserNodes (mic /
  // system). The test streams are held here so stopping the test (or starting a
  // real recording) can release the devices immediately.
  const meterCtxRef = useRef<AudioContext | null>(null)
  const meterRafRef = useRef<number | null>(null)
  const meterMicRef = useRef<{ stream: MediaStream; analyser: AnalyserNode } | null>(null)
  const meterSysRef = useRef<{ stream: MediaStream; analyser: AnalyserNode } | null>(null)
  const [sourcesBusy, setSourcesBusy] = useState(false)

  // 屏幕录制权限未授权时 main 侧返回空列表；不再把原始异常塞进 err，
  // 由下方的空态卡片给出可操作的授权/重试入口。
  const loadSources = useCallback((): void => {
    setSourcesBusy(true)
    void window.api
      .getSources()
      .then(setSources)
      .catch(() => setSources([]))
      .finally(() => setSourcesBusy(false))
  }, [])

  useEffect(() => {
    void loadSources()
    window.api
      .globalHookAvailable()
      .then(setHookOk)
      .catch(() => setHookOk(false))
    navigator.mediaDevices
      ?.enumerateDevices()
      .then((list) => setDevices(list.filter((d) => d.kind === 'audioinput')))
      .catch(() => {})
    void window.api
      .checkAudioSetup()
      .then((p) => setProbe(p))
      .catch(() => {
        /* main not ready yet; the readiness banner simply stays hidden */
      })
    return () => {
      if (countdownTimerRef.current) window.clearInterval(countdownTimerRef.current)
      if (timerRef.current) window.clearInterval(timerRef.current)
      // Tear down the pre-record level test so the mic/BlackHole devices are
      // released before the page unmounts (otherwise they stay busy).
      if (meterRafRef.current) cancelAnimationFrame(meterRafRef.current)
      meterMicRef.current?.stream.getTracks().forEach((t) => t.stop())
      meterSysRef.current?.stream.getTracks().forEach((t) => t.stop())
      meterMicRef.current = null
      meterSysRef.current = null
      void meterCtxRef.current?.close()
      meterCtxRef.current = null
      // Unmounting while a session is live (view change, reload, window close):
      // flush the encoders and ask the main process to finalize, so the file is
      // complete and a project is created instead of leaving a truncated orphan.
      // The main process also runs finalizeActiveSessionsForQuit as a backstop.
      const sid = sessionRef.current
      if (sid) {
        try { mediaRef.current?.stop() } catch { /* already stopped */ }
        try { camMediaRef.current?.stop() } catch { /* already stopped */ }
        try { micMediaRef.current?.stop() } catch { /* already stopped */ }
        try { systemMediaRef.current?.stop() } catch { /* already stopped */ }
        streamRef.current?.getTracks().forEach((t) => t.stop())
        camStreamRef.current?.getTracks().forEach((t) => t.stop())
        micStreamRef.current?.getTracks().forEach((t) => t.stop())
        systemStreamRef.current?.getTracks().forEach((t) => t.stop())
        try { window.api.stopRecord(sid) } catch { /* main process may be gone */ }
      }
    }
  }, [])

  // ---- Live circular camera preview -------------------------------------
  // Opens one dedicated camera stream on mount and draws it into a circle with
  // the EXACT same cover-crop + radial beauty math the editor/export use, so what
  // the user sees while positioning their face equals the final video. The
  // recording reuses this same stream (see beginRecording) so the camera is
  // captured exactly once.
  // Keep the latest beauty config available to the RAF draw loop without
  // re-opening the camera stream on every slider change.
  const beautyRef = useRef(beauty)
  beautyRef.current = beauty
  useEffect(() => {
    let raf = 0
    let cancelled = false

    const renderBeautyFrame = (
      source: CanvasImageSource,
      w: number,
      h: number,
      cfg: BeautyConfig
    ): HTMLCanvasElement | null => {
      const out = beautyBaseRef.current ?? document.createElement('canvas')
      beautyBaseRef.current = out
      const smoothed = beautySmoothRef.current ?? document.createElement('canvas')
      beautySmoothRef.current = smoothed
      if (out.width !== w) out.width = w
      if (out.height !== h) out.height = h
      if (smoothed.width !== w) smoothed.width = w
      if (smoothed.height !== h) smoothed.height = h
      const octx = out.getContext('2d')
      const sctx = smoothed.getContext('2d')
      if (!octx || !sctx) return null
      octx.drawImage(source, 0, 0, w, h)
      try {
        const base = octx.getImageData(0, 0, w, h)
        sctx.filter = `blur(${beautyBlurRadius(cfg)}px)`
        sctx.drawImage(source, 0, 0, w, h)
        sctx.filter = 'none'
        const smoothData = sctx.getImageData(0, 0, w, h)
        const blended = blendBeautyPixels(base.data, smoothData.data, cfg, w, h)
        const outData = new Uint8ClampedArray(new ArrayBuffer(blended.length))
        outData.set(blended)
        octx.putImageData(new ImageData(outData, w, h), 0, 0)
      } catch {
        return null
      }
      return out
    }

    const draw = (): void => {
      if (cancelled) return
      const canvas = previewCanvasRef.current
      const video = previewVideoRef.current
      if (canvas && video && video.readyState >= 2 && video.videoWidth > 0) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2)
        const size = 176 // css px; canvas is square
        const px = Math.round(size * dpr)
        if (canvas.width !== px || canvas.height !== px) {
          canvas.width = px
          canvas.height = px
        }
        const ctx = canvas.getContext('2d')
        if (ctx) {
          ctx.clearRect(0, 0, px, px)
          ctx.save()
          ctx.beginPath()
          ctx.arc(px / 2, px / 2, px / 2, 0, Math.PI * 2)
          ctx.clip()
          // Same cover math as the editor pip: cw2 = max(pip, pip*cAspect).
          const cAspect = video.videoWidth / video.videoHeight || 16 / 9
          const cw2 = Math.max(px, px * cAspect)
          const ch2 = cw2 / cAspect
          const cw = Math.round(cw2)
          const ch = Math.round(ch2)
          const cfg = beautyRef.current
          let img: CanvasImageSource = video
          if (cfg.enabled) {
            const bc = renderBeautyFrame(video, cw, ch, cfg)
            if (bc) img = bc
          }
          ctx.drawImage(img, (px - cw2) / 2, (px - ch2) / 2, cw2, ch2)
          ctx.restore()
        }
      }
      raf = requestAnimationFrame(draw)
    }

    // Open the preview camera stream. Failures are non-fatal (recording still
    // works); the camera permission prompt is the same one recording needs.
    if (cameraOn) {
      navigator.mediaDevices
        ?.getUserMedia({
          audio: false,
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
        })
        .then((s) => {
          if (cancelled) {
            s.getTracks().forEach((t) => t.stop())
            return
          }
          previewStreamRef.current = s
          const v = previewVideoRef.current
          if (v) {
            v.srcObject = s
            void v.play().catch(() => {})
          }
        })
        .catch(() => { /* preview unavailable; recording degrades gracefully */ })
    }
    raf = requestAnimationFrame(draw)

    return () => {
      cancelled = true
      if (raf) cancelAnimationFrame(raf)
      previewStreamRef.current?.getTracks().forEach((t) => t.stop())
      previewStreamRef.current = null
      if (previewVideoRef.current) previewVideoRef.current.srcObject = null
    }
    // Stream is opened once on mount; beauty changes are read via beautyRef so
    // sliders don't re-open the camera.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraOn])

  // Long-recording disk guard: the main process watches free space on the
  // recordings volume while a session is live and pushes warn/critical events.
  // On critical it has already finalized the file to protect it, so we only
  // tear down the local encoders and send the user home to the saved project.
  // The metrics readout is refreshed on a slow interval so the first-export
  // baseline stays live through a record → edit → export session.
  useEffect(() => {
    const offWarn = window.api.onDiskWarn((info) => setDiskWarn(info))
    const offCrit = window.api.onDiskCritical((info) => {
      setDiskWarn(null)
      try { mediaRef.current?.stop() } catch { /* not running */ }
      try { camMediaRef.current?.stop() } catch { /* not running */ }
      try { micMediaRef.current?.stop() } catch { /* not running */ }
      try { systemMediaRef.current?.stop() } catch { /* not running */ }
      streamRef.current?.getTracks().forEach((t) => t.stop())
      camStreamRef.current?.getTracks().forEach((t) => t.stop())
      micStreamRef.current?.getTracks().forEach((t) => t.stop())
      systemStreamRef.current?.getTracks().forEach((t) => t.stop())
      if (timerRef.current) window.clearInterval(timerRef.current)
      sessionRef.current = null
      mediaRef.current = null
      camMediaRef.current = null
      micMediaRef.current = null
      systemMediaRef.current = null
      setRecording(false)
      setPaused(false)
      setErr(
        `磁盘空间不足（剩余 ${formatBytes(info.freeBytes)}），为避免文件损坏录制已自动停止并保存。请清理磁盘空间后到项目列表查看。`
      )
      setView('home')
    })
    void window.api.getMetrics().then(setMetrics).catch(() => {})
    const t = window.setInterval(() => {
      void window.api.getMetrics().then(setMetrics).catch(() => {})
    }, 5000)
    return () => {
      offWarn()
      offCrit()
      window.clearInterval(t)
    }
  }, [setView, loadSources])

  const recheckProbe = useCallback(async (): Promise<void> => {
    setProbeBusy(true)
    setReadinessDismissed(false)
    try {
      const p = await window.api.checkAudioSetup()
      setProbe(p)
      const list = await navigator.mediaDevices?.enumerateDevices()
      if (list) setDevices(list.filter((d) => d.kind === 'audioinput'))
      // 授权状态变化后顺带刷新屏幕/窗口列表（权限生效通常需要重启应用）。
      loadSources()
    } catch {
      /* main not ready / probe failed */
    } finally {
      setProbeBusy(false)
    }
  }, [loadSources])

  const requestMic = useCallback((): void => {
    window.api.askPermission('microphone').then(() => void recheckProbe())
  }, [recheckProbe])

  const requestCamera = useCallback((): void => {
    window.api.askPermission('camera').then(() => void recheckProbe())
  }, [recheckProbe])

  const openScreenSettings = useCallback((): void => {
    void window.api.openPermissionSettings('screen')
    setErr('已打开屏幕录制权限设置。授权后请完全退出并重新打开应用，权限才会生效。')
  }, [])

  const installBlackHole = useCallback((): void => {
    void window.api.installBlackHole()
  }, [])

  // The moment system audio is enabled, default its device selector to the
  // installed BlackHole virtual input (if it is visible to the renderer). This
  // removes the "which device is the system sound?" guesswork that trips up
  // first-time users. Re-runs whenever the device list refreshes (e.g. after a
  // permission grant reveals real labels).
  useEffect(() => {
    if (!systemAudio) return
    if (systemAudioDevice) return
    const bh = findBlackHoleDevice(devices)
    if (bh) setSystemAudioDevice(bh.deviceId)
  }, [systemAudio, systemAudioDevice, devices])

  // Stop the pre-record level test. Cancels the rAF loop and releases the mic /
  // BlackHole devices; the last RMS reading is kept so the readiness report's
  // "电平测试" row still reflects what was just measured.
  const stopMeterTest = useCallback((): void => {
    if (meterRafRef.current) cancelAnimationFrame(meterRafRef.current)
    meterRafRef.current = null
    meterMicRef.current?.stream.getTracks().forEach((t) => t.stop())
    meterSysRef.current?.stream.getTracks().forEach((t) => t.stop())
    meterMicRef.current = null
    meterSysRef.current = null
    void meterCtxRef.current?.close()
    meterCtxRef.current = null
    setMetering(false)
  }, [])

  // Toggle the live pre-record level meter. Opens the selected mic (and the
  // system/BlackHole device when system audio is on) without recording, feeds
  // them through AnalyserNodes, and streams RMS readings into state every frame
  // so the readiness report shows a real "正在拾音 / 无信号" verdict. Opening the
  // mic here also triggers the macOS permission prompt — the intended "点测试
  // 电平触发授权" flow.
  const toggleMeterTest = useCallback((): void => {
    if (metering) {
      stopMeterTest()
      return
    }
    setErr(null)
    const ctx = new AudioContext()
    void ctx.resume()
    meterCtxRef.current = ctx
    const buf = new Float32Array(1024)
    const readRms = (a: AnalyserNode): number => {
      a.getFloatTimeDomainData(buf)
      let sum = 0
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
      return Math.min(1, Math.sqrt(sum / buf.length))
    }
    const tick = (): void => {
      if (meterMicRef.current) setMicLevel(readRms(meterMicRef.current.analyser))
      if (meterSysRef.current) setSystemLevel(readRms(meterSysRef.current.analyser))
      meterRafRef.current = requestAnimationFrame(tick)
    }
    const constraintsFor = (deviceId: string): MediaTrackConstraints => ({
      deviceId: deviceId ? { exact: deviceId } : undefined,
      echoCancellation: false,
      noiseSuppression: false
    })
    ;(async (): Promise<void> => {
      try {
        if (audio) {
          const s = await navigator.mediaDevices.getUserMedia({
            audio: constraintsFor(audioDevice),
            video: false
          })
          const an = ctx.createAnalyser()
          an.fftSize = 1024
          ctx.createMediaStreamSource(s).connect(an)
          meterMicRef.current = { stream: s, analyser: an }
          setMicLevel(0)
        }
        if (systemAudio) {
          const s = await navigator.mediaDevices.getUserMedia({
            audio: constraintsFor(systemAudioDevice),
            video: false
          })
          const an = ctx.createAnalyser()
          an.fftSize = 1024
          ctx.createMediaStreamSource(s).connect(an)
          meterSysRef.current = { stream: s, analyser: an }
          setSystemLevel(0)
        }
        // A successful getUserMedia grants the renderer real device labels;
        // refresh the list so BlackHole becomes detectable and the selectors
        // show names instead of blank placeholders.
        const list = await navigator.mediaDevices?.enumerateDevices()
        if (list) setDevices(list.filter((d) => d.kind === 'audioinput'))
        setMetering(true)
        meterRafRef.current = requestAnimationFrame(tick)
      } catch (e) {
        setErr(`电平测试失败：${String(e)}。Mac 上请在「系统设置 → 隐私与安全性 → 麦克风」中授权。`)
        stopMeterTest()
      }
    })()
  }, [metering, stopMeterTest, audio, systemAudio, audioDevice, systemAudioDevice])

  const selectedSource = sources.find((s) => s.id === selected) || null

  const displaySize = useCallback((): { w: number; h: number } => {
    const el = imgRef.current
    return el ? { w: el.clientWidth, h: el.clientHeight } : { w: 0, h: 0 }
  }, [])

  const localPoint = useCallback((clientX: number, clientY: number): { x: number; y: number } => {
    const el = previewRef.current
    if (!el) return { x: 0, y: 0 }
    const r = el.getBoundingClientRect()
    return { x: clientX - r.left, y: clientY - r.top }
  }, [])

  // Global drag listeners so a selection keeps tracking even when the pointer
  // leaves the preview. dragRef holds the gesture state; setCrop updates the
  // rectangle (and re-renders the overlay) on every move.
  useEffect(() => {
    if (!selectedSource) return
    const onMove = (e: MouseEvent): void => {
      const d = dragRef.current
      if (!d) return
      const p = localPoint(e.clientX, e.clientY)
      const disp = displaySize()
      const b = selectedSource.bounds
      const sx = disp.w / b.w || 1
      const sy = disp.h / b.h || 1
      if (d.mode === 'create') {
        setCrop(displayToCrop(normalizeRect({ x: d.anchorX, y: d.anchorY, w: 0, h: 0 }, p), b, disp))
      } else if (d.mode === 'move') {
        setCrop(
          clampCrop(
            {
              x: d.start.x + (p.x - d.anchorX) / sx,
              y: d.start.y + (p.y - d.anchorY) / sy,
              w: d.start.w,
              h: d.start.h
            },
            b
          )
        )
      } else {
        setCrop(
          clampCrop(
            {
              x: d.start.x,
              y: d.start.y,
              w: d.start.w + (p.x - d.anchorX) / sx,
              h: d.start.h + (p.y - d.anchorY) / sy
            },
            b
          )
        )
      }
    }
    const onUp = (): void => {
      dragRef.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [selectedSource, displaySize, localPoint])

  useEffect(() => {
    const onResize = (): void => setImgTick((v) => v + 1)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const startDrag = (e: React.MouseEvent, mode: 'move' | 'resize'): void => {
    e.stopPropagation()
    e.preventDefault()
    const p = localPoint(e.clientX, e.clientY)
    dragRef.current = { mode, anchorX: p.x, anchorY: p.y, start: { ...crop } }
    setCropEnabled(true)
  }

  const pickSource = (s: Source): void => {
    setSelected(s.id)
    const b = s.bounds
    setCrop({
      x: Math.round(b.w * 0.1),
      y: Math.round(b.h * 0.1),
      w: Math.round(b.w * 0.8),
      h: Math.round(b.h * 0.8)
    })
  }

  const toggleKeyTracking = (checked: boolean): void => {
    if (checked && !keyConsentRef.current) {
      const ok = window.confirm(
        '开启「按键记录」后，录制期间会捕获全局键盘输入（包括其他应用中的按键）。\n\n' +
          '默认隐私模式为「仅快捷键」：只记录 Ctrl / Alt / ⌘ 组合键、方向键、F1–F12 等，不会记录普通文字输入，因此不会捕获密码。\n\n' +
          '如需记录全部按键，可在开启后于下方切换为「记录全部按键」，但该模式可能包含敏感输入，请谨慎使用。\n\n' +
          '是否开启按键记录？'
      )
      if (!ok) return
      keyConsentRef.current = true
    }
    setKeyTracking(checked)
  }

  const start = (): void => {
    if (!selected || countdown !== null) return
    // Release the pre-record meter's hold on the mic / BlackHole devices before
    // the real capture opens them, and freeze the last readings for the report.
    if (metering) stopMeterTest()
    // Refuse to start when the readiness probe reports a hard blocker (denied
    // permission / missing BlackHole / full disk). This turns the old
    // "recording fails with a cryptic error after you hit record" into a
    // pre-flight check with a fix path — the core of a smooth first run.
    if (probe) {
      const r = buildWizardReport({
        probe,
        hasBlackHoleDevice: !!findBlackHoleDevice(devices),
        systemAudioOn: systemAudio,
        cameraOn: cameraOn,
        micLevel,
        systemLevel
      })
      if (!r.micReady || !r.cameraReady || !r.systemReady || !r.diskReady) {
        setErr('录制前检查未通过：请先处理下方「录制前检查」中的问题（权限 / BlackHole / 磁盘），再开始录制。')
        setReadinessDismissed(false)
        return
      }
    }
    if (!countdownEnabled) {
      void beginRecording()
      return
    }
    setCountdown(3)
    let n = 3
    countdownTimerRef.current = window.setInterval(() => {
      n -= 1
      if (n <= 0) {
        if (countdownTimerRef.current) window.clearInterval(countdownTimerRef.current)
        countdownTimerRef.current = null
        setCountdown(null)
        void beginRecording()
      } else {
        setCountdown(n)
      }
    }, 1000)
  }

  const cancelCountdown = (): void => {
    if (countdownTimerRef.current) {
      window.clearInterval(countdownTimerRef.current)
      countdownTimerRef.current = null
    }
    setCountdown(null)
  }

  const beginRecording = async (): Promise<void> => {
    if (!selected) return
    setErr(null)
    try {
      // Hide the OS cursor so we can redraw a smoothed custom cursor in
      // preview/export without double-drawing. Some Chromium builds reject the
      // `cursor` constraint → fall back to normal capture and disable the
      // custom cursor redraw for this recording so we never double it.
      const videoConstraints: Record<string, unknown> = {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: selected,
          maxWidth: 3840,
          maxHeight: 2160,
          maxFrameRate: 60
        }
      }
      if (mouseTracking) videoConstraints.cursor = 'never'
      let stream: MediaStream
      let cursorHidden = false
      // Screen capture is VIDEO-ONLY. Mic and system audio are captured on
      // separate MediaStreams / MediaRecorders so each lands in its own file and
      // can be processed (denoise / normalize / gain) independently at export,
      // then muxed as two distinct AAC tracks — the core of "麦克风与系统声分轨".
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: videoConstraints
        } as MediaStreamConstraints)
        cursorHidden = mouseTracking
      } catch {
        delete videoConstraints.cursor
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: videoConstraints
        } as MediaStreamConstraints)
      }
      streamRef.current = stream

      // Mic track — its own stream, its own file, its own encoder timeline.
      let micStream: MediaStream | null = null
      if (audio) {
        try {
          micStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              deviceId: audioDevice ? { exact: audioDevice } : undefined,
              echoCancellation: false,
              noiseSuppression: false
            },
            video: false
          })
        } catch {
          setErr('麦克风不可用，将不录制人声。')
        }
      }
      micStreamRef.current = micStream

      // System / BlackHole track — its own stream and file. Failing to open it
      // degrades to "no system track" instead of aborting the whole recording.
      let systemStream: MediaStream | null = null
      if (systemAudio) {
        try {
          systemStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              deviceId: systemAudioDevice ? { exact: systemAudioDevice } : undefined,
              echoCancellation: false,
              noiseSuppression: false
            },
            video: false
          })
        } catch {
          setErr('系统声音设备（BlackHole）不可用，将不录制系统声。请检查下方「录制前检查」。')
        }
      }
      systemStreamRef.current = systemStream

      let camStream: MediaStream | null = null
      if (cameraOn) {
        // Reuse the live preview stream so the camera is captured exactly once
        // and the recorded frames are identical to what the user saw. Open a
        // fallback capture only if preview setup failed (e.g. late permission).
        camStream = previewStreamRef.current
        if (!camStream) {
          try {
            camStream = await navigator.mediaDevices.getUserMedia({
              audio: false,
              video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
            })
            previewStreamRef.current = camStream
            const pv = previewVideoRef.current
            if (pv) {
              pv.srcObject = camStream
              void pv.play().catch(() => {})
            }
          } catch {
            setErr('摄像头不可用，将仅录制屏幕。')
          }
        }
      }
      camStreamRef.current = camStream

      const { sessionId } = await window.api.startRecord({
        audio: !!micStream,
        mouseTracking,
        keyTracking,
        keyPrivacyMode,
        customCursor: cursorHidden,
        fps: 30,
        camera: !!camStream,
        systemAudio: !!systemStream,
        beauty: beautyRef.current,
        sourceBounds: selectedSource?.bounds,
        crop: cropEnabled
          ? { x: crop.x, y: crop.y, w: Math.max(16, crop.w), h: Math.max(16, crop.h) }
          : undefined
      })
      sessionRef.current = sessionId

      // Build an audio-only MediaRecorder that pipes chunks to a main-process
      // track append channel and reports its encoder start so the main process
      // can align it to the screen timeline (screen PTS = 0 anchor).
      const startAudioRec = (
        src: MediaStream,
        send: (sid: string, chunk: ArrayBuffer) => void,
        source: 'mic' | 'system'
      ): MediaRecorder => {
        const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : 'audio/webm'
        const r = new MediaRecorder(src, { mimeType: mime })
        r.ondataavailable = (e) => {
          if (e.data.size > 0 && sessionRef.current) {
            void e.data.arrayBuffer().then((b) => send(sessionRef.current!, b))
          }
        }
        r.start(500)
        window.api.reportEncoderStart(sessionId, source, Date.now())
        return r
      }

      // Screen recorder starts FIRST: its encoder start is the timeline anchor
      // the main process rebases every other track to.
      const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9' })
      rec.ondataavailable = (e) => {
        if (e.data.size > 0 && sessionRef.current) {
          void e.data.arrayBuffer().then((buf) => window.api.sendChunk(sessionRef.current!, buf))
        }
      }
      rec.start(500)
      // Sample the wall clock the instant the screen encoder starts emitting
      // frames (its PTS=0 origin) and report it to the main process. The main
      // process set the tracker anchor (`startedAt`) when startRecord returned,
      // which is a few ms earlier; offset = this ts - startedAt re-anchors the
      // cursor/clicks/keys timeline to the picture. Both sides use Date.now()
      // (Unix epoch, ms) so the difference is directly comparable.
      window.api.reportEncoderStart(sessionId, 'screen', Date.now())
      mediaRef.current = rec

      if (micStream) micMediaRef.current = startAudioRec(micStream, window.api.sendMicChunk, 'mic')
      if (systemStream) systemMediaRef.current = startAudioRec(systemStream, window.api.sendSystemChunk, 'system')

      if (camStream) {
        const camRec = new MediaRecorder(camStream, { mimeType: 'video/webm;codecs=vp9' })
        camRec.ondataavailable = (e) => {
          if (e.data.size > 0 && sessionRef.current) {
            void e.data.arrayBuffer().then((buf) => window.api.sendCameraChunk(sessionRef.current!, buf))
          }
        }
        camRec.start(500)
        // The camera encoder starts its own PTS=0 a moment after the screen
        // encoder; reporting it lets the main process rebasing the camera clip
        // forward so the PiP lines up with the main picture.
        window.api.reportEncoderStart(sessionId, 'camera', Date.now())
        camMediaRef.current = camRec
      }

      setRecording(true)
      setPaused(false)
      setSeconds(0)
      startedAtRef.current = Date.now()
      pauseStateRef.current = createPauseState()
      timerRef.current = window.setInterval(() => {
        setSeconds(Math.floor(recordingElapsed(startedAtRef.current, pauseStateRef.current, Date.now()) / 1000))
      }, 500)
    } catch (e) {
      setErr(`录制失败：${String(e)}。Mac 上请在「系统设置 → 隐私与安全性 → 屏幕录制」中授权。`)
      // If startRecord already created a main-process session but a later step
      // (MediaRecorder construction/start, camera bring-up) failed, tear the
      // session down so we do not leak write streams, mouse/key trackers, or an
      // orphaned recording directory.
      try { mediaRef.current?.stop() } catch { /* not running */ }
      try { camMediaRef.current?.stop() } catch { /* not running */ }
      try { micMediaRef.current?.stop() } catch { /* not running */ }
      try { systemMediaRef.current?.stop() } catch { /* not running */ }
      streamRef.current?.getTracks().forEach((t) => t.stop())
      camStreamRef.current?.getTracks().forEach((t) => t.stop())
      micStreamRef.current?.getTracks().forEach((t) => t.stop())
      systemStreamRef.current?.getTracks().forEach((t) => t.stop())
      if (sessionRef.current) {
        try { window.api.cancelRecord(sessionRef.current) } catch { /* main gone */ }
        sessionRef.current = null
      }
      mediaRef.current = null
      camMediaRef.current = null
      micMediaRef.current = null
      systemMediaRef.current = null
      streamRef.current = null
      camStreamRef.current = null
      micStreamRef.current = null
      systemStreamRef.current = null
      setRecording(false)
      setPaused(false)
    }
  }

  const pause = async (): Promise<void> => {
    const rec = mediaRef.current
    if (!sessionRef.current || !rec || paused) return
    // MediaRecorder.pause is the only thing that actually freezes the encoded
    // timeline. If it is missing or the encoder is not in a recordable state,
    // freezing the math/main timelines anyway would permanently desync them
    // from the video on resume — so refuse rather than corrupt the recording.
    const canPause = typeof rec.pause === 'function' && rec.state === 'recording'
    if (!canPause) {
      setErr('当前环境不支持暂停录制，已继续录制。')
      return
    }
    // Freeze the local timer first, then tell the main process to freeze its
    // mouse/key timestamps, then halt the media encoders. Order keeps all three
    // timelines consistent around the pause boundary.
    pauseRecording(pauseStateRef.current, Date.now())
    try {
      rec.pause()
      camMediaRef.current?.pause()
      micMediaRef.current?.pause()
      systemMediaRef.current?.pause()
      await window.api.pauseRecord(sessionRef.current)
    } catch {
      /* main process may already be gone */
    }
    setPaused(true)
  }

  const resume = async (): Promise<void> => {
    if (!sessionRef.current || !paused) return
    try {
      await window.api.resumeRecord(sessionRef.current)
    } catch {
      /* main process may already be gone */
    }
    resumeRecording(pauseStateRef.current, Date.now())
    if (mediaRef.current?.state === 'paused') mediaRef.current.resume()
    if (camMediaRef.current?.state === 'paused') camMediaRef.current.resume()
    if (micMediaRef.current?.state === 'paused') micMediaRef.current.resume()
    if (systemMediaRef.current?.state === 'paused') systemMediaRef.current.resume()
    setPaused(false)
  }

  const stop = async (): Promise<void> => {
    if (timerRef.current) clearInterval(timerRef.current)
    // Claim the session id up front: nulling the ref means the unmount cleanup
    // (and any second stop) will no-op instead of double-finalizing.
    const sid = sessionRef.current
    sessionRef.current = null
    setBusy(true)
    try {
      mediaRef.current?.stop()
      camMediaRef.current?.stop()
      micMediaRef.current?.stop()
      systemMediaRef.current?.stop()
      streamRef.current?.getTracks().forEach((t) => t.stop())
      camStreamRef.current?.getTracks().forEach((t) => t.stop())
      micStreamRef.current?.getTracks().forEach((t) => t.stop())
      systemStreamRef.current?.getTracks().forEach((t) => t.stop())
      if (sid) {
        const meta: ProjectMeta = await window.api.stopRecord(sid)
        setProject(meta)
        setView('editor')
      }
    } finally {
      mediaRef.current = null
      camMediaRef.current = null
      micMediaRef.current = null
      systemMediaRef.current = null
      streamRef.current = null
      camStreamRef.current = null
      micStreamRef.current = null
      systemStreamRef.current = null
      setRecording(false)
      setPaused(false)
      setBusy(false)
    }
  }

  // Expose this page's controls to the always-mounted root hotkey listener (see
  // recording-controller.ts). A ref holds the latest closures/state so the
  // controller is registered once on mount and never goes stale across renders.
  const ctrlRef = useRef({ start, stop, pause, resume, recording, paused })
  ctrlRef.current = { start, stop, pause, resume, recording, paused }

  useEffect(
    () =>
      registerRecordingController({
        start: () => ctrlRef.current.start(),
        stop: () => ctrlRef.current.stop(),
        pause: () => ctrlRef.current.pause(),
        resume: () => ctrlRef.current.resume(),
        isRecording: () => ctrlRef.current.recording,
        isPaused: () => ctrlRef.current.paused
      }),
    []
  )

  const fmt = (s: number): string => {
    const m = Math.floor(s / 60)
    const r = s % 60
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
  }

  // Render-time readiness report. Pure: same inputs → same rows/tips, so the
  // Mac M2 acceptance run can assert the exact onboarding copy from unit tests.
  const report = probe
    ? buildWizardReport({
        probe,
        hasBlackHoleDevice: !!findBlackHoleDevice(devices),
        systemAudioOn: systemAudio,
        cameraOn: cameraOn,
        micLevel,
        systemLevel
      })
    : null
  const hasReadinessIssue =
    !!report &&
    (report.rows.some((r) => r.level === 'warn' || r.level === 'error') ||
      !report.micReady ||
      !report.cameraReady ||
      !report.systemReady ||
      !report.diskReady)
  const levelColor = (level: string): string =>
    level === 'ok' ? '#34d399' : level === 'warn' ? '#fbbf24' : '#fca5a5'

  // Pre-record live meter: RMS in [0,1] → bar width + color. Color thresholds
  // mirror buildWizardReport so the bar and the readiness row always agree.
  const meterPct = (level: number): number => (level < 0 ? 0 : Math.min(100, level * 300))
  const meterColor = (level: number): string =>
    level < 0
      ? '#3f3f46'
      : level >= METER_SIGNAL_THRESHOLD
        ? '#34d399'
        : level > 0.0001
          ? '#fbbf24'
          : '#3f3f46'
  const meterLabel = (level: number): string => {
    if (level < 0) return '未测试'
    if (level >= METER_SIGNAL_THRESHOLD) return '信号正常'
    if (level > 0.0001) return '信号偏弱'
    return '无信号'
  }

  return (
    <div className="recorder">
      {countdown !== null && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.55)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            gap: 24
          }}
        >
          <div style={{ fontSize: 128, fontWeight: 700, color: '#fff', lineHeight: 1 }}>{countdown}</div>
          <div style={{ color: '#ddd', fontSize: 16 }}>准备开始录制…</div>
          <button className="btn" onClick={cancelCountdown}>取消</button>
        </div>
      )}
      {cameraOn && (
        <div className="card cam-preview-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div style={{ position: 'relative', flex: '0 0 auto' }}>
              <canvas
                ref={previewCanvasRef}
                style={{ width: 176, height: 176, display: 'block', borderRadius: '50%', background: '#000' }}
              />
              <video ref={previewVideoRef} muted playsInline style={{ display: 'none' }} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
              <div style={{ fontWeight: 600 }}>摄像头圆形预览</div>
              <div style={{ color: 'var(--muted)', fontSize: 12, lineHeight: 1.6 }}>
                调整坐姿让脸位于圆圈中央——成品画中画就是这个构图。录制画面与预览共用同一摄像头，美颜参数会保存到成品。
              </div>
              <label className="toggle-row" style={{ gap: 6 }}>
                <input
                  type="checkbox"
                  checked={beauty.enabled}
                  onChange={(e) => setBeauty((b) => ({ ...b, enabled: e.target.checked }))}
                />{' '}
                实时美颜
              </label>
              {beauty.enabled && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                  <span style={{ color: 'var(--muted)' }}>轻量美颜不识别人脸，中心区域及背景均可能受影响；预览与导出可能略有差异。</span>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    磨皮 <input type="range" min={0} max={100} value={beauty.smooth}
                      onChange={(e) => setBeauty((b) => ({ ...b, smooth: +e.target.value }))} style={{ flex: 1 }} />
                    <span style={{ width: 28, fontVariantNumeric: 'tabular-nums' }}>{beauty.smooth}</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    美白 <input type="range" min={0} max={100} value={beauty.whitening}
                      onChange={(e) => setBeauty((b) => ({ ...b, whitening: +e.target.value }))} style={{ flex: 1 }} />
                    <span style={{ width: 28, fontVariantNumeric: 'tabular-nums' }}>{beauty.whitening}</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    提亮 <input type="range" min={0} max={100} value={beauty.brighten}
                      onChange={(e) => setBeauty((b) => ({ ...b, brighten: +e.target.value }))} style={{ flex: 1 }} />
                    <span style={{ width: 28, fontVariantNumeric: 'tabular-nums' }}>{beauty.brighten}</span>
                  </label>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      <div className="record-controls card">
        {recording ? (
          <>
            <span className="rec-dot" style={paused ? { background: '#fbbf24' } : undefined} />
            <span className="timer">{fmt(seconds)}</span>
            <span className="hint">
              {paused ? '已暂停 · 媒体、光标与按键均已冻结' : '正在录制… 点击停止进入剪辑'}
            </span>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
              {paused ? (
                <button className="btn" onClick={resume} disabled={busy}>▶ 继续</button>
              ) : (
                <button className="btn" onClick={pause} disabled={busy}>❚❚ 暂停</button>
              )}
              <button className="btn danger" onClick={stop} disabled={busy}>■ 停止并剪辑</button>
            </div>
          </>
        ) : (
          <>
            <span style={{ color: 'var(--muted)' }}>选择录制区域：</span>
            <label className="toggle-row" style={{ gap: 6 }}>
              <input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} /> 录制音频
            </label>
            {audio && (
              <select style={selectStyle} value={audioDevice} onChange={(e) => setAudioDevice(e.target.value)}>
                <option value="">默认输入设备</option>
                {devices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || `设备 ${d.deviceId.slice(0, 6)}`}
                  </option>
                ))}
              </select>
            )}
            <label className="toggle-row" style={{ gap: 6 }}>
              <input
                type="checkbox"
                checked={systemAudio}
                onChange={(e) => {
                  setSystemAudio(e.target.checked)
                  if (e.target.checked) setAudio(true)
                }}
              />{' '}
              系统声音（需 BlackHole）
            </label>
            {systemAudio && (
              <select
                style={selectStyle}
                value={systemAudioDevice}
                onChange={(e) => setSystemAudioDevice(e.target.value)}
                title="系统声音从哪个虚拟设备采集（通常为 BlackHole 2ch）"
              >
                <option value="">默认输入设备</option>
                {devices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || `设备 ${d.deviceId.slice(0, 6)}`}
                  </option>
                ))}
              </select>
            )}
            {(audio || systemAudio) && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn" style={{ padding: '4px 10px' }} onClick={toggleMeterTest}>
                  {metering ? '■ 停止电平测试' : '测试电平'}
                </button>
                {audio && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 11, color: 'var(--muted)', minWidth: 36 }}>人声</span>
                    <div style={{ width: 90, height: 8, background: 'var(--bg-3)', borderRadius: 4, overflow: 'hidden' }}>
                      <div
                        style={{
                          width: `${meterPct(micLevel)}%`,
                          height: '100%',
                          background: meterColor(micLevel),
                          transition: 'width 60ms linear, background 120ms'
                        }}
                      />
                    </div>
                    <span style={{ fontSize: 11, color: meterColor(micLevel), minWidth: 56 }}>{meterLabel(micLevel)}</span>
                  </div>
                )}
                {systemAudio && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 11, color: 'var(--muted)', minWidth: 36 }}>系统声</span>
                    <div style={{ width: 90, height: 8, background: 'var(--bg-3)', borderRadius: 4, overflow: 'hidden' }}>
                      <div
                        style={{
                          width: `${meterPct(systemLevel)}%`,
                          height: '100%',
                          background: meterColor(systemLevel),
                          transition: 'width 60ms linear, background 120ms'
                        }}
                      />
                    </div>
                    <span style={{ fontSize: 11, color: meterColor(systemLevel), minWidth: 56 }}>
                      {meterLabel(systemLevel)}
                    </span>
                  </div>
                )}
              </div>
            )}
            <label className="toggle-row" style={{ gap: 6 }}>
              <input type="checkbox" checked={cameraOn} onChange={(e) => setCameraOn(e.target.checked)} /> 摄像头画中画
            </label>
            <label className="toggle-row" style={{ gap: 6 }}>
              <input type="checkbox" checked={mouseTracking} onChange={(e) => setMouseTracking(e.target.checked)} /> 鼠标轨迹（自动缩放）
            </label>
            <label className="toggle-row" style={{ gap: 6 }}>
              <input
                type="checkbox"
                checked={keyTracking}
                onChange={(e) => toggleKeyTracking(e.target.checked)}
              />{' '}
              按键记录{keyTracking ? `（${keyPrivacyMode === 'shortcuts' ? '仅快捷键' : '全部按键'}）` : ''}
            </label>
            <label className="toggle-row" style={{ gap: 6 }}>
              <input type="checkbox" checked={countdownEnabled} onChange={(e) => setCountdownEnabled(e.target.checked)} /> 开始前倒计时 3 秒
            </label>
            <button
              className="btn"
              style={{ padding: '2px 10px', fontSize: 12 }}
              onClick={toggleMeterTest}
              disabled={recording || busy}
            >
              {metering ? '■ 停止电平测试' : '测试电平'}
            </button>
            <div style={{ marginLeft: 'auto' }}>
              <button className="btn primary" onClick={start} disabled={!selected}>● 开始录制</button>
            </div>
          </>
        )}
      </div>

      {report && hasReadinessIssue && !recording && !readinessDismissed && (
        <div className="card" style={{ padding: 12, fontSize: 12, lineHeight: 1.8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <b>录制前检查</b>
            <button
              className="btn"
              style={{ padding: '2px 8px', fontSize: 11 }}
              onClick={() => void recheckProbe()}
              disabled={probeBusy}
            >
              {probeBusy ? '检测中…' : '重新检测'}
            </button>
            <button
              className="btn"
              style={{ padding: '2px 8px', fontSize: 11 }}
              onClick={() => setReadinessDismissed(true)}
            >
              忽略
            </button>
          </div>
          {report.rows
            .filter((r) => r.level !== 'info')
            .map((row) => (
              <div key={row.key} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                <span style={{ color: levelColor(row.level), minWidth: 84 }}>{row.label}</span>
                <span style={{ flex: 1, minWidth: 160 }}>{row.message}</span>
                {row.key === 'mic' && row.level !== 'ok' && probe?.platform === 'darwin' && (
                  <button className="btn" style={{ padding: '2px 8px', fontSize: 11 }} onClick={requestMic}>
                    请求权限
                  </button>
                )}
                {row.key === 'mic' && row.level === 'error' && probe?.platform === 'darwin' && (
                  <button
                    className="btn"
                    style={{ padding: '2px 8px', fontSize: 11 }}
                    onClick={() => window.api.openPermissionSettings('microphone')}
                  >
                    打开设置
                  </button>
                )}
                {row.key === 'camera' && row.level !== 'ok' && probe?.platform === 'darwin' && (
                  <button className="btn" style={{ padding: '2px 8px', fontSize: 11 }} onClick={requestCamera}>
                    请求权限
                  </button>
                )}
                {row.key === 'camera' && row.level === 'error' && probe?.platform === 'darwin' && (
                  <button
                    className="btn"
                    style={{ padding: '2px 8px', fontSize: 11 }}
                    onClick={() => window.api.openPermissionSettings('camera')}
                  >
                    打开设置
                  </button>
                )}
                {row.key === 'screen' && row.level !== 'ok' && probe?.platform === 'darwin' && (
                  <button className="btn" style={{ padding: '2px 8px', fontSize: 11 }} onClick={openScreenSettings}>
                    打开设置
                  </button>
                )}
                {row.key === 'blackhole' && row.level !== 'ok' && probe?.platform === 'darwin' && (
                  <button className="btn" style={{ padding: '2px 8px', fontSize: 11 }} onClick={installBlackHole}>
                    终端安装
                  </button>
                )}
              </div>
            ))}
          {report.tips.length > 0 && (
            <ul style={{ margin: '8px 0 0', paddingLeft: 18, color: 'var(--muted)' }}>
              {report.tips.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {diskWarn && (
        <div className="card" style={{ padding: 12, color: '#fbbf24', fontSize: 12, lineHeight: 1.7 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <b>磁盘空间不足</b>
            <span>
              剩余 {formatBytes(diskWarn.freeBytes)}（低于 {formatBytes(diskWarn.warnBytes)} 警戒线）。录制继续中，
              请尽快清理磁盘空间，否则录制将自动停止以保护文件不被损坏。
            </span>
            <button
              className="btn"
              style={{ padding: '2px 8px', fontSize: 11, marginLeft: 'auto' }}
              onClick={() => setDiskWarn(null)}
            >
              知道了
            </button>
          </div>
        </div>
      )}

      {metrics && (
        <div className="card" style={{ padding: 10, fontSize: 11, color: 'var(--muted)', lineHeight: 1.7 }}>
          首次导出基线：
          {metrics.firstExportReady ? (
            <>
              首次导出耗时 {((metrics.timeToFirstExportMs ?? 0) / 60000).toFixed(1)} 分钟 · 首次录制后手动修改{' '}
              {metrics.firstProjectEditsBeforeExport} 处 · 导出失败 {metrics.exportFailuresBeforeFirstSuccess} 次 · 重录{' '}
              {metrics.reRecordsAtFirstExport ?? 0} 次
            </>
          ) : (
            <>尚未完成首次导出（已录制 {metrics.recordingStarts} 次）</>
          )}
          <button
            className="btn"
            style={{ padding: '1px 6px', fontSize: 10, marginLeft: 8 }}
            onClick={() => void window.api.resetMetrics().then(setMetrics)}
          >
            重置基线
          </button>
        </div>
      )}

      {err && <div className="card" style={{ padding: 12, color: '#fca5a5' }}>{err}</div>}

      {!hookOk && (
        <div className="card" style={{ padding: 10, color: '#fbbf24', fontSize: 12, lineHeight: 1.7 }}>
          全局点击钩子（uiohook）未加载：录制时无法捕获其他应用里的点击，点击涟漪与基于点击的自动缩放不会触发。请确认依赖已正确安装。
        </div>
      )}

      {!recording && keyTracking && (
        <div className="card" style={{ padding: 12, fontSize: 12, lineHeight: 1.8 }}>
          <div style={{ marginBottom: 6, color: 'var(--muted)' }}>
            按键隐私：录制期间会捕获全局按键，选择记录范围：
          </div>
          <select
            style={selectStyle}
            value={keyPrivacyMode}
            onChange={(e) => setKeyPrivacyMode(e.target.value as KeyPrivacyMode)}
          >
            <option value="shortcuts">仅快捷键（推荐）— 不记录普通文字 / 密码输入</option>
            <option value="all">记录全部按键 — 可能包含敏感输入</option>
          </select>
          <div style={{ marginTop: 6, color: keyPrivacyMode === 'all' ? '#fca5a5' : 'var(--muted)' }}>
            {keyPrivacyMode === 'shortcuts'
              ? '仅记录 Ctrl / Alt / ⌘ 组合键、方向键、F1–F12、Enter、Tab、Backspace 等；字母、数字、符号等文字输入不会被写入录制文件，可避免捕获密码。'
              : '将记录所有按键（含字母、数字、符号）。请勿在录制密码、银行卡号等敏感信息时使用此模式。'}
          </div>
        </div>
      )}

      {!recording && selectedSource && (
        <div className="card" style={{ padding: 12 }}>
          <label className="toggle-row" style={{ gap: 6, marginBottom: 8 }}>
            <input type="checkbox" checked={cropEnabled} onChange={(e) => setCropEnabled(e.target.checked)} /> 选区录制（仅录制所选矩形区域，坐标相对所选屏幕左上角）
          </label>
          <div
            ref={previewRef}
            data-img-tick={imgTick}
            onMouseDown={(e) => {
              const p = localPoint(e.clientX, e.clientY)
              dragRef.current = { mode: 'create', anchorX: p.x, anchorY: p.y, start: { ...crop } }
              setCropEnabled(true)
              e.preventDefault()
            }}
            style={{
              position: 'relative',
              width: '100%',
              maxWidth: 480,
              marginBottom: 8,
              userSelect: 'none',
              border: '1px solid var(--border)',
              borderRadius: 4,
              overflow: 'hidden',
              background: '#000',
              cursor: 'crosshair'
            }}
          >
            <img
              ref={imgRef}
              src={selectedSource.thumbnail}
              alt=""
              draggable={false}
              onLoad={() => setImgTick((v) => v + 1)}
              style={{ display: 'block', width: '100%', height: 'auto', pointerEvents: 'none' }}
            />
            {(() => {
              const disp = displaySize()
              if (disp.w === 0 || disp.h === 0) return null
              const sel = cropToDisplay(crop, selectedSource.bounds, disp)
              return (
                <>
                  <div
                    onMouseDown={(e) => startDrag(e, 'move')}
                    style={{
                      position: 'absolute',
                      left: sel.x,
                      top: sel.y,
                      width: sel.w,
                      height: sel.h,
                      border: '2px solid #38bdf8',
                      boxShadow: '0 0 0 9999px rgba(0,0,0,0.5)',
                      cursor: 'move'
                    }}
                  />
                  <div
                    onMouseDown={(e) => startDrag(e, 'resize')}
                    style={{
                      position: 'absolute',
                      left: sel.x + sel.w - 8,
                      top: sel.y + sel.h - 8,
                      width: 14,
                      height: 14,
                      background: '#38bdf8',
                      border: '1px solid #fff',
                      borderRadius: 2,
                      cursor: 'nwse-resize'
                    }}
                  />
                </>
              )
            })()}
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>
            在缩略图上拖拽可框选录制区域，拖动选区可移动，右下角手柄可缩放，数值会同步到下方输入框。
          </div>
          {cropEnabled && (
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
              <span>X <input style={numStyle} type="number" value={crop.x} onChange={(e) => setCrop({ ...crop, x: Number(e.target.value) })} /></span>
              <span>Y <input style={numStyle} type="number" value={crop.y} onChange={(e) => setCrop({ ...crop, y: Number(e.target.value) })} /></span>
              <span>宽 <input style={numStyle} type="number" value={crop.w} onChange={(e) => setCrop({ ...crop, w: Number(e.target.value) })} /></span>
              <span>高 <input style={numStyle} type="number" value={crop.h} onChange={(e) => setCrop({ ...crop, h: Number(e.target.value) })} /></span>
              <button className="btn" onClick={() => { const b = selectedSource.bounds; setCrop({ x: 0, y: 0, w: b.w, h: b.h }) }}>全屏</button>
              <span style={{ color: 'var(--muted)' }}>源尺寸：{selectedSource.bounds.w}×{selectedSource.bounds.h}</span>
            </div>
          )}
        </div>
      )}

      {!recording && sources.length === 0 && (
        <div className="card" style={{ padding: 12, fontSize: 12, lineHeight: 1.8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <b>没有可录制的屏幕/窗口</b>
            <button className="btn" style={{ padding: '2px 8px', fontSize: 11 }} onClick={loadSources} disabled={sourcesBusy}>
              {sourcesBusy ? '加载中…' : '重试加载'}
            </button>
            {probe?.platform === 'darwin' && probe.screenPermission !== 'granted' && (
              <button className="btn" style={{ padding: '2px 8px', fontSize: 11 }} onClick={openScreenSettings}>
                打开设置
              </button>
            )}
          </div>
          <div style={{ color: 'var(--muted)' }}>
            {probe?.platform === 'darwin' && probe.screenPermission !== 'granted'
              ? '通常是「屏幕录制」权限未授权：点「打开设置」授权后，必须完全退出并重新打开应用才会生效，然后点「重试加载」。'
              : '若刚授权过屏幕录制，请完全退出并重新打开应用，再点「重试加载」。'}
          </div>
        </div>
      )}

      {!recording && (
        <div className="source-grid">
          {sources.map((s) => (
            <div
              key={s.id}
              className={`source-item card ${selected === s.id ? 'selected' : ''}`}
              onClick={() => pickSource(s)}
            >
              <img className="thumb" src={s.thumbnail} alt={s.name} />
              <div className="name">{s.name}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}