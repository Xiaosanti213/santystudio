import { useEffect, useRef, useState } from 'react'
import type { ManualCut, SubtitleSegment, ZoomKeyframe } from '../../../shared/types'
import { fmtTime } from '../lib/clips'

interface Props {
  duration: number
  currentTime: number
  subtitles: SubtitleSegment[]
  removedSubs: string[]
  manualCuts: ManualCut[]
  zoomKeyframes: ZoomKeyframe[]
  autoZoom: boolean
  onSeek: (t: number) => void
  onToggleSub: (id: string) => void
  onAddCut: (start: number, end: number) => void
  onRemoveCut: (id: string) => void
  onMoveKeyframe: (index: number, patch: Partial<ZoomKeyframe>) => void
  onAddKeyframe: (t: number) => void
  onRemoveKeyframe: (index: number) => void
  onBeginDrag?: () => void
  onEndDrag?: () => void
}

const TRACK_LEFT = 80
const KF_ZOOM_MIN = 1
const KF_ZOOM_MAX = 1.6

export default function Timeline(props: Props): JSX.Element {
  const {
    duration,
    currentTime,
    subtitles,
    removedSubs,
    manualCuts,
    zoomKeyframes,
    autoZoom,
    onSeek,
    onToggleSub,
    onAddCut,
    onRemoveCut,
    onMoveKeyframe,
    onAddKeyframe,
    onRemoveKeyframe,
    onBeginDrag,
    onEndDrag
  } = props

  const ref = useRef<HTMLDivElement>(null)
  const kfRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(800)
  const removed = new Set(removedSubs)

  const dragRef = useRef<
    | { kind: 'select'; startX: number; startT: number; curX: number; moved: boolean }
    | { kind: 'kf'; index: number; mode: 'auto' | 'move' | 'zoom'; startX: number; startY: number; origT: number; origZoom: number }
    | null
  >(null)
  const [sel, setSel] = useState<{ x: number; w: number } | null>(null)
  const [, force] = useState(0)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth - TRACK_LEFT))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const pxPerSec = width / Math.max(duration, 1)
  const playheadX = TRACK_LEFT + currentTime * pxPerSec
  const ticks = Math.min(20, Math.max(2, Math.floor(duration / 5)))
  const tickStep = duration / ticks

  const timeFromX = (clientX: number): number => {
    const el = ref.current
    if (!el) return 0
    const rect = el.getBoundingClientRect()
    return Math.max(0, Math.min(duration, (clientX - rect.left - TRACK_LEFT) / pxPerSec))
  }

  useEffect(() => {
    const onMove = (e: MouseEvent): void => {
      const d = dragRef.current
      if (!d) return
      if (d.kind === 'select') {
        if (Math.abs(e.clientX - d.startX) > 4) d.moved = true
        d.curX = e.clientX
        const el = ref.current
        if (el) {
          const rect = el.getBoundingClientRect()
          const x1 = Math.max(TRACK_LEFT, Math.min(d.startX, e.clientX) - rect.left)
          const x2 = Math.min(rect.width, Math.max(d.startX, e.clientX) - rect.left)
          setSel({ x: x1, w: Math.max(0, x2 - x1) })
        }
      } else if (d.kind === 'kf') {
        if (d.mode === 'auto') {
          const dx = Math.abs(e.clientX - d.startX)
          const dy = Math.abs(e.clientY - d.startY)
          if (Math.max(dx, dy) > 5) d.mode = dy > dx ? 'zoom' : 'move'
        }
        if (d.mode === 'move') {
          const t = timeFromX(e.clientX)
          onMoveKeyframe(d.index, { t })
        } else if (d.mode === 'zoom') {
          const el = kfRef.current
          if (!el) return
          const rect = el.getBoundingClientRect()
          const y = e.clientY - rect.top
          const zoom = KF_ZOOM_MAX - ((y / rect.height) * (KF_ZOOM_MAX - KF_ZOOM_MIN))
          onMoveKeyframe(d.index, { zoom: Math.max(KF_ZOOM_MIN, Math.min(KF_ZOOM_MAX, zoom)) })
        }
        force((n) => n + 1)
      }
    }
    const onUp = (e: MouseEvent): void => {
      const d = dragRef.current
      if (!d) return
      if (d.kind === 'select') {
        if (d.moved) {
          const t1 = timeFromX(Math.min(d.startX, d.curX))
          const t2 = timeFromX(Math.max(d.startX, d.curX))
          if (t2 - t1 > 0.2) onAddCut(t1, t2)
        } else {
          onSeek(timeFromX(e.clientX))
        }
        setSel(null)
      }
      onEndDrag?.()
      dragRef.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [pxPerSec, duration, onSeek, onAddCut, onMoveKeyframe, onBeginDrag, onEndDrag])

  return (
    <div className="timeline" ref={ref}>
      <div
        className="ruler"
        style={{ cursor: 'pointer' }}
        onMouseDown={(e) => {
          // 点击刻度尺任意位置直接跳转播放头（视频轨道单击也支持 seek）。
          e.preventDefault()
          onSeek(timeFromX(e.clientX))
        }}
      >
        <div className="track-label">时间</div>
        {Array.from({ length: ticks + 1 }).map((_, i) => (
          <div key={i} className="tick" style={{ left: TRACK_LEFT + i * tickStep * pxPerSec }} title={fmtTime(i * tickStep)} />
        ))}
      </div>
      <div
        className="track video"
        onMouseDown={(e) => {
          const rect = ref.current?.getBoundingClientRect()
          if (!rect) return
          dragRef.current = { kind: 'select', startX: e.clientX, startT: (e.clientX - rect.left - TRACK_LEFT) / pxPerSec, curX: e.clientX, moved: false }
          onBeginDrag?.()
        }}
      >
        <div className="track-label">视频</div>
        <div className="seg video-seg" style={{ left: TRACK_LEFT, width: duration * pxPerSec }} />
        {subtitles.flatMap((s) => {
          const cuts: { id: string; start: number; end: number }[] = []
          if (removed.has(s.id)) cuts.push({ id: s.id, start: s.start, end: s.end })
          else if (s.words) {
            for (const w of s.words) {
              if (removed.has(w.id)) cuts.push({ id: w.id, start: w.start, end: w.end })
            }
          }
          return cuts.map((c) => (
            <div
              key={c.id}
              style={{
                position: 'absolute',
                left: TRACK_LEFT + c.start * pxPerSec,
                width: Math.max(2, (c.end - c.start) * pxPerSec),
                top: 4,
                bottom: 4,
                background: 'rgba(239,68,68,.45)',
                borderRadius: 4
              }}
            />
          ))
        })}
        {manualCuts.map((c) => (
          <div
            key={c.id}
            className="cut-region"
            style={{ left: TRACK_LEFT + c.start * pxPerSec, width: Math.max(2, (c.end - c.start) * pxPerSec) }}
            title={`手动剪辑 ${fmtTime(c.start)}–${fmtTime(c.end)}（点击移除）`}
            onClick={(e) => {
              e.stopPropagation()
              onRemoveCut(c.id)
            }}
          />
        ))}
        {sel && <div className="timeline-sel" style={{ left: sel.x, width: sel.w }} />}
      </div>
      <div className="track sub" style={{ height: 56 }}>
        <div className="track-label">字幕</div>
        {subtitles.map((s) => (
          <div
            key={s.id}
            className={`seg sub-seg ${removed.has(s.id) ? 'removed' : ''}`}
            style={{
              left: TRACK_LEFT + s.start * pxPerSec,
              width: Math.max(3, (s.end - s.start) * pxPerSec),
              top: 4,
              bottom: 4,
              opacity: removed.has(s.id) ? 0.3 : 1
            }}
            onClick={(e) => {
              e.stopPropagation()
              onToggleSub(s.id)
            }}
            title={s.text}
          />
        ))}
      </div>
      {autoZoom && (
        <div
          className="kf-track"
          ref={kfRef}
          onDoubleClick={(e) => {
            e.stopPropagation()
            onAddKeyframe(timeFromX(e.clientX))
          }}
          title="双击添加缩放关键帧；左右拖动改时间，上下拖动改缩放；右键删除"
        >
          <div className="track-label">缩放</div>
          {zoomKeyframes.map((k, i) => {
            const yRatio = (KF_ZOOM_MAX - k.zoom) / (KF_ZOOM_MAX - KF_ZOOM_MIN)
            return (
              <div
                key={i}
                className="kf-diamond"
                style={{ left: TRACK_LEFT + k.t * pxPerSec, top: 6 + yRatio * 24 }}
                onMouseDown={(e) => {
                  e.stopPropagation()
                  dragRef.current = { kind: 'kf', index: i, mode: 'auto', startX: e.clientX, startY: e.clientY, origT: k.t, origZoom: k.zoom }
                  onBeginDrag?.()
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  onRemoveKeyframe(i)
                }}
                title={`t=${k.t.toFixed(2)}s zoom=${k.zoom.toFixed(2)}`}
              />
            )
          })}
        </div>
      )}
      <div className="playhead" style={{ left: playheadX }} />
    </div>
  )
}