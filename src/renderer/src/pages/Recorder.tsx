import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from '../store/useStore'
import type { KeyPrivacyMode, ProjectMeta, SourceBounds } from '../../../shared/types'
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
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [cameraOn, setCameraOn] = useState(true)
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

  const mediaRef = useRef<MediaRecorder | null>(null)
  const camMediaRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const camStreamRef = useRef<MediaStream | null>(null)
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

  useEffect(() => {
    window.api.getSources().then(setSources).catch((e) => setErr(String(e)))
    window.api
      .globalHookAvailable()
      .then(setHookOk)
      .catch(() => setHookOk(false))
    navigator.mediaDevices
      ?.enumerateDevices()
      .then((list) => setDevices(list.filter((d) => d.kind === 'audioinput')))
      .catch(() => {})
    return () => {
      if (countdownTimerRef.current) window.clearInterval(countdownTimerRef.current)
      if (timerRef.current) window.clearInterval(timerRef.current)
      // Unmounting while a session is live (view change, reload, window close):
      // flush the encoders and ask the main process to finalize, so the file is
      // complete and a project is created instead of leaving a truncated orphan.
      // The main process also runs finalizeActiveSessionsForQuit as a backstop.
      const sid = sessionRef.current
      if (sid) {
        try { mediaRef.current?.stop() } catch { /* already stopped */ }
        try { camMediaRef.current?.stop() } catch { /* already stopped */ }
        streamRef.current?.getTracks().forEach((t) => t.stop())
        camStreamRef.current?.getTracks().forEach((t) => t.stop())
        try { window.api.stopRecord(sid) } catch { /* main process may be gone */ }
      }
    }
  }, [])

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
      const audioConstraints = audio
        ? ({
            deviceId: audioDevice ? { exact: audioDevice } : undefined,
            echoCancellation: false,
            noiseSuppression: false
          } as MediaTrackConstraints)
        : false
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
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraints,
          video: videoConstraints
        } as MediaStreamConstraints)
        cursorHidden = mouseTracking
      } catch {
        delete videoConstraints.cursor
        stream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraints,
          video: videoConstraints
        } as MediaStreamConstraints)
      }
      streamRef.current = stream

      let camStream: MediaStream | null = null
      if (cameraOn) {
        try {
          camStream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
          })
        } catch {
          setErr('摄像头不可用，将仅录制屏幕。')
        }
      }
      camStreamRef.current = camStream

      const { sessionId } = await window.api.startRecord({
        audio,
        mouseTracking,
        keyTracking,
        keyPrivacyMode,
        customCursor: cursorHidden,
        fps: 30,
        camera: !!camStream,
        systemAudio,
        sourceBounds: selectedSource?.bounds,
        crop: cropEnabled
          ? { x: crop.x, y: crop.y, w: Math.max(16, crop.w), h: Math.max(16, crop.h) }
          : undefined
      })
      sessionRef.current = sessionId

      const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9,opus' })
      rec.ondataavailable = (e) => {
        if (e.data.size > 0 && sessionRef.current) {
          e.data.arrayBuffer().then((buf) => window.api.sendChunk(sessionRef.current!, buf))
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

      if (camStream) {
        const camRec = new MediaRecorder(camStream, { mimeType: 'video/webm;codecs=vp9' })
        camRec.ondataavailable = (e) => {
          if (e.data.size > 0 && sessionRef.current) {
            e.data.arrayBuffer().then((buf) => window.api.sendCameraChunk(sessionRef.current!, buf))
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
      streamRef.current?.getTracks().forEach((t) => t.stop())
      camStreamRef.current?.getTracks().forEach((t) => t.stop())
      if (sessionRef.current) {
        try { window.api.cancelRecord(sessionRef.current) } catch { /* main gone */ }
        sessionRef.current = null
      }
      mediaRef.current = null
      camMediaRef.current = null
      streamRef.current = null
      camStreamRef.current = null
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
      streamRef.current?.getTracks().forEach((t) => t.stop())
      camStreamRef.current?.getTracks().forEach((t) => t.stop())
      if (sid) {
        const meta: ProjectMeta = await window.api.stopRecord(sid)
        setProject(meta)
        setView('editor')
      }
    } finally {
      mediaRef.current = null
      camMediaRef.current = null
      streamRef.current = null
      camStreamRef.current = null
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
            <div style={{ marginLeft: 'auto' }}>
              <button className="btn primary" onClick={start} disabled={!selected}>● 开始录制</button>
            </div>
          </>
        )}
      </div>

      {err && <div className="card" style={{ padding: 12, color: '#fca5a5' }}>{err}</div>}

      {!hookOk && (
        <div className="card" style={{ padding: 10, color: '#fbbf24', fontSize: 12, lineHeight: 1.7 }}>
          全局点击钩子（uiohook）未加载：录制时无法捕获其他应用里的点击，点击涟漪与基于点击的自动缩放不会触发。请确认依赖已正确安装。
        </div>
      )}

      {!recording && systemAudio && (
        <div className="card" style={{ padding: 10, color: 'var(--muted)', fontSize: 12, lineHeight: 1.7 }}>
          Mac 无法直接捕获系统声音。请安装 <b>BlackHole</b>（brew install blackhole-2ch），在「音频 MIDI 设置」里把输出设为 BlackHole，然后在上方输入设备下拉中选择 BlackHole 即可录制系统声音。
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