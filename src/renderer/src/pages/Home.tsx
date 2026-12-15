import { useEffect, useState } from 'react'
import { useStore } from '../store/useStore'
import { toMediaUrl } from '../../../shared/media'
import type { ProjectMeta } from '../../../shared/types'

export default function Home(): JSX.Element {
  const setView = useStore((s) => s.setView)
  const setProject = useStore((s) => s.setProject)
  const [projects, setProjects] = useState<ProjectMeta[]>([])
  const [importing, setImporting] = useState(false)

  const refresh = (): void => {
    window.api.listProjects().then(setProjects).catch(() => {})
  }

  useEffect(refresh, [])

  const open = (p: ProjectMeta): void => {
    setProject(p)
    setView('editor')
  }

  const onImport = async (): Promise<void> => {
    const path = await window.api.openVideoDialog()
    if (!path) return
    setImporting(true)
    try {
      const meta = await window.api.importVideo(path)
      setProjects([meta, ...projects])
      open(meta)
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className="home">
      <div className="hero">
        <h1>录制 · 剪辑 · 本地 AI 字幕</h1>
        <p>对标 Oil Studio / Screen Studio —— 录屏自动聚焦、逐字剪辑、本机 Whisper 字幕，全流程本地处理。</p>
      </div>
      <div className="actions">
        <button className="btn primary" onClick={() => setView('recorder')}>● 开始录制</button>
        <button className="btn" onClick={onImport} disabled={importing}>导入视频</button>
      </div>
      <h3 style={{ color: 'var(--muted)', fontSize: 13, fontWeight: 600 }}>最近项目</h3>
      {projects.length === 0 ? (
        <div className="empty">还没有项目，点击「开始录制」创建第一个</div>
      ) : (
        <div className="project-grid">
          {projects.map((p) => (
            <div key={p.id} className="card project-card" onClick={() => open(p)}>
              <div className="thumb" style={{ backgroundImage: `url(${toMediaUrl(p.videoPath)})` }} />
              <h3>{p.name}</h3>
              <div className="meta">{p.duration.toFixed(1)}s · {p.width}×{p.height} · {new Date(p.createdAt).toLocaleString()}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}