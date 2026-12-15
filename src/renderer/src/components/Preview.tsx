import { useEffect, useRef } from 'react'
import { toMediaUrl } from '../../../shared/media'

interface Props {
  src: string
  currentTime: number
  playing: boolean
  onTimeUpdate: (t: number) => void
  onDuration: (d: number) => void
}

export default function Preview({ src, currentTime, playing, onTimeUpdate, onDuration }: Props): JSX.Element {
  const ref = useRef<HTMLVideoElement>(null)
  const lastSet = useRef(0)

  useEffect(() => {
    const v = ref.current
    if (!v) return
    if (Math.abs(v.currentTime - currentTime) > 0.25 && Date.now() - lastSet.current > 200) {
      v.currentTime = currentTime
    }
  }, [currentTime])

  useEffect(() => {
    const v = ref.current
    if (!v) return
    if (playing) v.play().catch(() => {})
    else v.pause()
  }, [playing])

  return (
    <video
      ref={ref}
      src={toMediaUrl(src)}
      onLoadedMetadata={(e) => onDuration(e.currentTarget.duration)}
      onTimeUpdate={(e) => onTimeUpdate(e.currentTarget.currentTime)}
      onClick={(e) => {
        const v = e.currentTarget
        lastSet.current = Date.now()
        if (v.paused) v.play().catch(() => {})
        else v.pause()
      }}
      controls
    />
  )
}