import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store/useStore'
import Preview from '../components/Preview'
import Timeline from '../components/Timeline'
import { computeKeepClips, fmtTime } from '../lib/clips'

export default function Editor(): JSX.Element {
  const project = useStore((s) => s.project)
  const updateProject = useStore((s) => s.updateProject)
  const setView = useStore((s) => s.setView)

  const [currentTime, setCurrentTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [duration, setDuration] = useState(project?.duration ?? 0)
  const [removedSubs, setRemovedSubs] = useState<string[]>([])
  const [transcribing, setTranscribing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [progress, setProgress] = useState(0)
  const [whisper, setWhisper] = useState<{ bin: boolean; model: boolean } | null>(null)
  const [autoZoom, setAutoZoom] = useState(project?.autoZoom ?? true)
  const [cursorEffects, setCursorEffects] = useState(project?.cursorEffects ?? true)
  const [burnSubs, setBurnSubs] = useState(true)
  const [outWidth, setOutWidth] = useState(project?.width ?? 1920)
  const skippingRef = useRef(false)

  useEffect(() => {
    window.api.whisperStatus().then(setWhisper).catch(() => {})
    const off = window.api.onExportProgress((p) => setProgress(p))
    return off
  }, [])

  if (!project) {
    return (
      <div className="empty" style={{ padding: 60 }}>
        未选择项目 <button className="btn" onClick={() => setView('home')}>返回</button>
      </div>
    )
  }

  const removedSet = new Set(removedSubs)
  const keepClips = useMemo(
    () => computeKeepClips(duration, project.subtitles, removedSubs),
    [duration, project.subtitles, removedSubs]
  )

  const toggleSub = (id: string): void => {
    setRemovedSubs((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    )
  }

  const onTimeUpdate = (t: number): void => {
    if (skippingRef.current) return
    for (const s of project.subtitles) {
      if (removedSet.has(s.id) && t >= s.start && t < s.end) {
        skippingRef.current = true
        setCurrentTime(s.end)
        setTimeout(() => (skippingRef.current = false), 80)
        return
      }
    }
    setCurrentTime(t)
  }

  const genSubs = async (lang: string): Promise<void> => {
    setTranscribing(true)
    try {
      const subs = await window.api.transcribe(project.id, lang)
      updateProject({ subtitles: subs })
      setRemovedSubs([])
    } finally {
      setTranscribing(false)
    }
  }

  const doExport = async (): Promise<void> => {
    const outPath = await window.api.saveVideoDialog()
    if (!outPath) return
    updateProject({ clips: keepClips, autoZoom, cursorEffects })
    setExporting(true)
    setProgress(0)
    try {
      await window.api.exportVideo({
        projectId: project.id,
        outPath,
        width: outWidth,
        height: Math.round((outWidth * project.height) / project.width),
        fps: project.fps || 30,
        autoZoom,
        cursorEffects,
        burnSubtitles: burnSubs
      })
      alert('导出完成：' + outPath)
    } catch (e) {
      alert('导出失败：' + String(e))
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="editor">
      <div className="editor-body">
        <div className="preview-area">
          <Preview
            src={project.videoPath}
            currentTime={currentTime}
            playing={playing}
            onTimeUpdate={onTimeUpdate}
            onDuration={(d) => setDuration(d || project.duration)}
          />
        </div>
        <aside className="side-panel">
          <div className="panel-section">
            <h4>AI 字幕</h4>
            <div style={{ marginBottom: 10, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <span className={`badge ${whisper?.model ? 'ok' : 'warn'}`}>
                {whisper?.model ? '本地模型就绪' : '未检测到本地模型（将生成演示字幕）'}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn primary" onClick={() => genSubs('zh')} disabled={transcribing}>
                {transcribing ? '生成中…' : '生成中文字幕'}
              </button>
              <button className="btn" onClick={() => genSubs('en')} disabled={transcribing}>英文</button>
            </div>
            <p style={{ color: 'var(--muted)', fontSize: 11, marginTop: 8 }}>
              本机 Whisper 离线转写，不上传任何音频。删除字幕段 = 剪掉对应画面。
            </p>
          </div>

          <div className="panel-section">
            <h4>字幕（{project.subtitles.length} 段，已删 {removedSubs.length}）</h4>
            <div className="subtitle-list" style={{ maxHeight: 260 }}>
              {project.subtitles.length === 0 && <div className="empty" style={{ padding: 16 }}>暂无字幕</div>}
              {project.subtitles.map((s) => (
                <div
                  key={s.id}
                  className={`subtitle-item ${removedSet.has(s.id) ? 'removed' : ''}`}
                  onClick={() => toggleSub(s.id)}
                >
                  <span className="time">{fmtTime(s.start)}</span>
                  <span style={{ flex: 1 }}>{s.text}</span>
                  <button className="del" onClick={(e) => { e.stopPropagation(); toggleSub(s.id) }}>✕</button>
                </div>
              ))}
            </div>
          </div>

          <div className="panel-section">
            <h4>效果</h4>
            <div className="toggle-row">
              <span>自动缩放聚焦（跟随鼠标）</span>
              <input type="checkbox" checked={autoZoom} onChange={(e) => setAutoZoom(e.target.checked)} disabled={project.mouse.length === 0} />
            </div>
            <div className="toggle-row">
              <span>光标点击特效</span>
              <input type="checkbox" checked={cursorEffects} onChange={(e) => setCursorEffects(e.target.checked)} />
            </div>
            <div className="toggle-row">
              <span>导出时烧录字幕</span>
              <input type="checkbox" checked={burnSubs} onChange={(e) => setBurnSubs(e.target.checked)} />
            </div>
          </div>

          <div className="panel-section" style={{ marginTop: 'auto' }}>
            <h4>导出</h4>
            <div className="toggle-row" style={{ marginBottom: 10 }}>
              <span>分辨率宽</span>
              <select value={outWidth} onChange={(e) => setOutWidth(+e.target.value)} style={{ background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 6, padding: '4px 8px' }}>
                <option value={1920}>1920（1080p）</option>
                <option value={2560}>2560（2K）</option>
                <option value={3840}>3840（4K）</option>
                <option value={1280}>1280（720p）</option>
              </select>
            </div>
            {exporting && <div className="progress" style={{ marginBottom: 10 }}><div style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
            <button className="btn primary" style={{ width: '100%' }} onClick={doExport} disabled={exporting}>
              {exporting ? `导出中 ${Math.round(progress * 100)}%` : '导出 MP4'}
            </button>
          </div>
        </aside>
      </div>
      <div className="timeline-area">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8 }}>
          <button className="btn" onClick={() => setPlaying((p) => !p)}>{playing ? '⏸ 暂停' : '▶ 播放'}</button>
          <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--muted)' }}>{fmtTime(currentTime)} / {fmtTime(duration)}</span>
          <span style={{ marginLeft: 'auto', color: 'var(--muted)', fontSize: 12 }}>点击字幕块可剪/恢复，点击时间轴任意位置跳转</span>
        </div>
        <Timeline
          duration={duration}
          currentTime={currentTime}
          subtitles={project.subtitles}
          removedSubs={removedSubs}
          onSeek={(t) => { setCurrentTime(t); setPlaying(false) }}
          onToggleSub={toggleSub}
        />
      </div>
    </div>
  )
}