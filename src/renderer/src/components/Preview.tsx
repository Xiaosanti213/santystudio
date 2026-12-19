import { useEffect, useRef } from 'react'
import { toMediaUrl } from '../../../shared/media'
import type {
  Annotation,
  BackgroundConfig,
  BeautyConfig,
  CameraConfig,
  Clip,
  KeyPressEvent,
  MaskRegion,
  MousePoint,
  SubtitleSegment,
  SubtitleStyle
} from '../../../shared/types'
import { blendBeautyPixels } from '../../../shared/beauty'
import { buildZoomKeyframes, sampleZoomAt, type ZoomKeyframe } from '../../../shared/zoom'
import { MOTION_BLUR_WEIGHTS } from '../../../shared/motion-blur'
import { clampSpeed } from '../../../shared/speed'
import { keyDisplayWindows, visibleKeyWindow } from '../../../shared/key-display'
import { sampleCursorAt } from '../../../shared/cursor'
import { spotlightAt } from '../../../shared/spotlight'
import { cursorTrailAt } from '../../../shared/cursor-trail'
import { computeDuckGain, DUCK_FLOOR, DUCK_THRESHOLD } from '../../../shared/audio'
import { fadeFactor } from '../../../shared/fade'
import { visibleSubtitleText } from '../../../shared/subtitle-text'
import {
  annotationActiveAt,
  annotationPixelRect,
  annotationScale,
  arrowPolygon
} from '../../../shared/annotations'
import { keepClipAtSource, nextKeepStartAfter, clipSourceEnd, sourceToEditedTime } from '../lib/clips'
import { clampTransitionDuration, baseToTransitioned, hitTransition, crossfadeWeights } from '../../../shared/transitions'

interface Props {
  src: string
  cameraSrc?: string
  currentTime: number
  playing: boolean
  onTimeUpdate: (t: number) => void
  onPlayingChange?: (playing: boolean) => void
  onDuration: (d: number) => void
  onVideoError?: () => void
  width: number
  height: number
  mouse: MousePoint[]
  keys: KeyPressEvent[]
  subtitles: SubtitleSegment[]
  removedIds: string[]
  clips: Clip[]
  autoZoom: boolean
  cursorEffects: boolean
  customCursor: boolean
  cursorSpotlight: boolean
  cursorTrail: boolean
  speed: number
  showKeypresses: boolean
  burnSubtitles: boolean
  subtitleStyle: SubtitleStyle
  masks: MaskRegion[]
  annotations: Annotation[]
  camera: CameraConfig
  background: BackgroundConfig
  beauty: BeautyConfig
  motionBlur: boolean
  musicSrc?: string
  musicVolume?: number
  musicDucking?: boolean
  editedDuration: number
  voiceVolume?: number
  fadeIn?: number
  fadeOut?: number
  transitionDuration?: number
  zoomKeyframes?: ZoomKeyframe[]
  editingMasks?: boolean
  selectedMask?: number | null
  onSelectMask?: (i: number | null) => void
  onMaskUpdate?: (i: number, patch: Partial<MaskRegion>) => void
  onMaskCreate?: (region: Omit<MaskRegion, 'id'>) => void
  onMaskBegin?: () => void
  onMaskCommit?: () => void
  editingAnnotations?: boolean
  annotationDraftType?: Annotation['type']
  selectedAnnotation?: number | null
  onSelectAnnotation?: (i: number | null) => void
  onAnnotationUpdate?: (i: number, patch: Partial<Annotation>) => void
  onAnnotationCreate?: (region: Omit<Annotation, 'id'>) => void
  onAnnotationBegin?: () => void
  onAnnotationCommit?: () => void
}

interface DrawState {
  currentTime: number
  mouse: MousePoint[]
  keys: KeyPressEvent[]
  subtitles: SubtitleSegment[]
  removedIds: Set<string>
  autoZoom: boolean
  cursorEffects: boolean
  customCursor: boolean
  cursorSpotlight: boolean
  cursorTrail: boolean
  showKeypresses: boolean
  burnSubtitles: boolean
  subtitleStyle: SubtitleStyle
  masks: MaskRegion[]
  annotations: Annotation[]
  camera: CameraConfig
  background: BackgroundConfig
  beauty: BeautyConfig
  motionBlur: boolean
  zoomKeys: ZoomKeyframe[]
  editingMasks: boolean
  selectedMask: number | null
  editingAnnotations: boolean
  annotationDraftType: Annotation['type']
  selectedAnnotation: number | null
}

const RIPPLE_DUR = 0.55

function clickRgb(btn?: string): string {
  if (btn === 'right') return '#ff3b30'
  if (btn === 'double') return '#ffd60a'
  return '#00e5ff'
}

function beautyConfigEq(a: BeautyConfig, b: BeautyConfig): boolean {
  return a.enabled === b.enabled && a.target === b.target &&
    a.smooth === b.smooth && a.brighten === b.brighten && a.whitening === b.whitening
}

export default function Preview(props: Props): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const mainRef = useRef<HTMLVideoElement>(null)
  const main2Ref = useRef<HTMLVideoElement>(null)
  const camRef = useRef<HTMLVideoElement>(null)
  const musicRef = useRef<HTMLAudioElement>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const voiceGainRef = useRef<GainNode | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const meterBufRef = useRef<Float32Array<ArrayBuffer> | null>(null)
  const graphReadyRef = useRef(false)
  const incomingGainRef = useRef<GainNode | null>(null)
  const dissolveBufRef = useRef<HTMLCanvasElement | null>(null)
  const stateRef = useRef<DrawState>({
    currentTime: props.currentTime,
    mouse: props.mouse,
    keys: props.keys,
    subtitles: props.subtitles,
    removedIds: new Set(props.removedIds),
    autoZoom: props.autoZoom,
    cursorEffects: props.cursorEffects,
    customCursor: props.customCursor,
    cursorSpotlight: props.cursorSpotlight,
    cursorTrail: props.cursorTrail,
    showKeypresses: props.showKeypresses,
    burnSubtitles: props.burnSubtitles,
    masks: props.masks,
    annotations: props.annotations,
    camera: props.camera,
    background: props.background,
    beauty: props.beauty,
    subtitleStyle: props.subtitleStyle,
    motionBlur: props.motionBlur,
    zoomKeys: props.zoomKeyframes && props.zoomKeyframes.length
      ? props.zoomKeyframes
      : buildZoomKeyframes(props.mouse, Math.max(props.currentTime, 1)),
    editingMasks: props.editingMasks ?? false,
    selectedMask: props.selectedMask ?? null,
    editingAnnotations: props.editingAnnotations ?? false,
    annotationDraftType: props.annotationDraftType ?? 'box',
    selectedAnnotation: props.selectedAnnotation ?? null
  })
  // 手动 seek 后到 seek 完成前的抑制窗口：这段时间内忽略 timeupdate 回写，
  // 否则 seek 尚未生效时用旧时间回写 store，会把播放头冲回原位置。
  const seekSuppressRef = useRef(0)
  // 区分「跳转」与正常播放推进：只有跳转/暂停态才强制对齐摄像头，
  // 播放中只在漂移超过 1 秒时才纠正，避免每次 timeupdate 都 seek 导致闪帧。
  const lastPlayheadRef = useRef(props.currentTime)
  const propsRef = useRef(props)
  propsRef.current = props
  const syncMusicRef = useRef<() => void>(() => {})
  // Pin background music to the transitioned (post-cut, post-dissolve) playhead.
  // In the export the track loops from t=0 over transitionedDuration (ffmpeg
  // stream_loop + atrim=duration=editedDuration where editedDuration is already
  // the compressed length), so transitioned time T maps to T % trackDuration.
  // This is kept independent of the video seek below: a manual scrub must land
  // the music on the transitioned position instead of resetting to 0, and it
  // must not wait for the 200ms video-seek throttle. A small circular-distance
  // guard avoids fighting the element's own clock during smooth playback.
  syncMusicRef.current = (): void => {
    const a = musicRef.current
    if (!a) return
    const p = propsRef.current
    const md = a.duration
    const editedT = sourceToEditedTime(p.currentTime, p.clips)
    const transDur = clampTransitionDuration(p.clips, p.transitionDuration)
    const transT = baseToTransitioned(editedT, p.clips, transDur)
    // Metadata not loaded yet: the onLoadedMetadata handler re-runs this, so
    // the seek is not silently dropped and the track does not snap back to 0.
    if (!Number.isFinite(md) || md <= 0) return
    const target = transT % md
    let diff = a.currentTime - target
    // Fold into [-md/2, md/2] so a natural loop wrap is never treated as drift.
    diff = diff - md * Math.round(diff / md)
    if (Math.abs(diff) > 0.2) {
      try { a.currentTime = target } catch { /* element not seekable yet */ }
    }
  }
  const durRef = useRef(0)
  const maskDragRef = useRef<
    | { mode: 'create'; x0: number; y0: number }
    | { mode: 'move'; index: number; ox: number; oy: number }
    | { mode: 'resize'; index: number; hx: number; hy: number; orig: MaskRegion }
    | null
  >(null)
  const draftRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null)
  const annDragRef = useRef<
    | { mode: 'create'; x0: number; y0: number }
    | { mode: 'move'; index: number; ox: number; oy: number }
    | { mode: 'resize'; index: number; hx: number; hy: number; orig: Annotation }
    | null
  >(null)
  const annDraftRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null)
  const beautyBaseRef = useRef<HTMLCanvasElement | null>(null)
  const beautySmoothRef = useRef<HTMLCanvasElement | null>(null)
  // 主画面与摄像头必须使用独立的离屏 canvas：之前共用 beautyBaseRef，
  // 主画面的缓存帧会被摄像头美颜覆盖，回放时表现为画面/头像闪一下。
  const camBeautyBaseRef = useRef<HTMLCanvasElement | null>(null)
  const camBeautySmoothRef = useRef<HTMLCanvasElement | null>(null)
  const mbBufRef = useRef<HTMLCanvasElement[]>([])
  const mbIdxRef = useRef(0)
  const beautyCacheRef = useRef<{ time: number; cfg: BeautyConfig; canvas: HTMLCanvasElement | null } | null>(null)

  const frameRect = (): { vx: number; vy: number; vw: number; vh: number } => {
    const r = containerRef.current?.getBoundingClientRect()
    const cw = r?.width ?? 800
    const ch = r?.height ?? 450
    const videoAspect = props.width / props.height || 16 / 9
    const vw = Math.min(cw, ch * videoAspect)
    const vh = vw / videoAspect
    return { vx: (cw - vw) / 2, vy: (ch - vh) / 2, vw, vh }
  }

  const toNorm = (clientX: number, clientY: number): { x: number; y: number } => {
    const r = containerRef.current?.getBoundingClientRect()
    const f = frameRect()
    return {
      x: Math.max(0, Math.min(1, (clientX - (r?.left ?? 0) - f.vx) / f.vw)),
      y: Math.max(0, Math.min(1, (clientY - (r?.top ?? 0) - f.vy) / f.vh))
    }
  }

  const hitTest = (clientX: number, clientY: number): { index: number; handle: string } | null => {
    const p = propsRef.current
    const f = frameRect()
    const r = containerRef.current?.getBoundingClientRect()
    const left = r?.left ?? 0
    const top = r?.top ?? 0
    const handles: [number, number, string][] = [
      [0, 0, 'nw'], [0.5, 0, 'n'], [1, 0, 'ne'],
      [0, 0.5, 'w'], [1, 0.5, 'e'],
      [0, 1, 'sw'], [0.5, 1, 's'], [1, 1, 'se']
    ]
    for (let i = p.masks.length - 1; i >= 0; i--) {
      const m = p.masks[i]
      const mx = left + f.vx + m.x * f.vw
      const my = top + f.vy + m.y * f.vh
      const mw = m.w * f.vw
      const mh = m.h * f.vh
      for (const [hx, hy, name] of handles) {
        const px = mx + hx * mw
        const py = my + hy * mh
        if (Math.abs(clientX - px) < 9 && Math.abs(clientY - py) < 9) return { index: i, handle: name }
      }
      if (clientX >= mx && clientX <= mx + mw && clientY >= my && clientY <= my + mh) return { index: i, handle: 'move' }
    }
    return null
  }

  // Hit-test handles over the annotation bounding box (normalized video-content
  // space, identical to the mask hit-test above). Arrow/text annotations use
  // the same x/y/w/h box for selection even though their visible shape differs,
  // which keeps the editing interaction uniform across all three types.
  const hitTestAnnotation = (clientX: number, clientY: number): { index: number; handle: string } | null => {
    const p = propsRef.current
    const f = frameRect()
    const r = containerRef.current?.getBoundingClientRect()
    const left = r?.left ?? 0
    const top = r?.top ?? 0
    const handles: [number, number, string][] = [
      [0, 0, 'nw'], [0.5, 0, 'n'], [1, 0, 'ne'],
      [0, 0.5, 'w'], [1, 0.5, 'e'],
      [0, 1, 'sw'], [0.5, 1, 's'], [1, 1, 'se']
    ]
    for (let i = p.annotations.length - 1; i >= 0; i--) {
      const a = p.annotations[i]
      const mx = left + f.vx + a.x * f.vw
      const my = top + f.vy + a.y * f.vh
      const mw = a.w * f.vw
      const mh = a.h * f.vh
      for (const [hx, hy, name] of handles) {
        const px = mx + hx * mw
        const py = my + hy * mh
        if (Math.abs(clientX - px) < 9 && Math.abs(clientY - py) < 9) return { index: i, handle: name }
      }
      if (clientX >= mx && clientX <= mx + mw && clientY >= my && clientY <= my + mh) return { index: i, handle: 'move' }
    }
    return null
  }

  useEffect(() => {
    stateRef.current.currentTime = props.currentTime
  }, [props.currentTime])

  useEffect(() => {
    stateRef.current.mouse = props.mouse
    if (!props.zoomKeyframes || props.zoomKeyframes.length === 0) {
      const dur = Math.max(props.currentTime, props.mouse.length ? props.mouse[props.mouse.length - 1].t / 1000 : 1, 1)
      stateRef.current.zoomKeys = buildZoomKeyframes(props.mouse, dur)
    }
  }, [props.mouse])

  useEffect(() => {
    if (props.zoomKeyframes && props.zoomKeyframes.length > 0) {
      stateRef.current.zoomKeys = props.zoomKeyframes
    }
  }, [props.zoomKeyframes])

  useEffect(() => {
    stateRef.current.subtitles = props.subtitles
    stateRef.current.removedIds = new Set(props.removedIds)
    stateRef.current.autoZoom = props.autoZoom
    stateRef.current.cursorEffects = props.cursorEffects
    stateRef.current.customCursor = props.customCursor
    stateRef.current.cursorSpotlight = props.cursorSpotlight
    stateRef.current.cursorTrail = props.cursorTrail
    stateRef.current.showKeypresses = props.showKeypresses
    stateRef.current.keys = props.keys
    stateRef.current.burnSubtitles = props.burnSubtitles
    stateRef.current.masks = props.masks
    stateRef.current.annotations = props.annotations
    stateRef.current.camera = props.camera
    stateRef.current.background = props.background
    stateRef.current.beauty = props.beauty
    stateRef.current.subtitleStyle = props.subtitleStyle
    stateRef.current.motionBlur = props.motionBlur
    stateRef.current.editingMasks = props.editingMasks ?? false
    stateRef.current.selectedMask = props.selectedMask ?? null
    stateRef.current.editingAnnotations = props.editingAnnotations ?? false
    stateRef.current.annotationDraftType = props.annotationDraftType ?? 'box'
    stateRef.current.selectedAnnotation = props.selectedAnnotation ?? null
  })

  useEffect(() => {
    const v = mainRef.current
    if (!v) return
    // 只按时间差判断，不再用 200ms 节流——节流会吞掉用户的连续/快速点击 seek。
    if (Math.abs(v.currentTime - props.currentTime) > 0.08) {
      seekSuppressRef.current = Date.now() + 800
      try { v.currentTime = props.currentTime } catch { /* not seekable yet */ }
    }
  }, [props.currentTime])

  // 摄像头画中画必须与主播放头同步 seek：否则暂停/拖动进度条后，
  // 主视频跳到新位置但摄像头停在旧帧（或首帧），画中画就看不到当前画面。
  // camera-aligned.mp4 已在录制时与主屏时间轴对齐，直接用 currentTime。
  useEffect(() => {
    const c = camRef.current
    const jump = Math.abs(props.currentTime - lastPlayheadRef.current)
    lastPlayheadRef.current = props.currentTime
    if (!c || !props.cameraSrc) return
    const diff = Math.abs(c.currentTime - props.currentTime)
    if (jump > 0.5 || !props.playing) {
      if (diff > 0.1) {
        try { c.currentTime = props.currentTime } catch { /* not seekable yet */ }
      }
    } else if (diff > 1) {
      // 正常播放中只纠正明显漂移，避免反复 seek 造成画中画一闪一闪。
      try { c.currentTime = props.currentTime } catch { /* not seekable yet */ }
    }
  }, [props.currentTime, props.cameraSrc, props.playing])

  // Reposition background music whenever the playhead moves or the clip set
  // changes (which remaps source→edited coordinates). Intentionally separate
  // from the video seek above and unthrottled, so a manual scrub lands the
  // music on the edited position instead of resetting to the start.
  useEffect(() => {
    syncMusicRef.current()
  }, [props.currentTime, props.clips])

  // Lazily build a tiny Web Audio graph: the voice video feeds an AnalyserNode
  // (the ducking key) and still reaches the speakers. Built only once, on the
  // first play gesture (AudioContext requires a user gesture to start). The
  // music element itself is not routed; its element volume is driven each frame
  // from the metered voice level so ducking survives re-adding a music file.
  const ensureAudioGraph = (): void => {
    if (graphReadyRef.current) return
    const v = mainRef.current
    if (!v) return
    const AC: typeof AudioContext = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AC) return
    try {
      const ctx = audioCtxRef.current ?? new AC()
      audioCtxRef.current = ctx
      // A gain node carries the voice-volume setting + the fade envelope so the
      // preview stays WYSIWYG with the export's volume/afade filters. It sits
      // before the analyser so RMS metering reflects the (un-ducked) voice.
      const gain = ctx.createGain()
      gain.gain.value = propsRef.current.voiceVolume ?? 1
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      const voiceSrc = ctx.createMediaElementSource(v)
      voiceSrc.connect(gain)
      gain.connect(analyser)
      // Route the secondary decoder into the same analyser so a dissolve is a
      // true acrossfade: main's gain falls as this one rises, and their sum is
      // what the music sidechain meters — exactly the post-acrossfade mix the
      // export's ducking key sees (ffmpeg.ts). Silent (gain 0) outside dissolves.
      const incoming = ctx.createGain()
      incoming.gain.value = 0
      const v2 = main2Ref.current
      if (v2) {
        const incSrc = ctx.createMediaElementSource(v2)
        incSrc.connect(incoming)
        incoming.connect(analyser)
        v2.muted = false
        v2.volume = 1
      }
      incomingGainRef.current = incoming
      analyser.connect(ctx.destination)
      // The element's own volume still multiplies the signal fed into the graph,
      // so neutralise it here — the gain node above is the single voice control.
      v.volume = 1
      voiceGainRef.current = gain
      analyserRef.current = analyser
      meterBufRef.current = new Float32Array(analyser.fftSize)
      graphReadyRef.current = true
    } catch {
      // createMediaElementSource throws if the element was already routed (e.g.
      // HMR); treat that as ready and rely on the existing graph.
      graphReadyRef.current = true
    }
  }

  useEffect(() => {
    const a = musicRef.current
    if (!graphReadyRef.current && a) a.volume = props.musicVolume ?? 0.5
  }, [props.musicVolume])

  useEffect(() => {
    const v = mainRef.current
    const c = camRef.current
    const a = musicRef.current
    if (!v) return
    if (props.playing) {
      v.play().catch(() => {})
      c?.play().catch(() => {})
      a?.play().catch(() => {})
      ensureAudioGraph()
      audioCtxRef.current?.resume().catch(() => {})
    } else {
      v.pause()
      c?.pause()
      a?.pause()
    }
  }, [props.playing])

  // Playback rate mirrors the export's trailing setpts/atempo stretch: the main
  // video, camera PiP and music all advance at the same multiple, so the playhead
  // (and every overlay sampled from it) moves faster/slower together — exactly
  // the uniform time-axis stretch the export applies last.
  useEffect(() => {
    const rate = clampSpeed(props.speed)
    const v = mainRef.current
    const c = camRef.current
    const a = musicRef.current
    if (v) v.playbackRate = rate
    if (c) c.playbackRate = rate
    if (a) a.playbackRate = rate
  }, [props.speed])

  const renderBeautyFrame = (
    source: CanvasImageSource & { width: number; height: number },
    w: number,
    h: number,
    cfg: BeautyConfig,
    slot: 'main' | 'camera' = 'main'
  ): HTMLCanvasElement | null => {
    const baseRef = slot === 'camera' ? camBeautyBaseRef : beautyBaseRef
    const smoothRef = slot === 'camera' ? camBeautySmoothRef : beautySmoothRef
    const out = baseRef.current ?? document.createElement('canvas')
    baseRef.current = out
    const smoothed = smoothRef.current ?? document.createElement('canvas')
    smoothRef.current = smoothed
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
      // 磨皮滑块驱动模糊半径；美白/提亮由 blendBeautyPixels 的 eqAdjust 处理，
      // 这里不再叠加固定亮度/饱和度（会重复生效），与导出 hqdn3d+eq 对齐。
      sctx.filter = `blur(${((cfg.smooth / 100) * 3).toFixed(2)}px)`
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

  useEffect(() => {
    const canvas = canvasRef.current
    const container = containerRef.current
    if (!canvas || !container) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let raf = 0
    const dpr = Math.min(window.devicePixelRatio || 1, 2)

    const resize = (): void => {
      const r = container.getBoundingClientRect()
      canvas.width = Math.max(1, Math.round(r.width * dpr))
      canvas.height = Math.max(1, Math.round(r.height * dpr))
      canvas.style.width = `${r.width}px`
      canvas.style.height = `${r.height}px`
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(container)

    const draw = (): void => {
      raf = requestAnimationFrame(draw)
      const s = stateRef.current
      const main = mainRef.current
      const cam = camRef.current
      const p = propsRef.current

      // Resolve cross-dissolve state for this frame first: every downstream
      // envelope (fade, music duck) runs on the transitioned axis in the export,
      // so they must here too. The playhead runs on the raw source timeline; map
      // source → edited (base) → transitioned, then ask the shared pure module
      // whether we sit inside a dissolve window. That same module drives the
      // export's xfade/acrossfade, so the preview mix is frame-aligned with the
      // output. When transitionDuration is 0 every call is identity and
      // `dissolve` stays null — the existing hard-cut draw path is untouched.
      const editedT = sourceToEditedTime(s.currentTime, p.clips)
      const transDur = clampTransitionDuration(p.clips, p.transitionDuration)
      const transT = baseToTransitioned(editedT, p.clips, transDur)
      const dissolve = hitTransition(transT, p.clips, transDur)
      // Single crossfade envelope (shared with ffmpeg xfade/acrossfade): the
      // from-clip weight `out` and to-clip weight `inc` always sum to 1.
      const cfw = dissolve ? crossfadeWeights(dissolve.progress) : { out: 1, inc: 0 }
      const dissolveFade = cfw.out

      // Fade envelope on the transitioned (post-cut, post-dissolve) timeline,
      // matching the export where fade/afade run after xfade against
      // transitionedDuration (ffmpeg.ts). p.editedDuration is passed in as the
      // transitioned length so fadeOut's start lines up with the real tail.
      const fade = fadeFactor(transT, p.editedDuration, p.fadeIn ?? 0, p.fadeOut ?? 0)

      // Music volume = user level × live sidechain ducking × global fade. The
      // export runs afade on the final mix (music + voice together), so the
      // fade must scale music here too, not just the voice gain node.
      const a = musicRef.current
      if (a) {
        let target = p.musicVolume ?? 0.5
        if (graphReadyRef.current) {
          const analyser = analyserRef.current
          const buf = meterBufRef.current
          if (p.musicDucking && analyser && buf) {
            analyser.getFloatTimeDomainData(buf)
            let sum = 0
            for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
            const rms = Math.sqrt(sum / buf.length)
            target = computeDuckGain(rms, target, DUCK_FLOOR, DUCK_THRESHOLD)
          }
        }
        a.volume = target * fade
      }

      // Voice volume + fade envelope drives the gain node when the Web Audio
      // graph is up, otherwise the element's master volume. During a dissolve
      // the outgoing clip's audio fades out while the incoming fades in — a
      // true acrossfade (export: acrossfade c1=tri:c2=tri), not a duck to
      // silence. Both gains sum into the analyser, so music ducking keys off
      // the crossfaded voice exactly as the export's sidechain.
      const voiceGainVal = (p.voiceVolume ?? 1) * fade * dissolveFade
      const incomingGainVal = dissolve ? (p.voiceVolume ?? 1) * fade * cfw.inc : 0
      if (graphReadyRef.current) {
        if (voiceGainRef.current) voiceGainRef.current.gain.value = voiceGainVal
        if (incomingGainRef.current) incomingGainRef.current.gain.value = incomingGainVal
      } else if (main) {
        main.volume = voiceGainVal
      }
      // The secondary decoder is seek-pinned to the incoming head a few lines
      // below; let it actually play during a dissolve so its audio reaches
      // incomingGain, then pause it again outside the window so it never
      // bleeds through. Its playback rate tracks the timeline, so the seek
      // guard keeps it sample-aligned with the export's acrossfade.
      const m2 = main2Ref.current
      if (m2) {
        if (dissolve && p.playing && m2.paused) m2.play().catch(() => {})
        else if ((!dissolve || !p.playing) && !m2.paused) m2.pause()
      }

      // Keep the raw source video out of removed spans every frame. The native
      // timeupdate event only fires ~4x/sec, so without this guard removed
      // footage flashes on screen for up to ~250ms during playback. When the
      // playhead lands inside a cut we seek the raw video to the next kept frame
      // and skip drawing this tick so a removed frame is never composited.
      if (main && p.clips.length > 0 && !keepClipAtSource(main.currentTime, p.clips)) {
        const nxt = nextKeepStartAfter(main.currentTime, p.clips)
        if (nxt != null) {
          try { main.currentTime = nxt } catch {}
        } else {
          const lastEnd = clipSourceEnd(p.clips[p.clips.length - 1])
          try { main.pause(); main.currentTime = lastEnd } catch {}
        }
        return
      }

      // During a dissolve the head `D` seconds of every incoming clip (except
      // the first) are overlapped with the outgoing tail, so the raw source
      // video must never play them standalone — otherwise the preview would be
      // (n-1)*D longer than the export and the playhead would desync. Jump main
      // past each consumed head onto the transitioned-axis continuation, exactly
      // as the export's xfade collapses that region onto the seam.
      if (main && transDur > 0 && p.clips.length > 1) {
        const keep = keepClipAtSource(main.currentTime, p.clips)
        if (keep) {
          const idx = p.clips.indexOf(keep)
          if (idx > 0) {
            const headEnd = keep.sourceStart + transDur
            if (main.currentTime < headEnd - 1e-3) {
              try { main.currentTime = headEnd } catch {}
            }
          }
        }
      }

      // Keep the seek-only secondary decoder pinned to the incoming-clip head
      // frame for the current dissolve. It is never played; its currentTime is
      // rewritten every frame to toBaseT so the blended frame matches the
      // export's xfade sample exactly.
      const main2 = main2Ref.current
      if (main2 && dissolve) {
        const toClip = p.clips[dissolve.toIndex]
        if (toClip) {
          const srcT = toClip.sourceStart + (dissolve.toBaseT - toClip.start)
          if (Math.abs(main2.currentTime - srcT) > 0.03) {
            try { main2.currentTime = srcT } catch {}
          }
        }
      }

      const cw = canvas.width / dpr
      const ch = canvas.height / dpr
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, cw, ch)

      const videoAspect = props.width / props.height || 16 / 9
      const bgActive = s.background.enabled && s.background.aspect !== 'original'

      const vw = Math.min(cw, ch * videoAspect)
      const vh = vw / videoAspect
      const vx = (cw - vw) / 2
      const vy = (ch - vh) / 2

      const t = s.currentTime
      const zoom = s.autoZoom && s.mouse.length > 0 ? sampleZoomAt(s.zoomKeys, t) : { zoom: 1, cx: 0.5, cy: 0.5 }

      // background
      if (bgActive) {
        if (s.background.blurFill && main && main.readyState >= 2) {
          const bw = Math.max(cw, ch * videoAspect)
          const bh = bw / videoAspect
          ctx.save()
          ctx.filter = 'blur(22px)'
          ctx.drawImage(main, (cw - bw) / 2, (ch - bh) / 2, bw, bh)
          ctx.restore()
          ctx.fillStyle = 'rgba(0,0,0,0.25)'
          ctx.fillRect(0, 0, cw, ch)
        } else {
          const g = ctx.createLinearGradient(0, 0, 0, ch)
          g.addColorStop(0, s.background.color1)
          g.addColorStop(1, s.background.color2)
          ctx.fillStyle = g
          ctx.fillRect(0, 0, cw, ch)
        }
      } else {
        ctx.fillStyle = '#000'
        ctx.fillRect(0, 0, cw, ch)
      }

      // video layer with zoom
      if (main && main.readyState >= 2) {
        let frameImg: CanvasImageSource = main
        if (s.beauty.enabled && s.beauty.target === 'all') {
          // Throttle per-pixel beauty: reuse the cached result while the playhead
          // hasn't moved enough and the config is unchanged, otherwise the
          // getImageData + two full passes drop preview FPS every frame.
          const cache = beautyCacheRef.current
          const fresh = cache && beautyConfigEq(cache.cfg, s.beauty) && Math.abs(t - cache.time) < 0.05 && cache.canvas
          if (fresh) {
            frameImg = cache.canvas!
          } else {
            const cap = 540
            const iw = main.videoWidth || 1
            const ih = main.videoHeight || 1
            const d = Math.min(1, cap / Math.max(iw, ih))
            const bc = renderBeautyFrame(main, Math.max(1, Math.round(iw * d)), Math.max(1, Math.round(ih * d)), s.beauty)
            if (bc) frameImg = bc
            beautyCacheRef.current = { time: t, cfg: { ...s.beauty }, canvas: bc }
          }
        }
        if (s.motionBlur) {
          // 3-frame temporal blend mirroring the export's tmix=frames=3. Each
          // ring slot stores the post-zoom frame; drawing oldest→newest with
          // increasing alpha keeps the newest frame dominant.
          const bufs = mbBufRef.current
          if (bufs.length !== 3) {
            bufs.length = 0
            for (let i = 0; i < 3; i++) bufs.push(document.createElement('canvas'))
          }
          const bw = Math.max(1, Math.round(vw))
          const bh = Math.max(1, Math.round(vh))
          const cur = bufs[mbIdxRef.current]
          if (cur.width !== bw) cur.width = bw
          if (cur.height !== bh) cur.height = bh
          const cctx = cur.getContext('2d')
          if (cctx) {
            cctx.clearRect(0, 0, bw, bh)
            cctx.save()
            cctx.translate(zoom.cx * bw, zoom.cy * bh)
            cctx.scale(zoom.zoom, zoom.zoom)
            cctx.drawImage(frameImg, -zoom.cx * bw, -zoom.cy * bh, bw, bh)
            cctx.restore()
          }
          mbIdxRef.current = (mbIdxRef.current + 1) % 3
          const weights = MOTION_BLUR_WEIGHTS
          for (let i = 0; i < weights.length; i++) {
            const idx = (mbIdxRef.current + i) % 3
            ctx.globalAlpha = weights[i] * dissolveFade
            ctx.drawImage(bufs[idx], vx, vy, vw, vh)
          }
          ctx.globalAlpha = 1
        } else if (dissolve && main2 && main2.readyState >= 2) {
          // True linear crossfade A*(1-p) + B*p, matching the export's
          // xfade=transition=fade. Drawing both frames straight onto the stage
          // compounds the alphas and leaks the background — the outgoing frame
          // would drop faster than linear and mid-dissolve would dip dark.
          // Blend into a transparent buffer with additive compositing instead,
          // then blit the fully-opaque result once. main2 is seek-pinned to the
          // incoming head (above), so the sample stays export-aligned while
          // scrubbing too.
          const db = dissolveBufRef.current ?? (dissolveBufRef.current = document.createElement('canvas'))
          const bw = Math.max(1, Math.round(vw))
          const bh = Math.max(1, Math.round(vh))
          if (db.width !== bw) db.width = bw
          if (db.height !== bh) db.height = bh
          const dctx = db.getContext('2d')
          if (dctx) {
            dctx.globalCompositeOperation = 'source-over'
            dctx.clearRect(0, 0, bw, bh)
            dctx.save()
            dctx.globalAlpha = dissolveFade
            dctx.translate(zoom.cx * bw, zoom.cy * bh)
            dctx.scale(zoom.zoom, zoom.zoom)
            dctx.drawImage(frameImg, -zoom.cx * bw, -zoom.cy * bh, bw, bh)
            dctx.restore()
            dctx.globalCompositeOperation = 'lighter'
            dctx.save()
            dctx.globalAlpha = cfw.inc
            dctx.translate(zoom.cx * bw, zoom.cy * bh)
            dctx.scale(zoom.zoom, zoom.zoom)
            dctx.drawImage(main2, -zoom.cx * bw, -zoom.cy * bh, bw, bh)
            dctx.restore()
            dctx.globalCompositeOperation = 'source-over'
            dctx.globalAlpha = 1
            ctx.drawImage(db, vx, vy, vw, vh)
          }
        } else {
          ctx.save()
          ctx.globalAlpha = dissolveFade
          ctx.translate(vx + zoom.cx * vw, vy + zoom.cy * vh)
          ctx.scale(zoom.zoom, zoom.zoom)
          ctx.drawImage(frameImg, -zoom.cx * vw, -zoom.cy * vh, vw, vh)
          ctx.restore()
          ctx.globalAlpha = 1
        }
      }

      // Motion-blur dissolves keep the legacy overlay: the mb buffers hold the
      // outgoing frames and main2 is laid on top at alpha = progress. (The
      // non-mb path above blends into a buffer for an exact linear xfade.)
      if (s.motionBlur && main2 && main2.readyState >= 2 && dissolve) {
        ctx.save()
        ctx.globalAlpha = cfw.inc
        ctx.translate(vx + zoom.cx * vw, vy + zoom.cy * vh)
        ctx.scale(zoom.zoom, zoom.zoom)
        ctx.drawImage(main2, -zoom.cx * vw, -zoom.cy * vh, vw, vh)
        ctx.restore()
        ctx.globalAlpha = 1
      }

      // masks (in WxH output-frame space -> letterbox rect)
      for (const m of s.masks) {
        if (t < m.start || t > m.end) continue
        const mx = vx + m.x * vw
        const my = vy + m.y * vh
        const mw = m.w * vw
        const mh = m.h * vh
        if (m.type === 'black') {
          ctx.fillStyle = '#000'
          ctx.fillRect(mx, my, mw, mh)
        } else if (m.type === 'blur' && main && main.readyState >= 2) {
          ctx.save()
          ctx.beginPath()
          ctx.rect(mx, my, mw, mh)
          ctx.clip()
          ctx.filter = 'blur(10px)'
          ctx.translate(vx + zoom.cx * vw, vy + zoom.cy * vh)
          ctx.scale(zoom.zoom, zoom.zoom)
          ctx.drawImage(main, -zoom.cx * vw, -zoom.cy * vh, vw, vh)
          ctx.restore()
        } else if (m.type === 'pixelate' && main && main.readyState >= 2) {
          ctx.save()
          ctx.beginPath()
          ctx.rect(mx, my, mw, mh)
          ctx.clip()
          const step = Math.max(4, mw / 32)
          ctx.translate(vx + zoom.cx * vw, vy + zoom.cy * vh)
          ctx.scale(zoom.zoom, zoom.zoom)
          ctx.imageSmoothingEnabled = false
          for (let px = -zoom.cx * vw; px < (-zoom.cx + 1) * vw; px += step) {
            for (let py = -zoom.cy * vh; py < (-zoom.cy + 1) * vh; py += step) {
              ctx.drawImage(main, px, py, step, step)
            }
          }
          ctx.imageSmoothingEnabled = true
          ctx.restore()
        }
      }

      // On-screen annotations (highlight box / arrow / text callout). Drawn in
      // the same vx/vy/vw/vh video-content rect and the same layer order as the
      // export's ASS pass (after masks, before the cursor), so the marks land
      // on identical pixels. Geometry (arrow polygon, pixel rect, line-width
      // scale) comes from the shared annotations module → WYSIWYG with export.
      const annScale = annotationScale(vh)
      for (const a of s.annotations) {
        if (!annotationActiveAt(a, t)) continue
        const r = annotationPixelRect(a, vw, vh)
        const px = vx + r.x
        const py = vy + r.y
        if (a.type === 'box') {
          const lw = Math.max(0, a.lineWidth * annScale)
          ctx.save()
          ctx.strokeStyle = a.color
          ctx.fillStyle = a.color
          ctx.lineWidth = lw
          if (a.filled) {
            ctx.fillRect(px, py, r.w, r.h)
          } else {
            ctx.strokeRect(px, py, r.w, r.h)
          }
          ctx.restore()
        } else if (a.type === 'arrow') {
          const tail = { x: vx + a.x * vw, y: vy + a.y * vh }
          const head = { x: vx + (a.x + a.w) * vw, y: vy + (a.y + a.h) * vh }
          const thick = Math.max(1, a.lineWidth * annScale)
          const poly = arrowPolygon(tail, head, thick)
          ctx.save()
          ctx.fillStyle = a.color
          ctx.beginPath()
          poly.forEach((p, i) => { i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y) })
          ctx.closePath()
          ctx.fill()
          ctx.restore()
        } else {
          const fs = Math.max(4, (a.fontSize ?? 28) * annScale)
          ctx.save()
          ctx.fillStyle = a.color
          ctx.font = `${fs}px Arial, "Microsoft YaHei", sans-serif`
          ctx.textBaseline = 'top'
          ctx.fillText(a.text ?? '', px, py)
          ctx.restore()
        }
      }

      // cursor effects: only the click ripple. The recorded footage already
      // contains the OS cursor via desktopCapturer, so drawing a second dot
      // here would double it (and the export doesn't draw it either).
      if (s.cursorEffects && s.mouse.length > 0) {
        for (const c of s.mouse) {
          if (!c.click) continue
          const ct = c.t / 1000
          if (t < ct || t > ct + RIPPLE_DUR) continue
          const p = (t - ct) / RIPPLE_DUR
          const cxp = vx + c.x * vw
          const cyp = vy + c.y * vh
          const baseR = 0.028 * Math.min(vw, vh)
          const r = baseR * (1 + 1.8 * p)
          ctx.beginPath()
          ctx.arc(cxp, cyp, r, 0, Math.PI * 2)
          ctx.lineWidth = Math.max(2, 0.006 * vh)
          ctx.strokeStyle = clickRgb(c.click)
          ctx.globalAlpha = 1 - p
          ctx.stroke()
          ctx.globalAlpha = 1
        }
      }

      // cursor motion trail: a comet of fading circles (tail→head) behind the
      // smoothed cursor. Samples come from the same cursorTrailAt pure function
      // the export ASS writes, sized by min(vw,vh), so the trail matches the
      // rendered output frame-for-frame. Returns null for a still cursor.
      if (s.cursorTrail && s.mouse.length > 0) {
        const trail = cursorTrailAt(s.mouse, t)
        if (trail) {
          const minV = Math.min(vw, vh)
          for (const tp of trail) {
            const r = tp.r * minV
            if (r <= 0 || tp.alpha <= 0) continue
            ctx.beginPath()
            ctx.arc(vx + tp.x * vw, vy + tp.y * vh, r, 0, Math.PI * 2)
            ctx.fillStyle = 'white'
            ctx.globalAlpha = tp.alpha
            ctx.fill()
          }
          ctx.globalAlpha = 1
        }
      }

      // cursor spotlight: a soft breathing glow that follows the smoothed
      // cursor. Rings come from the same spotlightRings pure function the export
      // ASS uses, sized by the same min(vw,vh) the custom cursor uses, so the
      // glow matches the rendered output.
      if (s.cursorSpotlight && s.mouse.length > 0) {
        const sp = spotlightAt(s.mouse, t)
        if (sp) {
          const cxp = vx + sp.x * vw
          const cyp = vy + sp.y * vh
          const minV = Math.min(vw, vh)
          for (const ring of sp.rings) {
            const r = ring.r * minV
            if (r <= 0 || ring.alpha <= 0) continue
            ctx.beginPath()
            ctx.arc(cxp, cyp, r, 0, Math.PI * 2)
            ctx.fillStyle = 'white'
            ctx.globalAlpha = ring.alpha
            ctx.fill()
          }
          ctx.globalAlpha = 1
        }
      }

      // custom cursor: drawn with the same sampleCursorAt the export ASS uses
      // (ring + white dot), so the preview matches the export pixel-for-pixel.
      if (s.customCursor && s.mouse.length > 0) {
        const cur = sampleCursorAt(s.mouse, t, 0.06, 2)
        if (cur) {
          const cxp = vx + cur.x * vw
          const cyp = vy + cur.y * vh
          const minV = Math.min(vw, vh)
          const ringR = 0.012 * minV
          const dotR = 0.004 * minV
          ctx.beginPath()
          ctx.arc(cxp, cyp, ringR, 0, Math.PI * 2)
          ctx.lineWidth = Math.max(2, 0.0018 * minV)
          ctx.strokeStyle = 'rgba(255,255,255,0.56)'
          ctx.stroke()
          ctx.beginPath()
          ctx.arc(cxp, cyp, dotR, 0, Math.PI * 2)
          ctx.fillStyle = '#ffffff'
          ctx.fill()
        }
      }

      // camera pip
      if (s.camera.enabled && cam && cam.readyState >= 2) {
        const pip = s.camera.size * ch
        const margin = (s.camera.margin / 1080) * ch
        let px = margin
        let py = margin
        if (s.camera.position === 'tr' || s.camera.position === 'br') px = cw - pip - margin
        if (s.camera.position === 'bl' || s.camera.position === 'br') py = ch - pip - margin
        ctx.save()
        ctx.beginPath()
        if (s.camera.shape === 'circle') {
          ctx.arc(px + pip / 2, py + pip / 2, pip / 2, 0, Math.PI * 2)
        } else if (s.camera.shape === 'round') {
          const r = Math.min(28, pip * 0.18)
          const rr = (x: number, y: number, w: number, h: number, rad: number): void => {
            ctx.moveTo(x + rad, y)
            ctx.arcTo(x + w, y, x + w, y + h, rad)
            ctx.arcTo(x + w, y + h, x, y + h, rad)
            ctx.arcTo(x, y + h, x, y, rad)
            ctx.arcTo(x, y, x + w, y, rad)
          }
          rr(px, py, pip, pip, r)
        } else {
          ctx.rect(px, py, pip, pip)
        }
        ctx.closePath()
        ctx.clip()
        const cAspect = cam.videoWidth / cam.videoHeight || 16 / 9
        const cw2 = Math.max(pip, pip * cAspect)
        const ch2 = cw2 / cAspect
        let camImg: CanvasImageSource = cam
        if (s.beauty.enabled) {
          const bc = renderBeautyFrame(cam, Math.round(cw2), Math.round(ch2), s.beauty, 'camera')
          if (bc) camImg = bc
        }
        ctx.drawImage(camImg, px + (pip - cw2) / 2, py + (pip - ch2) / 2, cw2, ch2)
        ctx.restore()
      }

      // subtitles
      if (s.burnSubtitles) {
        const seg = s.subtitles.find((sg) => t >= sg.start && t <= sg.end)
        if (seg) {
          const text = visibleSubtitleText(seg, s.removedIds)
          if (text) {
            const ss = s.subtitleStyle
            const fontSize = Math.max(14, (ss.fontSize / 1080) * ch)
            ctx.font = `${ss.bold ? 700 : 400} ${fontSize}px "${ss.fontFamily}", "PingFang SC", "Microsoft YaHei", sans-serif`
            ctx.textAlign = 'center'
            ctx.textBaseline = 'bottom'
            const marginV = (ss.marginV / 1080) * ch
            const maxW = cw * 0.9
            const words = text.split(/(\s+)/)
            const lines: string[] = []
            let cur = ''
            for (const w of words) {
              const test = cur + w
              if (ctx.measureText(test).width > maxW && cur) {
                lines.push(cur)
                cur = w.trim() ? w : ''
              } else {
                cur = test
              }
            }
            if (cur) lines.push(cur)
            const lh = fontSize * 1.3
            const totalH = lines.length * lh
            const baseY =
              ss.position === 'top'
                ? marginV + totalH
                : ss.position === 'center'
                  ? (ch + totalH) / 2
                  : ch - marginV
            ctx.lineWidth = Math.max(1, (ss.outlineWidth / 1080) * ch)
            ctx.strokeStyle = ss.outlineColor
            ctx.fillStyle = ss.color
            lines.forEach((ln, i) => {
              const y = baseY - (lines.length - 1 - i) * lh
              if (y < totalH) return
              ctx.strokeText(ln, cw / 2, y)
              ctx.fillText(ln, cw / 2, y)
            })
          }
        }
      }

      // keypresses (mirrors the burned-in ASS: bottom-center, 1.5s window,
      // fast repeats collapse to the latest key, shared window logic with export)
      if (s.showKeypresses && s.keys.length > 0) {
        const win = visibleKeyWindow(keyDisplayWindows(s.keys), t)
        if (win) {
          const dur = win.end - win.start
          const p = (t - win.start) / dur
          let alpha = 1
          if (p < 0.08) alpha = p / 0.08
          else if (p > 0.75) alpha = Math.max(0, (1 - p) / 0.25)
          const fontSize = Math.max(16, (28 / 1080) * ch)
          ctx.font = `700 ${fontSize}px "Arial", "PingFang SC", "Microsoft YaHei", sans-serif`
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          const padX = fontSize * 0.9
          const padY = fontSize * 0.5
          const textW = ctx.measureText(win.label).width
          const boxW = textW + padX * 2
          const boxH = fontSize + padY * 2
          const bx = cw / 2 - boxW / 2
          const by = ch * 0.84 - boxH / 2
          ctx.globalAlpha = alpha
          ctx.fillStyle = 'rgba(28,28,30,0.72)'
          const radius = Math.min(boxH / 2, 10)
          ctx.beginPath()
          ctx.moveTo(bx + radius, by)
          ctx.lineTo(bx + boxW - radius, by)
          ctx.quadraticCurveTo(bx + boxW, by, bx + boxW, by + radius)
          ctx.lineTo(bx + boxW, by + boxH - radius)
          ctx.quadraticCurveTo(bx + boxW, by + boxH, bx + boxW - radius, by + boxH)
          ctx.lineTo(bx + radius, by + boxH)
          ctx.quadraticCurveTo(bx, by + boxH, bx, by + boxH - radius)
          ctx.lineTo(bx, by + radius)
          ctx.quadraticCurveTo(bx, by, bx + radius, by)
          ctx.closePath()
          ctx.fill()
          ctx.fillStyle = '#ffffff'
          ctx.fillText(win.label, cw / 2, ch * 0.84)
          ctx.globalAlpha = 1
        }
      }

      // mask editing overlay (selection + handles + draft)
      if (s.editingMasks) {
        const drawBox = (mx: number, my: number, mw: number, mh: number, active: boolean): void => {
          ctx.save()
          ctx.strokeStyle = active ? '#5b8cff' : 'rgba(255,255,255,0.5)'
          ctx.lineWidth = active ? 2 : 1
          ctx.setLineDash(active ? [] : [4, 4])
          ctx.strokeRect(mx, my, mw, mh)
          ctx.setLineDash([])
          if (active) {
            const hs = 8
            const pts: [number, number][] = [
              [mx, my], [mx + mw / 2, my], [mx + mw, my],
              [mx, my + mh / 2], [mx + mw, my + mh / 2],
              [mx, my + mh], [mx + mw / 2, my + mh], [mx + mw, my + mh]
            ]
            ctx.fillStyle = '#fff'
            ctx.strokeStyle = '#5b8cff'
            ctx.lineWidth = 1.5
            for (const [px, py] of pts) {
              ctx.fillRect(px - hs / 2, py - hs / 2, hs, hs)
              ctx.strokeRect(px - hs / 2, py - hs / 2, hs, hs)
            }
          }
          ctx.restore()
        }
        s.masks.forEach((m, i) => {
          const active = s.selectedMask === i
          const mx = vx + m.x * vw
          const my = vy + m.y * vh
          drawBox(mx, my, m.w * vw, m.h * vh, active)
        })
        const d = draftRef.current
        if (d) {
          drawBox(vx + d.x * vw, vy + d.y * vh, d.w * vw, d.h * vh, true)
        }
      }

      // annotation editing overlay (selection box + handles + draft shape).
      // Mirrors the mask overlay: every annotation type shares the x/y/w/h
      // bounding box for selection and resizing, so the handles are uniform.
      if (s.editingAnnotations) {
        const drawSelBox = (bx: number, by: number, bw: number, bh: number, active: boolean): void => {
          ctx.save()
          ctx.strokeStyle = active ? '#5b8cff' : 'rgba(255,255,255,0.5)'
          ctx.lineWidth = active ? 2 : 1
          ctx.setLineDash(active ? [] : [4, 4])
          ctx.strokeRect(bx, by, bw, bh)
          ctx.setLineDash([])
          if (active) {
            const hs = 8
            const pts: [number, number][] = [
              [bx, by], [bx + bw / 2, by], [bx + bw, by],
              [bx, by + bh / 2], [bx + bw, by + bh / 2],
              [bx, by + bh], [bx + bw / 2, by + bh], [bx + bw, by + bh]
            ]
            ctx.fillStyle = '#fff'
            ctx.strokeStyle = '#5b8cff'
            ctx.lineWidth = 1.5
            for (const [hpx, hpy] of pts) {
              ctx.fillRect(hpx - hs / 2, hpy - hs / 2, hs, hs)
              ctx.strokeRect(hpx - hs / 2, hpy - hs / 2, hs, hs)
            }
          }
          ctx.restore()
        }
        s.annotations.forEach((a, i) => {
          const active = s.selectedAnnotation === i
          const bx = vx + a.x * vw
          const by = vy + a.y * vh
          drawSelBox(bx, by, a.w * vw, a.h * vh, active)
        })
        const ad = annDraftRef.current
        if (ad) {
          const bx = vx + ad.x * vw
          const by = vy + ad.y * vh
          const bw = ad.w * vw
          const bh = ad.h * vh
          if (s.annotationDraftType === 'arrow' && bw > 1 && bh > 1) {
            const thick = Math.max(2, 6 * annScale)
            const poly = arrowPolygon({ x: bx, y: by }, { x: bx + bw, y: by + bh }, thick)
            ctx.save()
            ctx.fillStyle = 'rgba(255,255,255,0.5)'
            ctx.beginPath()
            poly.forEach((p, i) => { i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y) })
            ctx.closePath()
            ctx.fill()
            ctx.restore()
          } else if (s.annotationDraftType === 'text') {
            ctx.save()
            ctx.fillStyle = 'rgba(255,255,255,0.6)'
            ctx.font = `${Math.max(10, 28 * annScale)}px Arial`
            ctx.textBaseline = 'top'
            ctx.fillText('T', bx, by)
            ctx.restore()
          }
          drawSelBox(bx, by, bw, bh, true)
        }
      }

      // Whole-frame fade to black, mirroring the export's `fade` video filter.
      // Drawn last so it covers video, PiP, cursor, subtitles and keypresses.
      if (fade < 1) {
        ctx.save()
        ctx.fillStyle = '#000'
        ctx.globalAlpha = 1 - fade
        ctx.fillRect(0, 0, cw, ch)
        ctx.restore()
      }
    }

    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [props.width, props.height])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const onDown = (e: MouseEvent): void => {
      const p = propsRef.current
      if (!p.editingMasks) return
      const hit = hitTest(e.clientX, e.clientY)
      if (hit) {
        p.onSelectMask?.(hit.index)
        if (hit.handle === 'move') {
          const n = toNorm(e.clientX, e.clientY)
          const m = p.masks[hit.index]
          maskDragRef.current = { mode: 'move', index: hit.index, ox: n.x - m.x, oy: n.y - m.y }
          p.onMaskBegin?.()
        } else {
          maskDragRef.current = { mode: 'resize', index: hit.index, hx: 0, hy: 0, orig: { ...p.masks[hit.index] } }
          const h = hit.handle
          const d = maskDragRef.current
          if (h.includes('w')) d.hx = -1
          else if (h.includes('e')) d.hx = 1
          if (h.includes('n')) d.hy = -1
          else if (h.includes('s')) d.hy = 1
          p.onMaskBegin?.()
        }
      } else {
        const n = toNorm(e.clientX, e.clientY)
        p.onSelectMask?.(null)
        maskDragRef.current = { mode: 'create', x0: n.x, y0: n.y }
        draftRef.current = { x: n.x, y: n.y, w: 0, h: 0 }
      }
      e.preventDefault()
      e.stopPropagation()
    }

    const onMove = (e: MouseEvent): void => {
      const p = propsRef.current
      const d = maskDragRef.current
      if (!d) {
        if (p.editingMasks && container.style.cursor !== 'crosshair') container.style.cursor = 'crosshair'
        return
      }
      const n = toNorm(e.clientX, e.clientY)
      if (d.mode === 'create') {
        const x = Math.min(d.x0, n.x)
        const y = Math.min(d.y0, n.y)
        draftRef.current = { x, y, w: Math.abs(n.x - d.x0), h: Math.abs(n.y - d.y0) }
      } else if (d.mode === 'move') {
        p.onMaskUpdate?.(d.index, { x: Math.max(0, n.x - d.ox), y: Math.max(0, n.y - d.oy) })
      } else if (d.mode === 'resize') {
        const o = d.orig
        let x = o.x
        let y = o.y
        let w = o.w
        let h = o.h
        if (d.hx === -1) { x = Math.min(n.x, o.x + o.w); w = o.x + o.w - x }
        else if (d.hx === 1) { w = Math.max(0.01, n.x - o.x) }
        if (d.hy === -1) { y = Math.min(n.y, o.y + o.h); h = o.y + o.h - y }
        else if (d.hy === 1) { h = Math.max(0.01, n.y - o.y) }
        p.onMaskUpdate?.(d.index, { x, y, w, h })
      }
    }

    const onUp = (): void => {
      const p = propsRef.current
      const d = maskDragRef.current
      if (d?.mode === 'create') {
        const dr = draftRef.current
        if (dr && dr.w > 0.01 && dr.h > 0.01) {
          p.onMaskCreate?.({ x: dr.x, y: dr.y, w: dr.w, h: dr.h, type: 'blur', start: 0, end: durRef.current || 9999 })
        }
        draftRef.current = null
      }
      if (d) p.onMaskCommit?.()
      maskDragRef.current = null
    }

    container.addEventListener('mousedown', onDown)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      container.removeEventListener('mousedown', onDown)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])

  // Annotation drag/edit interactions — parallel to the mask handlers above but
  // gated on editingAnnotations, so the two editing modes never fight over the
  // same pointer. The editor supplies type/color/lineWidth defaults on create.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const onDown = (e: MouseEvent): void => {
      const p = propsRef.current
      if (!p.editingAnnotations) return
      const hit = hitTestAnnotation(e.clientX, e.clientY)
      if (hit) {
        p.onSelectAnnotation?.(hit.index)
        if (hit.handle === 'move') {
          const n = toNorm(e.clientX, e.clientY)
          const a = p.annotations[hit.index]
          annDragRef.current = { mode: 'move', index: hit.index, ox: n.x - a.x, oy: n.y - a.y }
          p.onAnnotationBegin?.()
        } else {
          annDragRef.current = { mode: 'resize', index: hit.index, hx: 0, hy: 0, orig: { ...p.annotations[hit.index] } }
          const d = annDragRef.current
          const h = hit.handle
          if (h.includes('w')) d.hx = -1
          else if (h.includes('e')) d.hx = 1
          if (h.includes('n')) d.hy = -1
          else if (h.includes('s')) d.hy = 1
          p.onAnnotationBegin?.()
        }
      } else {
        const n = toNorm(e.clientX, e.clientY)
        p.onSelectAnnotation?.(null)
        annDragRef.current = { mode: 'create', x0: n.x, y0: n.y }
        annDraftRef.current = { x: n.x, y: n.y, w: 0, h: 0 }
      }
      e.preventDefault()
      e.stopPropagation()
    }

    const onMove = (e: MouseEvent): void => {
      const p = propsRef.current
      const d = annDragRef.current
      if (!d) {
        if (p.editingAnnotations && container.style.cursor !== 'crosshair') container.style.cursor = 'crosshair'
        return
      }
      const n = toNorm(e.clientX, e.clientY)
      if (d.mode === 'create') {
        const x = Math.min(d.x0, n.x)
        const y = Math.min(d.y0, n.y)
        annDraftRef.current = { x, y, w: Math.abs(n.x - d.x0), h: Math.abs(n.y - d.y0) }
      } else if (d.mode === 'move') {
        p.onAnnotationUpdate?.(d.index, { x: Math.max(0, n.x - d.ox), y: Math.max(0, n.y - d.oy) })
      } else if (d.mode === 'resize') {
        const o = d.orig
        let x = o.x
        let y = o.y
        let w = o.w
        let h = o.h
        if (d.hx === -1) { x = Math.min(n.x, o.x + o.w); w = o.x + o.w - x }
        else if (d.hx === 1) { w = Math.max(0.01, n.x - o.x) }
        if (d.hy === -1) { y = Math.min(n.y, o.y + o.h); h = o.y + o.h - y }
        else if (d.hy === 1) { h = Math.max(0.01, n.y - o.y) }
        p.onAnnotationUpdate?.(d.index, { x, y, w, h })
      }
    }

    const onUp = (): void => {
      const p = propsRef.current
      const d = annDragRef.current
      if (d?.mode === 'create') {
        const dr = annDraftRef.current
        if (dr && dr.w > 0.01 && dr.h > 0.01) {
          p.onAnnotationCreate?.({
            type: propsRef.current.annotationDraftType ?? 'box',
            x: dr.x, y: dr.y, w: dr.w, h: dr.h,
            start: 0, end: durRef.current || 9999,
            color: '#ff3b30', lineWidth: 6
          })
        }
        annDraftRef.current = null
      }
      if (d) p.onAnnotationCommit?.()
      annDragRef.current = null
    }

    container.addEventListener('mousedown', onDown)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      container.removeEventListener('mousedown', onDown)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])

  // 预览舞台铺满可用容器：canvas 绘制循环内部已按 videoAspect 做 letterbox 居中，
  // 不再用 aspectRatio 撑高（否则高比例视频会溢出被时间轴遮挡/裁切）。
  return (
    <div
      ref={containerRef}
      className="preview-stage"
      style={{
        width: '100%',
        height: '100%',
        background: '#000',
        position: 'relative',
        overflow: 'hidden',
        borderRadius: 8
      }}
    >
      <canvas
        ref={canvasRef}
        onClick={() => {
          if (props.editingMasks || props.editingAnnotations) return
          // 播放状态以 Editor 的 props.playing 为唯一来源：之前这里直接调
          // video.play()/pause()，画面会动但工具栏按钮仍显示旧状态。
          const p = propsRef.current
          p.onPlayingChange?.(!p.playing)
        }}
        style={{ display: 'block', width: '100%', height: '100%', cursor: props.editingMasks ? 'crosshair' : 'pointer' }}
      />
      <video
        ref={mainRef}
        src={toMediaUrl(props.src)}
        playsInline
        onLoadedMetadata={(e) => {
          durRef.current = e.currentTarget.duration
          props.onDuration(e.currentTarget.duration)
        }}
        onSeeked={() => { seekSuppressRef.current = 0 }}
        onEnded={() => { propsRef.current.onPlayingChange?.(false) }}
        onTimeUpdate={(e) => {
          // seek 抑制窗口内不回写，避免旧帧时间把刚设置的播放头冲回去。
          if (Date.now() < seekSuppressRef.current) return
          props.onTimeUpdate(e.currentTarget.currentTime)
        }}
        onError={() => props.onVideoError?.()}
        style={{ display: 'none' }}
      />
      <video
        ref={main2Ref}
        src={toMediaUrl(props.src)}
        muted
        playsInline
        preload="auto"
        style={{ display: 'none' }}
      />
      {props.cameraSrc && (
        <video
          ref={camRef}
          src={toMediaUrl(props.cameraSrc)}
          muted
          playsInline
          preload="auto"
          onLoadedData={(e) => {
            // 首帧解码后对齐播放头，让暂停状态下画中画也能显示当前画面。
            // 播放中不再重复 seek：跳转后的多次 loadeddata 会把摄像头反复拉回，
            // 表现为头像一跳一跳。播放中的对齐交给上面的漂移纠正逻辑。
            const c = e.currentTarget
            const p = propsRef.current
            if (!p.playing && Math.abs(c.currentTime - p.currentTime) > 0.1) {
              try { c.currentTime = p.currentTime } catch { /* not seekable yet */ }
            }
          }}
          style={{ display: 'none' }}
        />
      )}
      {props.musicSrc && (
        <audio ref={musicRef} src={toMediaUrl(props.musicSrc)} loop onLoadedMetadata={() => syncMusicRef.current()} style={{ display: 'none' }} />
      )}
    </div>
  )
}