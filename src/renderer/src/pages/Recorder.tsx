import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store/useStore'
import type { ProjectMeta } from '../../../shared/types'

interface Source { id: string; name: string; thumbnail: string }

export default function Recorder(): JSX.Element {
  const setView = useStore((s) => s.setView)
  const setProject = useStore((s) => s.setProject)
  const [sources, setSources] = useState<Source[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [audio, setAudio] = useState(true)
  const [mouseTracking, setMouseTracking] = useState(true)
  const [recording, setRecording] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const mediaRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const sessionRef = useRef<string | null>(null)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    window.api.getSources().then(setSources).catch((e) => setErr(String(e)))
  }, [])

  const start = async (): Promise<void> => {
    if (!selected) return
    setErr(null)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audio
          ? {
              mandatory: {
                chromeMediaSource: 'desktop',
                chromeMediaSourceId: selected
              }
            }
          : false,
        video: {
          mandatory: {
            chromeMediaSource: 'desktop',
            chromeMediaSourceId: selected,
            maxWidth: 3840,
            maxHeight: 2160,
            maxFrameRate: 60
          }
        }
      } as MediaStreamConstraints)
      streamRef.current = stream

      const { sessionId } = await window.api.startRecord({ audio, mouseTracking, fps: 30 })
      sessionRef.current = sessionId

      const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9,opus' })
      rec.ondataavailable = (e) => {
        if (e.data.size > 0 && sessionRef.current) {
          e.data.arrayBuffer().then((buf) => window.api.sendChunk(sessionRef.current!, buf))
        }
      }
      rec.start(500)
      mediaRef.current = rec
      setRecording(true)
      setSeconds(0)
      const started = Date.now()
      timerRef.current = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 500)
    } catch (e) {
      setErr(`录制失败：${String(e)}。Mac 上请在「系统设置 → 隐私与安全性 → 屏幕录制」中授权。`)
    }
  }

  const stop = async (): Promise<void> => {
    if (timerRef.current) clearInterval(timerRef.current)
    setBusy(true)
    try {
      mediaRef.current?.stop()
      streamRef.current?.getTracks().forEach((t) => t.stop())
      if (sessionRef.current) {
        const meta: ProjectMeta = await window.api.stopRecord(sessionRef.current)
        setProject(meta)
        setView('editor')
      }
    } finally {
      setRecording(false)
      setBusy(false)
    }
  }

  const fmt = (s: number): string => {
    const m = Math.floor(s / 60)
    const r = s % 60
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
  }

  return (
    <div className="recorder">
      <div className="record-controls card">
        {recording ? (
          <>
            <span className="rec-dot" />
            <span className="timer">{fmt(seconds)}</span>
            <span className="hint">正在录制… 点击停止进入剪辑</span>
            <div style={{ marginLeft: 'auto' }}>
              <button className="btn danger" onClick={stop} disabled={busy}>■ 停止并剪辑</button>
            </div>
          </>
        ) : (
          <>
            <span style={{ color: 'var(--muted)' }}>选择录制区域：</span>
            <label className="toggle-row" style={{ gap: 6 }}>
              <input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} /> 录制音频
            </label>
            <label className="toggle-row" style={{ gap: 6 }}>
              <input type="checkbox" checked={mouseTracking} onChange={(e) => setMouseTracking(e.target.checked)} /> 鼠标轨迹（自动缩放）
            </label>
            <div style={{ marginLeft: 'auto' }}>
              <button className="btn primary" onClick={start} disabled={!selected}>● 开始录制</button>
            </div>
          </>
        )}
      </div>

      {err && <div className="card" style={{ padding: 12, color: '#fca5a5' }}>{err}</div>}

      {!recording && (
        <div className="source-grid">
          {sources.map((s) => (
            <div
              key={s.id}
              className={`source-item card ${selected === s.id ? 'selected' : ''}`}
              onClick={() => setSelected(s.id)}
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