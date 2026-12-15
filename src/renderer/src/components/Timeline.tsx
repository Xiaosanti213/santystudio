import { useEffect, useRef, useState } from 'react'
import type { SubtitleSegment } from '../../../shared/types'
import { fmtTime } from '../lib/clips'

interface Props {
  duration: number
  currentTime: number
  subtitles: SubtitleSegment[]
  removedSubs: string[]
  onSeek: (t: number) => void
  onToggleSub: (id: string) => void
}

export default function Timeline({
  duration,
  currentTime,
  subtitles,
  removedSubs,
  onSeek,
  onToggleSub
}: Props): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(800)
  const removed = new Set(removedSubs)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth - 80))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const pxPerSec = width / Math.max(duration, 1)
  const playheadX = 80 + currentTime * pxPerSec
  const ticks = Math.min(20, Math.max(2, Math.floor(duration / 5)))
  const tickStep = duration / ticks

  const seekFromEvent = (clientX: number): void => {
    const el = ref.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const x = clientX - rect.left - 80
    onSeek(Math.max(0, Math.min(duration, x / pxPerSec)))
  }

  return (
    <div className="timeline" ref={ref} onMouseDown={(e) => seekFromEvent(e.clientX)}>
      <div className="ruler">
        <div className="track-label">时间</div>
        {Array.from({ length: ticks + 1 }).map((_, i) => (
          <div key={i} className="tick" style={{ left: 80 + i * tickStep * pxPerSec }} title={fmtTime(i * tickStep)} />
        ))}
      </div>
      <div className="track video">
        <div className="track-label">视频</div>
        <div
          className="seg video-seg"
          style={{ left: 80, width: duration * pxPerSec }}
        />
        {subtitles.filter((s) => removed.has(s.id)).map((s) => (
          <div
            key={s.id}
            style={{
              position: 'absolute',
              left: 80 + s.start * pxPerSec,
              width: Math.max(2, (s.end - s.start) * pxPerSec),
              top: 4,
              bottom: 4,
              background: 'rgba(239,68,68,.45)',
              borderRadius: 4
            }}
          />
        ))}
      </div>
      <div className="track sub" style={{ height: 56 }}>
        <div className="track-label">字幕</div>
        {subtitles.map((s) => (
          <div
            key={s.id}
            className={`seg sub-seg ${removed.has(s.id) ? 'removed' : ''}`}
            style={{
              left: 80 + s.start * pxPerSec,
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
      <div className="playhead" style={{ left: playheadX }} />
    </div>
  )
}