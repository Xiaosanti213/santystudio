import { useEffect, useState } from 'react'
import { useStore } from '../store/useStore'
import { toast } from '../store/toast'
import { toMediaUrl } from '../../../shared/media'
import { sanitizeProjectName } from '../../../shared/project-name'
import type { ProjectMeta } from '../../../shared/types'

export default function Home(): JSX.Element {
  const setView = useStore((s) => s.setView)
  const setProject = useStore((s) => s.setProject)
  const [projects, setProjects] = useState<ProjectMeta[]>([])
  const [importing, setImporting] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [missingVideo, setMissingVideo] = useState<Record<string, boolean>>({})
  const [busyId, setBusyId] = useState<string | null>(null)

  const checkMissing = async (list: ProjectMeta[]): Promise<void> => {
    const map: Record<string, boolean> = {}
    await Promise.all(
      list.map(async (p) => {
        const status = await window.api.mediaStatus(p.id)
        const video = status?.find((s) => s.field === 'videoPath')
        if (video && !video.exists) map[p.id] = true
      })
    )
    setMissingVideo(map)
  }

  const refresh = (): void => {
    window.api
      .listProjects()
      .then((list) => {
        setProjects(list)
        checkMissing(list)
      })
      .catch(() => {})
  }

  useEffect(refresh, [])

  const open = (p: ProjectMeta): void => {
    if (renamingId) return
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

  const beginRename = (e: React.MouseEvent, p: ProjectMeta): void => {
    e.stopPropagation()
    setRenamingId(p.id)
    setRenameValue(p.name)
  }

  const commitRename = async (): Promise<void> => {
    if (!renamingId) return
    const clean = sanitizeProjectName(renameValue)
    setRenamingId(null)
    if (!clean) return
    const current = projects.find((p) => p.id === renamingId)
    if (current && current.name === clean) return
    const updated = await window.api.renameProject(renamingId, clean)
    if (updated) setProjects((list) => list.map((p) => (p.id === updated.id ? updated : p)))
  }

  const cancelRename = (): void => {
    setRenamingId(null)
    setRenameValue('')
  }

  const onDelete = async (e: React.MouseEvent, p: ProjectMeta): Promise<void> => {
    e.stopPropagation()
    if (!window.confirm(`确定删除项目「${p.name}」？此操作不可恢复。`)) return
    await window.api.deleteProject(p.id)
    setProjects((list) => list.filter((x) => x.id !== p.id))
  }

  const onRelocate = async (e: React.MouseEvent, p: ProjectMeta): Promise<void> => {
    e.stopPropagation()
    const path = await window.api.openVideoDialog()
    if (!path) return
    setBusyId(p.id)
    try {
      const updated = await window.api.relocateMedia(p.id, 'videoPath', path, true)
      if (updated) {
        setProjects((list) => list.map((x) => (x.id === updated.id ? updated : x)))
        setMissingVideo((m) => ({ ...m, [p.id]: false }))
        toast.success('已重新定位视频并复制到项目内，项目现在可独立使用')
      }
    } catch (err) {
      toast.error(String(err))
    } finally {
      setBusyId(null)
    }
  }

  const onPackage = async (e: React.MouseEvent, p: ProjectMeta): Promise<void> => {
    e.stopPropagation()
    setBusyId(p.id)
    try {
      const res = await window.api.packageProject(p.id)
      if (res) toast.success(`已打包到：${res.destDir}（共 ${res.fileCount} 个文件）`)
    } catch (err) {
      toast.error(String(err))
    } finally {
      setBusyId(null)
    }
  }

  const onImportPackage = async (): Promise<void> => {
    try {
      const meta = await window.api.importProjectPackage()
      if (!meta) return
      setProjects((list) => [meta, ...list])
      setMissingVideo((m) => ({ ...m, [meta.id]: false }))
      toast.success('已导入项目包')
    } catch (err) {
      toast.error(String(err))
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
        <button className="btn" onClick={onImportPackage}>导入项目包</button>
      </div>
      <h3 style={{ color: 'var(--muted)', fontSize: 13, fontWeight: 600 }}>最近项目</h3>
      {projects.length === 0 ? (
        <div className="empty">还没有项目，点击「开始录制」创建第一个</div>
      ) : (
        <div className="project-grid">
          {projects.map((p) => {
            const lost = !!missingVideo[p.id]
            const busy = busyId === p.id
            return (
              <div key={p.id} className="card project-card" onClick={() => open(p)}>
                <div className="thumb" style={{ position: 'relative', overflow: 'hidden' }}>
                  {!lost && (
                    <video
                      className="thumb-video"
                      src={toMediaUrl(p.videoPath)}
                      muted
                      playsInline
                      preload="metadata"
                      // 定位到首帧附近：浏览器不会把 mp4 当 CSS 背景渲染，
                      // 必须用 <video> 元素 + currentTime 才能显示缩略图。
                      onLoadedMetadata={(e) => {
                        const v = e.currentTarget
                        try { v.currentTime = Math.min(0.1, Math.max(0, v.duration / 2)) } catch { /* not seekable */ }
                      }}
                    />
                  )}
                  {lost && (
                    <div
                      onClick={(e) => { e.stopPropagation(); onRelocate(e, p) }}
                      style={{
                        position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
                        background: 'rgba(0,0,0,0.55)', color: '#ffb454', fontSize: 12, fontWeight: 600, textAlign: 'center',
                        padding: 8, cursor: 'pointer'
                      }}
                      title="点击重新定位视频"
                    >
                      ⚠ 源视频丢失<br />点击重新定位
                    </div>
                  )}
                </div>
                {renamingId === p.id ? (
                  <input
                    autoFocus
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onClick={(e) => e.stopPropagation()}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename()
                      else if (e.key === 'Escape') cancelRename()
                    }}
                    style={{ width: '100%', marginTop: 4, padding: '2px 4px' }}
                  />
                ) : (
                  <h3>{p.name}</h3>
                )}
                <div className="meta">
                  {lost ? <span style={{ color: '#ffb454' }}>媒体缺失 · </span> : null}
                  {p.duration.toFixed(1)}s · {p.width}×{p.height} · {new Date(p.createdAt).toLocaleString()}
                </div>
                <div className="card-actions" onClick={(e) => e.stopPropagation()}>
                  {lost && (
                    <button className="btn primary" onClick={(e) => onRelocate(e, p)} disabled={busy}>重新定位</button>
                  )}
                  <button className="btn" onClick={(e) => onPackage(e, p)} disabled={busy}>打包项目</button>
                  <button className="btn" onClick={(e) => beginRename(e, p)}>重命名</button>
                  <button className="btn danger" onClick={(e) => onDelete(e, p)}>删除</button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}