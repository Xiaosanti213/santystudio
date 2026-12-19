import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store/useStore'
import { useHistory } from '../store/history'
import { toast } from '../store/toast'
import Preview from '../components/Preview'
import Timeline from '../components/Timeline'
import { computeKeepClips, fmtTime, findSilentGaps, keepClipAtSource, nextKeepStartAfter, clipSourceEnd, relativeSeekSourceTime } from '../lib/clips'
import {
  defaultBackground,
  defaultBeauty,
  defaultCamera,
  defaultSubtitleStyle,
  normalizeProject
} from '../../../shared/defaults'
import { buildZoomKeyframes, sampleZoomAt } from '../../../shared/zoom'
import { transitionedDuration } from '../../../shared/transitions'
import { EDIT_SKILLS } from '../../../shared/edit-skills'
import { allDraftIds, draftStats, draftToPatch } from '../../../shared/draft'
import type {
  Annotation,
  AnnotationType,
  AspectRatio,
  AutoEditStage,
  BeautyConfig,
  BackgroundConfig,
  CameraConfig,
  EditDraft,
  EditSkill,
  ExportOptions,
  MaskRegion,
  MaskType,
  ManualCut,
  PipPosition,
  PipShape,
  SubtitleStyle,
  ZoomKeyframe
} from '../../../shared/types'

const AUTO_EDIT_STAGE_LABEL: Record<AutoEditStage, string> = {
  transcribe: '① 语音转写中…',
  draft: '② 生成剪辑方案中…',
  apply: '③ 应用剪辑中…',
  export: '④ 导出成片中…',
  verify: '⑤ 校验成片中…',
  done: '✓ 完成'
}

export default function Editor(): JSX.Element {
  const project = useStore((s) => s.project)
  const setView = useStore((s) => s.setView)
  const setProject = useStore((s) => s.setProject)
  const flushSave = useStore((s) => s.flushSave)

  const [currentTime, setCurrentTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [duration, setDuration] = useState(project?.duration ?? 0)
  const [transcribing, setTranscribing] = useState(false)
  const [generatingChapters, setGeneratingChapters] = useState(false)
  const [chapterHint, setChapterHint] = useState('')
  const [exporting, setExporting] = useState(false)
  const [progress, setProgress] = useState(0)
  const [whisper, setWhisper] = useState<{ bin: boolean; model: boolean; ready: boolean } | null>(null)
  const [llmCfg, setLlmCfg] = useState<{ configured: boolean; model: string } | null>(null)
  const [editSkill, setEditSkill] = useState<EditSkill>('tutorial')
  const [editHint, setEditHint] = useState('')
  const [drafting, setDrafting] = useState(false)
  const [draft, setDraft] = useState<EditDraft | null>(null)
  const [draftEnabled, setDraftEnabled] = useState<Set<string>>(new Set())
  const [detectingFiller, setDetectingFiller] = useState(false)
  const [autoEditBusy, setAutoEditBusy] = useState(false)
  const [autoEditStage, setAutoEditStage] = useState<AutoEditStage | null>(null)

  const [autoZoom, setAutoZoom] = useState(project?.autoZoom ?? true)
  const [cursorEffects, setCursorEffects] = useState(project?.cursorEffects ?? true)
  const [customCursor, setCustomCursor] = useState(project?.customCursor ?? false)
  const [cursorSpotlight, setCursorSpotlight] = useState(project?.cursorSpotlight ?? true)
  const [cursorTrail, setCursorTrail] = useState(project?.cursorTrail ?? true)
  const [showKeypresses, setShowKeypresses] = useState(project?.showKeypresses ?? true)
  const [burnSubs, setBurnSubs] = useState(true)
  const [silenceMinGap, setSilenceMinGap] = useState(1.0)
  const [silencePadding, setSilencePadding] = useState(0.2)
  const [outWidth, setOutWidth] = useState(project?.width ?? 1920)
  const [outFps, setOutFps] = useState(project?.fps ?? 30)
  const [gifWidth, setGifWidth] = useState(720)
  const [motionBlur, setMotionBlur] = useState(project?.motionBlur ?? false)
  const [audioNormalize, setAudioNormalize] = useState(project?.audioNormalize ?? false)
  const [audioDenoise, setAudioDenoise] = useState(project?.audioDenoise ?? false)
  const [musicPath, setMusicPath] = useState(project?.musicPath)
  const [musicVolume, setMusicVolume] = useState(project?.musicVolume ?? 0.5)
  const [musicDucking, setMusicDucking] = useState(project?.musicDucking ?? false)
  const [voiceVolume, setVoiceVolume] = useState(project?.voiceVolume ?? 1)
  const [fadeIn, setFadeIn] = useState(project?.fadeIn ?? 0)
  const [fadeOut, setFadeOut] = useState(project?.fadeOut ?? 0)
  const [transitionDuration, setTransitionDuration] = useState(project?.transitionDuration ?? 0)
  const [speed, setSpeed] = useState(project?.speed ?? 1)
  const [hardwareEncode, setHardwareEncode] = useState(project?.hardwareEncode ?? true)
  const [videoError, setVideoError] = useState(false)

  const [beauty, setBeauty] = useState<BeautyConfig>(project?.beauty ?? defaultBeauty())
  const [camera, setCamera] = useState<CameraConfig>(project?.camera ?? defaultCamera())
  const [background, setBackground] = useState<BackgroundConfig>(
    project?.background ?? defaultBackground()
  )
  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyle>(
    project?.subtitleStyle ?? defaultSubtitleStyle()
  )

  const [editingMasks, setEditingMasks] = useState(false)
  const [selectedMask, setSelectedMask] = useState<number | null>(null)

  const [editingAnnotations, setEditingAnnotations] = useState(false)
  const [selectedAnnotation, setSelectedAnnotation] = useState<number | null>(null)
  const [annotationDraftType, setAnnotationDraftType] = useState<AnnotationType>('box')

  const canUndo = useHistory((s) => s.canUndo())
  const canRedo = useHistory((s) => s.canRedo())

  const skippingRef = useRef(false)
  const seekByRef = useRef<(delta: number) => void>(() => {})

  useEffect(() => {
    window.api.whisperStatus().then(setWhisper).catch(() => {})
    window.api.llmStatus().then(setLlmCfg).catch(() => {})
    const off = window.api.onExportProgress((p) => setProgress(p))
    const offStage = window.api.onAutoEditStage((s) => setAutoEditStage(s))
    return () => { off(); offStage() }
  }, [])

  useEffect(() => {
    setVideoError(false)
  }, [project?.videoPath])

  const onRelocateVideo = async (): Promise<void> => {
    if (!project) return
    const path = await window.api.openVideoDialog()
    if (!path) return
    try {
      const updated = await window.api.relocateMedia(project.id, 'videoPath', path, true)
      if (updated) {
        setProject(updated)
        toast.success('已重新定位视频并复制到项目内，项目现在可独立使用')
      }
    } catch (err) {
      toast.error(String(err))
    }
  }

  useEffect(() => {
    if (project) {
      const n = normalizeProject(project)
      setBeauty(n.beauty)
      setCamera(n.camera)
      setBackground(n.background)
      setSubtitleStyle(n.subtitleStyle)
      setAutoZoom(n.autoZoom)
      setCursorEffects(n.cursorEffects)
      setCustomCursor(n.customCursor ?? false)
      setCursorSpotlight(n.cursorSpotlight ?? true)
      setCursorTrail(n.cursorTrail ?? true)
      setShowKeypresses(n.showKeypresses)
      setMotionBlur(n.motionBlur)
      setAudioNormalize(n.audioNormalize ?? false)
      setAudioDenoise(n.audioDenoise ?? false)
      setMusicPath(n.musicPath)
      setMusicVolume(n.musicVolume ?? 0.5)
      setMusicDucking(n.musicDucking ?? false)
      setVoiceVolume(n.voiceVolume ?? 1)
      setFadeIn(n.fadeIn ?? 0)
      setFadeOut(n.fadeOut ?? 0)
      setTransitionDuration(n.transitionDuration ?? 0)
      setSpeed(n.speed ?? 1)
      setHardwareEncode(n.hardwareEncode)
      setOutFps(n.fps ?? 30)
      useHistory.getState().reset()
    }
  }, [project?.id])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) useHistory.getState().redo()
        else useHistory.getState().undo()
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        useHistory.getState().redo()
      } else if (e.code === 'Space' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // 空格键播放/暂停，Stop 时按播放头位置继续。
        e.preventDefault()
        setPlaying((p) => !p)
      } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // 方向键 ±5 秒，保持当前播放/暂停状态。
        e.preventDefault()
        seekByRef.current(e.key === 'ArrowLeft' ? -5 : 5)
      } else if (e.key === 'Home') {
        e.preventDefault()
        setPlaying(false)
        setCurrentTime(0)
      } else if (e.key === 'End') {
        e.preventDefault()
        setPlaying(false)
        setCurrentTime(duration)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [duration])

  if (!project) {
    return (
      <div className="empty" style={{ padding: 60 }}>
        未选择项目 <button className="btn" onClick={() => setView('home')}>返回</button>
      </div>
    )
  }

  const removedSubs = project.removedSubs
  const masks = project.masks
  const annotations = project.annotations ?? []
  const manualCuts = project.manualCuts ?? []
  const zoomKeys = project.zoomKeyframes ?? []
  const hasManualKeys = zoomKeys.length > 0

  const removedSet = useMemo(() => new Set(removedSubs), [removedSubs])
  const keepClips = useMemo(
    () => computeKeepClips(duration, project.subtitles, removedSubs, manualCuts),
    [duration, project.subtitles, removedSubs, manualCuts]
  )
  const keepClipsRef = useRef(keepClips)
  keepClipsRef.current = keepClips

  // Real output length on the transitioned axis: each dissolve overlaps
  // `transitionDuration` seconds, shrinking the total by (n-1)*D. This is what
  // the export uses for fades, music trim and the final duration (ffmpeg.ts),
  // so the preview fade envelope and the displayed output time must share it —
  // otherwise fadeOut drifts and the shown length is longer than the file.
  const editedDuration = useMemo(() => {
    if (keepClips.length === 0) return duration
    return transitionedDuration(keepClips, transitionDuration)
  }, [keepClips, transitionDuration, duration])

  const displayZoomKeys: ZoomKeyframe[] = useMemo(() => {
    if (hasManualKeys) return [...zoomKeys].sort((a, b) => a.t - b.t)
    return buildZoomKeyframes(project.mouse, Math.max(duration, 1))
  }, [hasManualKeys, zoomKeys, project.mouse, duration])

  // ---- history-backed stable mutation callbacks ----
  const beginDrag = useCallback((): void => {
    useHistory.getState().begin()
  }, [])
  const endDrag = useCallback((): void => {
    flushSave()
  }, [flushSave])

  const toggleSub = useCallback((id: string): void => {
    const p = useStore.getState().project
    if (!p) return
    const next = p.removedSubs.includes(id) ? p.removedSubs.filter((x) => x !== id) : [...p.removedSubs, id]
    useHistory.getState().commit({ removedSubs: next })
  }, [])

  const onTimeUpdate = useCallback((t: number): void => {
    if (skippingRef.current) return
    const clips = keepClipsRef.current
    if (clips.length > 0 && !keepClipAtSource(t, clips)) {
      skippingRef.current = true
      const nxt = nextKeepStartAfter(t, clips)
      setCurrentTime(nxt != null ? nxt : clipSourceEnd(clips[clips.length - 1]))
      setTimeout(() => (skippingRef.current = false), 80)
      return
    }
    setCurrentTime(t)
  }, [])

  // 相对跳转：不改变播放状态（剪辑软件里按方向键时应当继续播放）。
  // 落进被剪掉的区间时，向后跳到上一个保留段末尾，向前跳到下一个保留段开头。
  const seekBy = useCallback((delta: number): void => {
    setCurrentTime((t) => relativeSeekSourceTime(t, delta, duration, keepClipsRef.current))
  }, [duration])
  seekByRef.current = seekBy

  const genSubs = async (lang: string): Promise<void> => {
    setTranscribing(true)
    try {
      const subs = await window.api.transcribe(project.id, lang)
      useStore.getState().updateProject({ subtitles: subs, removedSubs: [] })
      useHistory.getState().reset()
      toast.success('字幕生成完成')
    } catch (e) {
      const msg = String(e)
      if (msg.includes('Whisper') || msg.includes('whisper') || msg.includes('not ready') || msg.includes('未就绪')) {
        toast.error('本地 Whisper 未就绪，点上方「去设置一键准备」下载模型并安装引擎')
      } else {
        toast.error('字幕生成失败：' + msg)
      }
    } finally {
      setTranscribing(false)
    }
  }

  const genChapters = async (): Promise<void> => {
    setGeneratingChapters(true)
    try {
      const chapters = await window.api.generateChapters(project.id, chapterHint || undefined)
      useStore.getState().updateProject({ chapters })
      toast.success('章节生成完成')
    } catch (e) {
      toast.error('章节生成失败：' + String(e))
    } finally {
      setGeneratingChapters(false)
    }
  }

  const runDraft = async (): Promise<void> => {
    if (!project) return
    setDrafting(true)
    try {
      const d = await window.api.generateEditDraft(project.id, editSkill, editHint || undefined)
      setDraft(d)
      const enabled = new Set(allDraftIds(d))
      setDraftEnabled(enabled)
      const st = draftStats(d, enabled)
      if (st.deletionCount === 0 && st.chapterCount === 0 && st.highlightCount === 0 && st.zoomCount === 0) {
        toast.info('暂未生成可应用的剪辑建议')
      } else {
        toast.info(
          `${d.source === 'llm' ? '模型' : '规则兜底'}方案就绪：剪掉 ${st.deletionCount} 段 · ${st.chapterCount} 章节 · ${st.highlightCount} 高光 · ${st.zoomCount} 缩放`
        )
      }
    } catch (e) {
      toast.error('生成剪辑方案失败：' + String(e))
    } finally {
      setDrafting(false)
    }
  }

  const toggleDraftId = (id: string): void => {
    setDraftEnabled((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const applyDraft = (): void => {
    const p = useStore.getState().project
    if (!draft || !p) return
    const patch = draftToPatch(draft, draftEnabled, p, p.mouse)
    useHistory.getState().commit(patch)
    const st = draftStats(draft, draftEnabled)
    toast.success(`已应用剪辑方案（剪掉 ${st.deletionCount} 段约 ${st.removedSeconds.toFixed(1)} 秒），可撤销`)
    setDraft(null)
    setDraftEnabled(new Set())
  }

  const runFiller = async (): Promise<void> => {
    if (!project) return
    setDetectingFiller(true)
    try {
      const res = await window.api.detectFillerWords(project.id)
      if (res.wordIds.length === 0) {
        toast.info('未检测到可删除的语气词')
        return
      }
      const p = useStore.getState().project
      if (!p) return
      const before = p.removedSubs.length
      const merged = Array.from(new Set([...p.removedSubs, ...res.wordIds]))
      const added = merged.length - before
      if (added <= 0) {
        toast.info('检测到的语气词都已标记删除')
        return
      }
      useHistory.getState().commit({ removedSubs: merged })
      const src = res.source === 'llm' ? `AI 语义识别（${llmCfg?.model ?? 'LLM'}）` : '内置词库规则匹配'
      toast.success(`已标记删除 ${added} 个语气词（${src}），可撤销`)
    } catch (e) {
      toast.error('检测语气词失败：' + String(e))
    } finally {
      setDetectingFiller(false)
    }
  }

  const pickMusic = async (): Promise<void> => {
    const path = await window.api.openAudioDialog()
    if (!path) return
    try {
      const updated = await window.api.importMusic(project.id, path)
      useStore.getState().updateProject({ musicPath: updated.musicPath })
      setMusicPath(updated.musicPath)
      setMusicVolume(updated.musicVolume ?? 0.5)
      toast.success('背景音乐已添加')
    } catch (e) {
      toast.error('添加音乐失败：' + String(e))
    }
  }

  const removeMusic = async (): Promise<void> => {
    try {
      await window.api.removeMusic(project.id)
      useStore.getState().updateProject({ musicPath: undefined })
      setMusicPath(undefined)
      toast.success('已移除背景音乐')
    } catch (e) {
      toast.error('移除音乐失败：' + String(e))
    }
  }

  const onMusicVolume = (v: number): void => {
    setMusicVolume(v)
    useStore.getState().updateProject({ musicVolume: v })
    flushSave()
  }

  const toggleMusicDucking = (v: boolean): void => {
    setMusicDucking(v)
    useStore.getState().updateProject({ musicDucking: v })
    flushSave()
  }

  const onVoiceVolume = (v: number): void => {
    const clamped = Math.max(0, Math.min(2, v))
    setVoiceVolume(clamped)
    useStore.getState().updateProject({ voiceVolume: clamped })
    flushSave()
  }

  const onFade = (which: 'fadeIn' | 'fadeOut', v: number): void => {
    const clamped = Math.max(0, Math.min(30, v))
    if (which === 'fadeIn') setFadeIn(clamped)
    else setFadeOut(clamped)
    useStore.getState().updateProject({ [which]: clamped })
    flushSave()
  }

  const addMask = useCallback((): void => {
    const p = useStore.getState().project
    if (!p) return
    const dur = duration || p.duration
    const m: MaskRegion = {
      id: crypto.randomUUID(),
      x: 0.41, y: 0.1, w: 0.18, h: 0.08,
      start: Math.max(0, currentTime),
      end: Math.min(dur, currentTime + 5),
      type: 'blur'
    }
    useHistory.getState().commit({ masks: [...p.masks, m] })
  }, [duration, currentTime])

  const updateMask = useCallback((id: string, patch: Partial<MaskRegion>): void => {
    const p = useStore.getState().project
    if (!p) return
    useHistory.getState().commit({ masks: p.masks.map((m) => (m.id === id ? { ...m, ...patch } : m)) })
  }, [])

  const removeMask = useCallback((id: string): void => {
    const p = useStore.getState().project
    if (!p) return
    useHistory.getState().commit({ masks: p.masks.filter((m) => m.id !== id) })
    setSelectedMask(null)
  }, [])

  // preview mask editing (live)
  const onSelectMask = useCallback((i: number | null): void => {
    setSelectedMask(i)
  }, [])
  const onMaskBegin = useCallback((): void => {
    useHistory.getState().begin()
  }, [])
  const onMaskUpdate = useCallback((i: number, patch: Partial<MaskRegion>): void => {
    const p = useStore.getState().project
    if (!p) return
    useHistory.getState().live({ masks: p.masks.map((m, idx) => (idx === i ? { ...m, ...patch } : m)) })
  }, [])
  const onMaskCreate = useCallback((region: Omit<MaskRegion, 'id'>): void => {
    const p = useStore.getState().project
    if (!p) return
    const dur = duration || p.duration
    const r: MaskRegion = {
      ...region,
      id: crypto.randomUUID(),
      end: Math.min(dur, region.end)
    }
    useHistory.getState().commit({ masks: [...p.masks, r] })
    setSelectedMask(p.masks.length)
    toast.info('蒙版已创建，可在右侧调整时间与类型')
  }, [duration])
  const onMaskCommit = useCallback((): void => {
    flushSave()
  }, [flushSave])

  const addAnnotation = useCallback((type: AnnotationType): void => {
    const p = useStore.getState().project
    if (!p) return
    const dur = duration || p.duration
    const list = p.annotations || []
    const a: Annotation = {
      id: crypto.randomUUID(),
      type,
      x: 0.3, y: 0.35,
      w: type === 'text' ? 0.4 : 0.25,
      h: type === 'text' ? 0.12 : 0.2,
      start: Math.max(0, currentTime),
      end: Math.min(dur, currentTime + 5),
      color: type === 'text' ? '#ffffff' : '#ff3b30',
      lineWidth: 6,
      filled: false,
      text: type === 'text' ? '说明文字' : '',
      fontSize: 48
    }
    useHistory.getState().commit({ annotations: [...list, a] })
    setSelectedAnnotation(list.length)
    setEditingAnnotations(true)
  }, [duration, currentTime])

  const updateAnnotation = useCallback((id: string, patch: Partial<Annotation>): void => {
    const p = useStore.getState().project
    if (!p) return
    const list = p.annotations || []
    useHistory.getState().commit({ annotations: list.map((a) => (a.id === id ? { ...a, ...patch } : a)) })
  }, [])

  const removeAnnotation = useCallback((id: string): void => {
    const p = useStore.getState().project
    if (!p) return
    useHistory.getState().commit({ annotations: (p.annotations || []).filter((a) => a.id !== id) })
    setSelectedAnnotation(null)
  }, [])

  // preview annotation editing (live), mirroring the mask handlers
  const onSelectAnnotation = useCallback((i: number | null): void => {
    setSelectedAnnotation(i)
  }, [])
  const onAnnotationBegin = useCallback((): void => {
    useHistory.getState().begin()
  }, [])
  const onAnnotationUpdate = useCallback((i: number, patch: Partial<Annotation>): void => {
    const p = useStore.getState().project
    if (!p) return
    const list = p.annotations || []
    useHistory.getState().live({ annotations: list.map((a, idx) => (idx === i ? { ...a, ...patch } : a)) })
  }, [])
  const onAnnotationCreate = useCallback((region: Omit<Annotation, 'id'>): void => {
    const p = useStore.getState().project
    if (!p) return
    const dur = duration || p.duration
    const list = p.annotations || []
    const a: Annotation = {
      ...region,
      id: crypto.randomUUID(),
      end: Math.min(dur, region.end),
      text: region.type === 'text' ? (region.text || '说明文字') : (region.text || '')
    }
    useHistory.getState().commit({ annotations: [...list, a] })
    setSelectedAnnotation(list.length)
  }, [duration])
  const onAnnotationCommit = useCallback((): void => {
    flushSave()
  }, [flushSave])

  // manual cuts
  const onAddCut = useCallback((start: number, end: number): void => {
    const p = useStore.getState().project
    if (!p) return
    const cut: ManualCut = { id: crypto.randomUUID(), start, end }
    useHistory.getState().commit({ manualCuts: [...(p.manualCuts ?? []), cut] })
  }, [])
  const onRemoveCut = useCallback((id: string): void => {
    const p = useStore.getState().project
    if (!p) return
    useHistory.getState().commit({ manualCuts: (p.manualCuts ?? []).filter((c) => c.id !== id) })
  }, [])

  const removeSilence = useCallback((): void => {
    const p = useStore.getState().project
    if (!p) return
    if (p.subtitles.length === 0) {
      toast.warn('请先生成字幕，才能基于语音检测静音片段')
      return
    }
    const gaps = findSilentGaps(Math.max(p.duration, 0), p.subtitles, {
      minGapSeconds: silenceMinGap,
      padding: silencePadding
    })
    if (gaps.length === 0) {
      toast.info('未检测到超过阈值的静音片段')
      return
    }
    const existing = p.manualCuts ?? []
    const overlaps = (g: { start: number; end: number }): boolean =>
      existing.some((c) => g.start < c.end && c.start < g.end)
    const fresh = gaps.filter((g) => !overlaps(g)).map((g) => ({ ...g, id: crypto.randomUUID() }))
    if (fresh.length === 0) {
      toast.info('检测到的静音片段都已在手动剪辑中')
      return
    }
    useHistory.getState().commit({ manualCuts: [...existing, ...fresh].sort((a, b) => a.start - b.start) })
    const cut = fresh.reduce((s, g) => s + (g.end - g.start), 0)
    toast.success(`已标记 ${fresh.length} 段静音，共剪掉约 ${cut.toFixed(1)} 秒`)
  }, [silenceMinGap, silencePadding])

  // zoom keyframes
  const bakeKeyframes = useCallback((): void => {
    const p = useStore.getState().project
    if (!p) return
    useHistory.getState().commit({ zoomKeyframes: buildZoomKeyframes(p.mouse, Math.max(duration, 1)) })
    toast.success('已生成可编辑缩放关键帧')
  }, [duration])
  const clearKeyframes = useCallback((): void => {
    useHistory.getState().commit({ zoomKeyframes: [] })
    toast.info('已恢复自动缩放')
  }, [])
  const onAddKeyframe = useCallback((t: number): void => {
    const p = useStore.getState().project
    if (!p) return
    let keys = p.zoomKeyframes
    if (!keys || keys.length === 0) {
      keys = buildZoomKeyframes(p.mouse, Math.max(duration, 1))
    }
    const cur = sampleZoomAt(keys, t)
    const next = [...keys, { t, zoom: cur.zoom, cx: cur.cx, cy: cur.cy }].sort((a, b) => a.t - b.t)
    useHistory.getState().commit({ zoomKeyframes: next })
  }, [duration])
  const onRemoveKeyframe = useCallback((index: number): void => {
    const p = useStore.getState().project
    if (!p || !p.zoomKeyframes) return
    const next = p.zoomKeyframes.filter((_, i) => i !== index)
    useHistory.getState().commit({ zoomKeyframes: next })
  }, [])
  const onMoveKeyframe = useCallback((index: number, patch: Partial<ZoomKeyframe>): void => {
    const p = useStore.getState().project
    if (!p || !p.zoomKeyframes) return
    const next = p.zoomKeyframes.map((k, i) => (i === index ? { ...k, ...patch } : k)).sort((a, b) => a.t - b.t)
    useHistory.getState().live({ zoomKeyframes: next })
  }, [])

  const computeOutputSize = (): { width: number; height: number } => {
    const canvasActive = background.enabled && background.aspect !== 'original'
    let finalWidth = outWidth
    let outHeight: number
    if (canvasActive) {
      const base = Math.max(outWidth, Math.round((outWidth * project.height) / project.width))
      const map: Record<string, [number, number]> = {
        '16:9': [16, 9],
        '9:16': [9, 16],
        '1:1': [1, 1],
        '4:3': [4, 3]
      }
      const [rw, rh] = map[background.aspect] || [16, 9]
      if (rw >= rh) {
        finalWidth = base
        outHeight = Math.round((base * rh) / rw)
      } else {
        finalWidth = Math.round((base * rw) / rh)
        outHeight = base
      }
    } else {
      outHeight = Math.round((outWidth * project.height) / project.width)
    }
    return { width: finalWidth, height: outHeight }
  }

  const persistForExport = (): void => {
    useStore.getState().updateProject({
      clips: keepClips,
      autoZoom,
      cursorEffects,
      customCursor,
      cursorSpotlight,
      cursorTrail,
      showKeypresses,
      motionBlur,
      audioNormalize,
      audioDenoise,
      musicPath,
      musicVolume,
      musicDucking,
      voiceVolume,
      fadeIn,
      fadeOut,
      transitionDuration,
      speed,
      hardwareEncode,
      masks,
      annotations,
      beauty,
      camera,
      background,
      subtitleStyle,
      removedSubs,
      zoomKeyframes: hasManualKeys ? zoomKeys : undefined,
      manualCuts
    })
    flushSave()
  }

  const buildExportOptions = (outPath: string): ExportOptions => {
    const { width, height } = computeOutputSize()
    return {
      projectId: project.id,
      outPath,
      width,
      height,
      fps: project.fps || 30,
      autoZoom,
      cursorEffects,
      customCursor,
      cursorSpotlight,
      cursorTrail,
      showKeypresses,
      burnSubtitles: burnSubs,
      motionBlur,
      audioNormalize,
      audioDenoise,
      musicPath,
      musicVolume,
      musicDucking,
      voiceVolume,
      fadeIn,
      fadeOut,
      transitionDuration,
      speed,
      hardwareEncode,
      masks,
      annotations,
      camera,
      background,
      beauty
    }
  }

  const runExport = async (task: () => Promise<boolean>, doneMsg: string): Promise<void> => {
    setExporting(true)
    setProgress(0)
    try {
      const ok = await task()
      if (ok) toast.success(doneMsg)
      else toast.info('导出已取消')
    } catch (e) {
      toast.error('导出失败：' + String(e))
    } finally {
      setExporting(false)
    }
  }

  const cancelExport = async (): Promise<void> => {
    await window.api.cancelExport()
  }

  const doExport = async (): Promise<void> => {
    const outPath = await window.api.saveVideoDialog()
    if (!outPath) return
    persistForExport()
    await runExport(async () => window.api.exportVideo(buildExportOptions(outPath)), '导出完成：' + outPath)
  }

  const doExportGif = async (): Promise<void> => {
    const outPath = await window.api.saveGifDialog()
    if (!outPath) return
    persistForExport()
    await runExport(
      async () => window.api.exportGif(buildExportOptions(outPath), { fps: 15, width: gifWidth }),
      'GIF 导出完成：' + outPath
    )
  }

  const runAutoEdit = async (): Promise<void> => {
    if (!project) return
    const outPath = await window.api.saveVideoDialog()
    if (!outPath) return
    persistForExport()
    setAutoEditBusy(true)
    setAutoEditStage('transcribe')
    setProgress(0)
    try {
      const r = await window.api.autoEdit({
        projectId: project.id,
        skill: editSkill,
        hint: editHint || undefined,
        options: buildExportOptions(outPath)
      })
      // The main process already persisted the draft. Keep the renderer's undo
      // history in sync, and reload the project when it added new subtitles.
      if (r.subtitlesAdded > 0) {
        const fresh = await window.api.getProject(project.id)
        if (fresh) setProject(fresh)
      } else if (Object.keys(r.patch).length > 0) {
        useHistory.getState().commit(r.patch)
      }
      toast.success(
        `一键出片完成：${r.outPath}（${fmtTime(r.duration)} · ${(r.bytes / 1048576).toFixed(1)} MB · 方案建议删减 ${r.deletions} 段 · ${r.source === 'llm' ? '模型方案' : '规则兜底'}），请检查成片`
      )
    } catch (e) {
      toast.error(String(e).replace(/^Error:\s*/, ''))
    } finally {
      setAutoEditBusy(false)
      setAutoEditStage(null)
    }
  }

  const num = (label: string, value: number, onChange: (v: number) => void, min = 0): JSX.Element => (
    <div className="toggle-row">
      <span>{label}</span>
      <input
        type="number"
        value={value}
        min={min}
        onChange={(e) => onChange(+e.target.value || 0)}
        style={{ width: 80, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 6, padding: '2px 6px' }}
      />
    </div>
  )

  const slider = (label: string, value: number, onChange: (v: number) => void): JSX.Element => (
    <div style={{ marginBottom: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--muted)' }}>
        <span>{label}</span><span>{value}</span>
      </div>
      <input type="range" min={0} max={100} value={value} onChange={(e) => onChange(+e.target.value)} style={{ width: '100%' }} />
    </div>
  )

  const selectStyle = {
    background: 'var(--bg-3)',
    color: 'var(--text)',
    border: '1px solid var(--border)',
    borderRadius: 6,
    padding: '4px 8px'
  } as const

  return (
    <div className="editor">
      <div className="editor-body">
        <div className="preview-area" style={{ position: 'relative' }}>
          {editingMasks && <div className="mask-hint">在画面上拖动创建，拖动手柄缩放，点击选中</div>}
          <Preview
            src={project.videoPath}
            cameraSrc={project.cameraPath}
            currentTime={currentTime}
            playing={playing}
            onTimeUpdate={onTimeUpdate}
            onPlayingChange={setPlaying}
            onDuration={(d) => setDuration(d || project.duration)}
            onVideoError={() => setVideoError(true)}
            width={project.width}
            height={project.height}
            mouse={project.mouse}
            keys={project.keys ?? []}
            subtitles={project.subtitles}
            removedIds={removedSubs}
            clips={keepClips}
            autoZoom={autoZoom}
            cursorEffects={cursorEffects}
            customCursor={customCursor}
            cursorSpotlight={cursorSpotlight}
            cursorTrail={cursorTrail}
            speed={speed}
            showKeypresses={showKeypresses}
            burnSubtitles={burnSubs}
            subtitleStyle={subtitleStyle}
            masks={masks}
            annotations={annotations}
            camera={camera}
            background={background}
            beauty={beauty}
            motionBlur={motionBlur}
            musicSrc={musicPath}
            musicVolume={musicVolume}
            musicDucking={musicDucking}
            editedDuration={editedDuration}
            voiceVolume={voiceVolume}
            fadeIn={fadeIn}
            fadeOut={fadeOut}
            transitionDuration={transitionDuration}
            zoomKeyframes={hasManualKeys ? displayZoomKeys : undefined}
            editingMasks={editingMasks}
            selectedMask={selectedMask}
            onSelectMask={onSelectMask}
            onMaskUpdate={onMaskUpdate}
            onMaskCreate={onMaskCreate}
            onMaskBegin={onMaskBegin}
            onMaskCommit={onMaskCommit}
            editingAnnotations={editingAnnotations}
            annotationDraftType={annotationDraftType}
            selectedAnnotation={selectedAnnotation}
            onSelectAnnotation={onSelectAnnotation}
            onAnnotationUpdate={onAnnotationUpdate}
            onAnnotationCreate={onAnnotationCreate}
            onAnnotationBegin={onAnnotationBegin}
            onAnnotationCommit={onAnnotationCommit}
          />
          {videoError && (
            <div
              style={{
                position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
                alignItems: 'center', justifyContent: 'center', gap: 12,
                background: 'rgba(0,0,0,0.78)', color: '#fff', zIndex: 5, textAlign: 'center', padding: 24
              }}
            >
              <div style={{ fontSize: 15, fontWeight: 600, color: '#ffb454' }}>⚠ 视频文件无法加载</div>
              <div style={{ fontSize: 12, color: 'var(--muted)', maxWidth: 360 }}>
                原视频可能已被移动或删除。重新定位后会将视频复制到项目内，项目即可独立使用。
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn primary" onClick={onRelocateVideo}>重新定位视频</button>
                <button className="btn" onClick={() => setView('home')}>返回首页</button>
              </div>
            </div>
          )}
        </div>
        <aside className="side-panel">
          <div className="panel-section">
            <h4>AI 字幕</h4>
            <div style={{ marginBottom: 10, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className={`badge ${whisper?.ready ? 'ok' : 'warn'}`}>
                {whisper?.ready ? '本地模型就绪' : 'Whisper 未就绪'}
              </span>
              {!whisper?.ready && (
                <button className="btn" style={{ padding: '2px 10px', fontSize: 11 }} onClick={() => setView('settings')}>
                  去设置一键准备
                </button>
              )}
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
            <h4>字幕样式</h4>
            <div style={{ display: 'grid', gap: 8, fontSize: 12 }}>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span>字号 {subtitleStyle.fontSize}</span>
                <input type="range" min={12} max={60} value={subtitleStyle.fontSize} onChange={(e) => setSubtitleStyle({ ...subtitleStyle, fontSize: +e.target.value })} style={{ flex: 1 }} />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span>描边 {subtitleStyle.outlineWidth}</span>
                <input type="range" min={0} max={6} step={0.5} value={subtitleStyle.outlineWidth} onChange={(e) => setSubtitleStyle({ ...subtitleStyle, outlineWidth: +e.target.value })} style={{ flex: 1 }} />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span>边距 {subtitleStyle.marginV}</span>
                <input type="range" min={0} max={160} value={subtitleStyle.marginV} onChange={(e) => setSubtitleStyle({ ...subtitleStyle, marginV: +e.target.value })} style={{ flex: 1 }} />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span>位置</span>
                <select value={subtitleStyle.position} onChange={(e) => setSubtitleStyle({ ...subtitleStyle, position: e.target.value as SubtitleStyle['position'] })} style={{ background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 6, padding: '3px 6px' }}>
                  <option value="top">顶部</option>
                  <option value="center">居中</option>
                  <option value="bottom">底部</option>
                </select>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span>字体</span>
                <select value={subtitleStyle.fontFamily} onChange={(e) => setSubtitleStyle({ ...subtitleStyle, fontFamily: e.target.value })} style={{ background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 6, padding: '3px 6px' }}>
                  <option value="PingFang SC">苹方</option>
                  <option value="Microsoft YaHei">微软雅黑</option>
                  <option value="SimHei">黑体</option>
                  <option value="Arial">Arial</option>
                  <option value="Helvetica">Helvetica</option>
                </select>
              </label>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>文字色 <input type="color" value={subtitleStyle.color} onChange={(e) => setSubtitleStyle({ ...subtitleStyle, color: e.target.value })} /></span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>描边色 <input type="color" value={subtitleStyle.outlineColor} onChange={(e) => setSubtitleStyle({ ...subtitleStyle, outlineColor: e.target.value })} /></span>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span>加粗</span>
                <input type="checkbox" checked={subtitleStyle.bold} onChange={(e) => setSubtitleStyle({ ...subtitleStyle, bold: e.target.checked })} />
              </label>
            </div>
          </div>

          <div className="panel-section">
            <h4>AI 智能剪辑</h4>
            <p style={{ color: 'var(--muted)', fontSize: 11, marginBottom: 8 }}>
              基于字幕时间轴自动检测长时间无语音的间隙，一键标记为剪辑片段（可撤销、可单独删除）。
            </p>
            {num('最短静音（秒）', silenceMinGap, setSilenceMinGap, 0.1)}
            {num('两侧保留（秒）', silencePadding, setSilencePadding, 0)}
            <button className="btn" style={{ width: '100%', marginTop: 6 }} onClick={removeSilence} disabled={project.subtitles.length === 0}>
              去除静音片段
            </button>
          </div>

          <div className="panel-section">
            <h4>AI 去语气词</h4>
            <p style={{ color: 'var(--muted)', fontSize: 11, marginBottom: 8 }}>
              {llmCfg?.configured
                ? `已配置 ${llmCfg.model}，AI 语义判断逐词删除，避免误删实词（如「那个东西」）。`
                : '未配置 LLM，使用内置词库规则匹配；可能误删「那个」「就是」等可作实词的词，建议在 设置 中配置 API Key 以获得语义判断。'}
            </p>
            <button className="btn" style={{ width: '100%' }} onClick={runFiller} disabled={detectingFiller || project.subtitles.length === 0}>
              {detectingFiller ? '检测中…' : '一键去除语气词 / 口头禅'}
            </button>
          </div>

          <div className="panel-section">
            <h4>AI 一键剪辑</h4>
            <p style={{ color: 'var(--muted)', fontSize: 11, marginBottom: 8 }}>
              按内容类型生成剪辑方案：删减冗余、划分章节、标记高光与画面缩放。生成后可逐条确认，应用后可撤销。
            </p>
            <label style={{ display: 'block', fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>内容类型</label>
            <select
              value={editSkill}
              onChange={(e) => setEditSkill(e.target.value as EditSkill)}
              style={{ width: '100%', marginBottom: 8, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 6, padding: '4px 8px' }}
            >
              {EDIT_SKILLS.map((s) => (
                <option key={s.id} value={s.id}>{s.label} — {s.description}</option>
              ))}
            </select>
            <input
              type="text"
              placeholder="（可选）剪辑偏好，如：节奏紧凑、保留产品演示"
              value={editHint}
              onChange={(e) => setEditHint(e.target.value)}
              style={{ width: '100%', marginBottom: 8, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 6, padding: '4px 8px' }}
            />
            <button className="btn" style={{ width: '100%' }} onClick={runDraft} disabled={drafting || project.subtitles.length === 0 || autoEditBusy}>
              {drafting ? '生成中…' : 'AI 生成剪辑方案'}
            </button>
            <button className="btn primary" style={{ width: '100%', marginTop: 6 }} onClick={runAutoEdit} disabled={autoEditBusy || exporting}>
              {autoEditBusy ? '一键出片中…' : '🚀 一键出片（自动转写 → 剪辑 → 导出）'}
            </button>
            <p style={{ color: 'var(--muted)', fontSize: 11, margin: '6px 0 0' }}>
              选好成片位置后自动转写、剪辑并导出；已有章节和手动缩放会保留。使用远程 LLM 时字幕与剪辑偏好会发送至所配置的服务，否则使用本地规则。请检查成片内容。
            </p>
            {autoEditStage && (
              <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--accent)' }}>
                <span>
                  {AUTO_EDIT_STAGE_LABEL[autoEditStage]}
                  {autoEditStage === 'export' ? ` ${Math.round(progress * 100)}%` : ''}
                </span>
                {autoEditStage === 'export' && (
                  <button className="btn ghost" style={{ padding: '2px 8px', fontSize: 11 }} onClick={cancelExport}>取消导出</button>
                )}
              </div>
            )}

            {draft && (
              <div style={{ marginTop: 10, border: '1px solid var(--border)', borderRadius: 6, padding: 8, background: 'var(--bg-3)' }}>
                <div style={{ fontSize: 11, color: draft.source === 'llm' ? 'var(--accent)' : '#fbbf24', marginBottom: 6 }}>
                  {draft.source === 'llm'
                    ? '来源：已配置的 LLM 模型'
                    : '来源：本地规则兜底（未调用模型或模型请求失败；只建议静音删减与启发式标记）'}
                </div>
                {draft.summary && <p style={{ fontSize: 11, color: 'var(--muted)', margin: '0 0 6px' }}>{draft.summary}</p>}
                {(() => {
                  const st = draftStats(draft, draftEnabled)
                  return (
                    <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 6 }}>
                      已选：剪掉 {st.deletionCount} 段约 {st.removedSeconds.toFixed(1)} 秒 · {st.chapterCount} 章节 · {st.highlightCount} 高光 · {st.zoomCount} 缩放
                    </div>
                  )
                })()}
                {draft.deletions.length > 0 && (
                  <div style={{ marginBottom: 6 }}>
                    <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>删减建议（可取消勾选）</div>
                    <div className="subtitle-list" style={{ maxHeight: 160 }}>
                      {draft.deletions.map((d) => (
                        <label key={d.id} className="subtitle-item" style={{ cursor: 'pointer', display: 'flex', alignItems: 'center' }}>
                          <input type="checkbox" checked={draftEnabled.has(d.id)} onChange={() => toggleDraftId(d.id)} style={{ marginRight: 6 }} />
                          <span className="time">{fmtTime(d.start)}–{fmtTime(d.end)}</span>
                          <span style={{ flex: 1, fontSize: 11 }}>{d.reason || `${(d.end - d.start).toFixed(1)}s`}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}
                {draft.chapters.length > 0 && (
                  <div style={{ marginBottom: 6 }}>
                    <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>章节建议</div>
                    {draft.chapters.map((c) => (
                      <label key={c.id} className="subtitle-item" style={{ cursor: 'pointer', display: 'flex', alignItems: 'center' }}>
                        <input type="checkbox" checked={draftEnabled.has(c.id)} onChange={() => toggleDraftId(c.id)} style={{ marginRight: 6 }} />
                        <span className="time">{fmtTime(c.start)}</span>
                        <span style={{ flex: 1, fontSize: 11 }}>{c.title}</span>
                      </label>
                    ))}
                  </div>
                )}
                {draft.highlights.length > 0 && (
                  <div style={{ marginBottom: 6 }}>
                    <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>高光建议</div>
                    {draft.highlights.map((h) => (
                      <label key={h.id} className="subtitle-item" style={{ cursor: 'pointer', display: 'flex', alignItems: 'center' }}>
                        <input type="checkbox" checked={draftEnabled.has(h.id)} onChange={() => toggleDraftId(h.id)} style={{ marginRight: 6 }} />
                        <span className="time">{fmtTime(h.start)}–{fmtTime(h.end)}</span>
                        <span style={{ flex: 1, fontSize: 11 }}>{h.label} · {h.reason}</span>
                      </label>
                    ))}
                  </div>
                )}
                {draft.zooms.length > 0 && (
                  <div style={{ marginBottom: 6 }}>
                    <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>缩放建议</div>
                    {draft.zooms.map((z) => (
                      <label key={z.id} className="subtitle-item" style={{ cursor: 'pointer', display: 'flex', alignItems: 'center' }}>
                        <input type="checkbox" checked={draftEnabled.has(z.id)} onChange={() => toggleDraftId(z.id)} style={{ marginRight: 6 }} />
                        <span className="time">{fmtTime(z.t)}</span>
                        <span style={{ flex: 1, fontSize: 11 }}>{z.zoom.toFixed(1)}× · {z.reason}</span>
                      </label>
                    ))}
                  </div>
                )}
                <button className="btn" style={{ width: '100%', marginTop: 6 }} onClick={applyDraft} disabled={draftEnabled.size === 0}>
                  应用到时间线
                </button>
                <button className="btn ghost" style={{ width: '100%', marginTop: 4 }} onClick={() => { setDraft(null); setDraftEnabled(new Set()) }}>
                  取消
                </button>
              </div>
            )}
          </div>

          <div className="panel-section">
            <h4>AI 章节</h4>
            <input
              type="text"
              placeholder="（可选）章节主题提示，如：产品教程"
              value={chapterHint}
              onChange={(e) => setChapterHint(e.target.value)}
              style={{ width: '100%', marginBottom: 8, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 6, padding: '4px 8px' }}
            />
            <button className="btn" onClick={genChapters} disabled={generatingChapters || project.subtitles.length === 0}>
              {generatingChapters ? '生成中…' : '生成章节'}
            </button>
            <div className="subtitle-list" style={{ maxHeight: 120, marginTop: 8 }}>
              {(project.chapters || []).length === 0 && <div className="empty" style={{ padding: 10 }}>暂无章节</div>}
              {(project.chapters || []).map((c) => (
                <div key={c.id} className="subtitle-item">
                  <span className="time">{fmtTime(c.start)}</span>
                  <span style={{ flex: 1 }}>{c.title}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="panel-section">
            <h4>字幕（{project.subtitles.length} 段，已删 {removedSubs.length}）</h4>
            <div className="subtitle-list" style={{ maxHeight: 220 }}>
              {project.subtitles.length === 0 && <div className="empty" style={{ padding: 16 }}>暂无字幕</div>}
              {project.subtitles.map((s) => {
                const tokens =
                  s.words && s.words.length > 0
                    ? s.words
                    : [{ id: s.id, text: s.text, start: s.start, end: s.end }]
                return (
                  <div
                    key={s.id}
                    className={`subtitle-item ${removedSet.has(s.id) ? 'removed' : ''}`}
                    onClick={() => toggleSub(s.id)}
                  >
                    <span className="time">{fmtTime(s.start)}</span>
                    <span style={{ flex: 1, lineHeight: 1.8 }}>
                      {tokens.map((w) => {
                        const gone = removedSet.has(w.id)
                        return (
                          <span
                            key={w.id}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleSub(w.id)
                            }}
                            title={`${fmtTime(w.start)} – ${fmtTime(w.end)}`}
                            style={{
                              display: 'inline-block',
                              margin: '0 1px',
                              padding: '0 2px',
                              borderRadius: 3,
                              background: gone ? 'rgba(239,68,68,.25)' : 'rgba(255,255,255,.03)',
                              color: gone ? '#fca5a5' : undefined,
                              textDecoration: gone ? 'line-through' : undefined,
                              cursor: 'pointer'
                            }}
                          >
                            {w.text}
                          </span>
                        )
                      })}
                    </span>
                    <button className="del" onClick={(e) => { e.stopPropagation(); toggleSub(s.id) }}>✕</button>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="panel-section">
            <h4>美颜</h4>
            <div className="toggle-row">
              <span>启用美颜</span>
              <input type="checkbox" checked={beauty.enabled} onChange={(e) => setBeauty({ ...beauty, enabled: e.target.checked })} />
            </div>
            {beauty.enabled && (
              <>
                <p style={{ color: 'var(--muted)', fontSize: 11 }}>轻量美颜不识别人脸，中心区域及背景均可能受影响；预览与导出可能略有差异。</p>
                <div className="toggle-row" style={{ marginBottom: 8 }}>
                  <span>作用范围</span>
                  <select
                    value={beauty.target}
                    onChange={(e) => setBeauty({ ...beauty, target: e.target.value as BeautyConfig['target'] })}
                    style={selectStyle}
                  >
                    <option value="camera">仅摄像头</option>
                    <option value="all">全局画面</option>
                  </select>
                </div>
                {slider('磨皮平滑', beauty.smooth, (v) => setBeauty({ ...beauty, smooth: v }))}
                {slider('美白', beauty.whitening, (v) => setBeauty({ ...beauty, whitening: v }))}
                {slider('提亮', beauty.brighten, (v) => setBeauty({ ...beauty, brighten: v }))}
              </>
            )}
          </div>

          <div className="panel-section">
            <h4>画中画（摄像头）</h4>
            {!project.cameraPath ? (
              <p style={{ color: 'var(--muted)', fontSize: 11 }}>当前项目无摄像头轨道，可在录制页开启摄像头。</p>
            ) : (
              <>
                <div className="toggle-row">
                  <span>启用摄像头画中画</span>
                  <input type="checkbox" checked={camera.enabled} onChange={(e) => setCamera({ ...camera, enabled: e.target.checked })} />
                </div>
                {camera.enabled && (
                  <>
                    <div className="toggle-row" style={{ marginBottom: 8 }}>
                      <span>形状</span>
                      <select
                        value={camera.shape}
                        onChange={(e) => setCamera({ ...camera, shape: e.target.value as PipShape })}
                        style={selectStyle}
                      >
                        <option value="circle">圆形</option>
                        <option value="round">圆角</option>
                        <option value="square">方形</option>
                      </select>
                    </div>
                    {slider('大小（占画面高度比例）', Math.round(camera.size * 100), (v) => setCamera({ ...camera, size: v / 100 }))}
                    <div className="toggle-row" style={{ marginBottom: 8 }}>
                      <span>位置</span>
                      <select
                        value={camera.position}
                        onChange={(e) => setCamera({ ...camera, position: e.target.value as PipPosition })}
                        style={selectStyle}
                      >
                        <option value="br">右下</option>
                        <option value="bl">左下</option>
                        <option value="tr">右上</option>
                        <option value="tl">左上</option>
                      </select>
                    </div>
                    {num('边距 (px)', camera.margin, (v) => setCamera({ ...camera, margin: v }))}
                  </>
                )}
              </>
            )}
          </div>

          <div className="panel-section">
            <h4>背景模板</h4>
            <div className="toggle-row" style={{ marginBottom: 8 }}>
              <span>画布比例</span>
              <select
                value={background.aspect}
                onChange={(e) => setBackground({ ...background, aspect: e.target.value as AspectRatio, enabled: e.target.value !== 'original' })}
                style={selectStyle}
              >
                <option value="original">原始比例</option>
                <option value="16:9">16:9 横屏</option>
                <option value="9:16">9:16 竖屏</option>
                <option value="1:1">1:1 方形</option>
                <option value="4:3">4:3</option>
              </select>
            </div>
            {background.enabled && background.aspect !== 'original' && (
              <>
                <div className="toggle-row">
                  <span>模糊填充</span>
                  <input
                    type="checkbox"
                    checked={background.blurFill}
                    onChange={(e) => setBackground({ ...background, blurFill: e.target.checked })}
                  />
                </div>
                {!background.blurFill && (
                  <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
                    <label style={{ fontSize: 12 }}>
                      渐变上 <input type="color" value={background.color1} onChange={(e) => setBackground({ ...background, color1: e.target.value })} />
                    </label>
                    <label style={{ fontSize: 12 }}>
                      渐变下 <input type="color" value={background.color2} onChange={(e) => setBackground({ ...background, color2: e.target.value })} />
                    </label>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="panel-section">
            <h4>屏幕标注</h4>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button className="btn" onClick={() => addAnnotation('box')}>＋ 高亮框</button>
              <button className="btn" onClick={() => addAnnotation('arrow')}>＋ 箭头</button>
              <button className="btn" onClick={() => addAnnotation('text')}>＋ 文字</button>
              <button
                className={`btn ${editingAnnotations ? 'primary' : ''}`}
                onClick={() => { setEditingAnnotations((v) => !v); setSelectedAnnotation(null); if (editingAnnotations) setAnnotationDraftType('box') }}
              >
                {editingAnnotations ? '退出框选' : '画面上框选'}
              </button>
            </div>
            {editingAnnotations && (
              <div style={{ marginTop: 6, display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                <span style={{ color: 'var(--muted)' }}>框选类型：</span>
                {(['box', 'arrow', 'text'] as AnnotationType[]).map((t) => (
                  <button
                    key={t}
                    className={`btn ${annotationDraftType === t ? 'primary' : 'ghost'}`}
                    style={{ fontSize: 12, padding: '2px 8px' }}
                    onClick={() => setAnnotationDraftType(t)}
                  >
                    {t === 'box' ? '高亮框' : t === 'arrow' ? '箭头' : '文字'}
                  </button>
                ))}
              </div>
            )}
            <div className="subtitle-list" style={{ maxHeight: 240, marginTop: 8 }}>
              {annotations.length === 0 && <div className="empty" style={{ padding: 10 }}>暂无标注</div>}
              {annotations.map((a, i) => (
                <div
                  key={a.id}
                  style={{
                    padding: 8,
                    borderBottom: '1px solid var(--border)',
                    outline: selectedAnnotation === i ? '1px solid var(--accent)' : undefined
                  }}
                  onClick={() => { setSelectedAnnotation(i); if (!editingAnnotations) setEditingAnnotations(true) }}
                >
                  <div style={{ display: 'flex', gap: 4, marginBottom: 4, alignItems: 'center' }}>
                    <input type="number" value={a.start} step={0.1} onChange={(e) => updateAnnotation(a.id, { start: +e.target.value })} style={{ width: 56, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 4, padding: 2 }} />
                    <span style={{ color: 'var(--muted)' }}>→</span>
                    <input type="number" value={a.end} step={0.1} onChange={(e) => updateAnnotation(a.id, { end: +e.target.value })} style={{ width: 56, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 4, padding: 2 }} />
                    <select value={a.type} onChange={(e) => updateAnnotation(a.id, { type: e.target.value as AnnotationType })} style={selectStyle}>
                      <option value="box">框</option>
                      <option value="arrow">箭头</option>
                      <option value="text">文字</option>
                    </select>
                    <input type="color" value={a.color} onChange={(e) => updateAnnotation(a.id, { color: e.target.value })} style={{ width: 28, height: 22, padding: 0, border: '1px solid var(--border)', borderRadius: 4 }} title="颜色" />
                    <button className="del" onClick={(e) => { e.stopPropagation(); removeAnnotation(a.id) }}>✕</button>
                  </div>
                  <div style={{ display: 'flex', gap: 4, fontSize: 11, color: 'var(--muted)', alignItems: 'center', flexWrap: 'wrap' }}>
                    {(['x', 'y', 'w', 'h'] as const).map((k) => (
                      <span key={k} style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                        {k}
                        <input
                          type="number"
                          min={0}
                          max={1}
                          step={0.01}
                          value={Math.round(a[k] * 100) / 100}
                          onChange={(e) => updateAnnotation(a.id, { [k]: Math.max(0, Math.min(1, +e.target.value)) } as Partial<Annotation>)}
                          style={{ width: 44, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 4, padding: 2 }}
                        />
                      </span>
                    ))}
                    <span style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                      线宽
                      <input
                        type="number"
                        min={1}
                        max={40}
                        step={1}
                        value={a.lineWidth}
                        onChange={(e) => updateAnnotation(a.id, { lineWidth: Math.max(1, +e.target.value) })}
                        style={{ width: 44, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 4, padding: 2 }}
                      />
                    </span>
                    {a.type === 'box' && (
                      <label style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                        <input type="checkbox" checked={!!a.filled} onChange={(e) => updateAnnotation(a.id, { filled: e.target.checked })} />
                        填充
                      </label>
                    )}
                    {a.type === 'text' && (
                      <>
                        <input
                          type="text"
                          value={a.text ?? ''}
                          placeholder="文字内容"
                          onChange={(e) => updateAnnotation(a.id, { text: e.target.value })}
                          style={{ flex: '1 1 120px', minWidth: 80, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 4, padding: 2 }}
                        />
                        <span style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                          字号
                          <input
                            type="number"
                            min={8}
                            max={200}
                            step={1}
                            value={a.fontSize ?? 48}
                            onChange={(e) => updateAnnotation(a.id, { fontSize: Math.max(8, +e.target.value) })}
                            style={{ width: 48, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 4, padding: 2 }}
                          />
                        </span>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="panel-section">
            <h4>隐私蒙版</h4>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button className="btn" onClick={addMask}>+ 在当前时间添加蒙版</button>
              <button className={`btn ${editingMasks ? 'primary' : ''}`} onClick={() => { setEditingMasks((v) => !v); setSelectedMask(null) }}>
                {editingMasks ? '退出框选' : '画面上框选'}
              </button>
            </div>
            <div className="subtitle-list" style={{ maxHeight: 200, marginTop: 8 }}>
              {masks.length === 0 && <div className="empty" style={{ padding: 10 }}>暂无蒙版</div>}
              {masks.map((m, i) => (
                <div
                  key={m.id}
                  style={{
                    padding: 8,
                    borderBottom: '1px solid var(--border)',
                    outline: selectedMask === i ? '1px solid var(--accent)' : undefined
                  }}
                  onClick={() => { setSelectedMask(i); if (!editingMasks) setEditingMasks(true) }}
                >
                  <div style={{ display: 'flex', gap: 4, marginBottom: 4 }}>
                    <input type="number" value={m.start} step={0.1} onChange={(e) => updateMask(m.id, { start: +e.target.value })} style={{ width: 56, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 4, padding: 2 }} />
                    <span style={{ color: 'var(--muted)' }}>→</span>
                    <input type="number" value={m.end} step={0.1} onChange={(e) => updateMask(m.id, { end: +e.target.value })} style={{ width: 56, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 4, padding: 2 }} />
                    <select value={m.type} onChange={(e) => updateMask(m.id, { type: e.target.value as MaskType })} style={selectStyle}>
                      <option value="blur">模糊</option>
                      <option value="pixelate">像素</option>
                      <option value="black">黑块</option>
                    </select>
                    <button className="del" onClick={(e) => { e.stopPropagation(); removeMask(m.id) }}>✕</button>
                  </div>
                  <div style={{ display: 'flex', gap: 4, fontSize: 11, color: 'var(--muted)', alignItems: 'center' }}>
                    {(['x', 'y', 'w', 'h'] as const).map((k) => (
                      <span key={k} style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                        {k}
                        <input
                          type="number"
                          min={0}
                          max={1}
                          step={0.01}
                          value={Math.round(m[k] * 100) / 100}
                          onChange={(e) => updateMask(m.id, { [k]: Math.max(0, Math.min(1, +e.target.value)) } as Partial<MaskRegion>)}
                          style={{ width: 48, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 4, padding: 2 }}
                        />
                      </span>
                    ))}
                    <span style={{ marginLeft: 4 }}>(0–1 比例)</span>
                  </div>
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
            {autoZoom && (
              <div style={{ marginBottom: 8 }}>
                <button className="btn ghost" style={{ fontSize: 12, marginRight: 6 }} onClick={bakeKeyframes} disabled={project.mouse.length === 0}>
                  生成可编辑关键帧
                </button>
                {hasManualKeys && (
                  <button className="btn ghost" style={{ fontSize: 12 }} onClick={clearKeyframes}>恢复自动</button>
                )}
                <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>
                  {hasManualKeys
                    ? '手动模式：时间轴上双击添加、拖动改时间/缩放、右键删除'
                    : '自动模式：缩放由鼠标轨迹驱动；时间轴可预览曲线'}
                </div>
              </div>
            )}
            <div className="toggle-row">
              <span>光标点击特效</span>
              <input type="checkbox" checked={cursorEffects} onChange={(e) => setCursorEffects(e.target.checked)} />
            </div>
            <div className="toggle-row">
              <span>自定义光标（平滑重绘）</span>
              <input type="checkbox" checked={customCursor} onChange={(e) => setCustomCursor(e.target.checked)} disabled={(project.mouse ?? []).length === 0} />
            </div>
            <div className="toggle-row">
              <span>光标聚光高亮</span>
              <input type="checkbox" checked={cursorSpotlight} onChange={(e) => setCursorSpotlight(e.target.checked)} disabled={(project.mouse ?? []).length === 0} />
            </div>
            <div className="toggle-row">
              <span>光标运动拖尾</span>
              <input type="checkbox" checked={cursorTrail} onChange={(e) => setCursorTrail(e.target.checked)} disabled={(project.mouse ?? []).length === 0} />
            </div>
            <div className="toggle-row">
              <span>显示按键</span>
              <input type="checkbox" checked={showKeypresses} onChange={(e) => setShowKeypresses(e.target.checked)} disabled={(project.keys ?? []).length === 0} />
            </div>
            <div className="toggle-row">
              <span>运动模糊（帧混合拖尾）</span>
              <input type="checkbox" checked={motionBlur} onChange={(e) => setMotionBlur(e.target.checked)} />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, marginBottom: 4 }}>
              <label style={{ fontSize: 12, color: '#ccc', width: 64 }}>播放速度</label>
              <input
                type="range"
                min={0.25}
                max={4}
                step={0.05}
                value={speed}
                onChange={(e) => setSpeed(parseFloat(e.target.value))}
                style={{ flex: 1 }}
              />
              <span style={{ fontSize: 12, width: 38, textAlign: 'right' }}>{speed.toFixed(2)}×</span>
            </div>
            <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 8 }}>
              输出时长 ≈ {(editedDuration / Math.max(speed, 0.0001)).toFixed(1)}s（预览与导出同步）
            </div>
            <div className="toggle-row">
              <span>音频降噪</span>
              <input type="checkbox" checked={audioDenoise} onChange={(e) => setAudioDenoise(e.target.checked)} />
            </div>
            <div className="toggle-row">
              <span>响度归一化（EBU R128）</span>
              <input type="checkbox" checked={audioNormalize} onChange={(e) => setAudioNormalize(e.target.checked)} />
            </div>
            <div className="toggle-row">
              <span>导出时烧录字幕</span>
              <input type="checkbox" checked={burnSubs} onChange={(e) => setBurnSubs(e.target.checked)} />
            </div>
          </div>

          <div className="panel-section">
            <h4>背景音乐</h4>
            {musicPath ? (
              <>
                <div style={{ fontSize: 12, color: '#aaa', marginBottom: 8, wordBreak: 'break-all' }}>
                  {musicPath.split(/[\\/]/).pop()}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                  <label style={{ fontSize: 12, color: '#ccc' }}>音量</label>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={musicVolume}
                    onChange={(e) => onMusicVolume(parseFloat(e.target.value))}
                    style={{ flex: 1 }}
                  />
                  <span style={{ fontSize: 12, width: 34, textAlign: 'right' }}>{Math.round(musicVolume * 100)}%</span>
                </div>
                <div className="toggle-row" style={{ marginBottom: 10 }}>
                  <span>人声时自动压低音乐（闪避）</span>
                  <input type="checkbox" checked={musicDucking} onChange={(e) => toggleMusicDucking(e.target.checked)} />
                </div>
                <button className="btn" onClick={removeMusic}>移除音乐</button>
              </>
            ) : (
              <button className="btn" onClick={pickMusic}>选择音乐文件…</button>
            )}
          </div>

          <div className="panel-section">
            <h4>音量与淡入淡出</h4>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <label style={{ fontSize: 12, color: '#ccc', width: 56 }}>人声音量</label>
              <input
                type="range"
                min={0}
                max={2}
                step={0.01}
                value={voiceVolume}
                onChange={(e) => onVoiceVolume(parseFloat(e.target.value))}
                style={{ flex: 1 }}
              />
              <span style={{ fontSize: 12, width: 40, textAlign: 'right' }}>{Math.round(voiceVolume * 100)}%</span>
            </div>
            <div style={{ display: 'flex', gap: 12, marginBottom: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <label style={{ fontSize: 12, color: '#ccc' }}>淡入</label>
                <input
                  type="number"
                  min={0}
                  max={30}
                  step={0.1}
                  value={fadeIn}
                  onChange={(e) => onFade('fadeIn', parseFloat(e.target.value) || 0)}
                  style={{ width: 60, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 4, padding: 2 }}
                />
                <span style={{ fontSize: 11, color: 'var(--muted)' }}>秒</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <label style={{ fontSize: 12, color: '#ccc' }}>淡出</label>
                <input
                  type="number"
                  min={0}
                  max={30}
                  step={0.1}
                  value={fadeOut}
                  onChange={(e) => onFade('fadeOut', parseFloat(e.target.value) || 0)}
                  style={{ width: 60, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 4, padding: 2 }}
                />
                <span style={{ fontSize: 11, color: 'var(--muted)' }}>秒</span>
              </div>
            </div>
            <div style={{ fontSize: 11, color: 'var(--muted)' }}>
              同时作用于画面（黑场过渡）与音频；预览与导出一致
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
              <label style={{ fontSize: 12, color: '#ccc', width: 56 }}>片段转场</label>
              <input
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={transitionDuration}
                onChange={(e) => setTransitionDuration(Math.max(0, parseFloat(e.target.value) || 0))}
                style={{ width: 60, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 4, padding: 2 }}
              />
              <span style={{ fontSize: 11, color: 'var(--muted)' }}>秒交叉淡化，0 为硬切</span>
            </div>
          </div>

          <div className="panel-section" style={{ marginTop: 'auto' }}>
            <h4>导出</h4>
            <div className="toggle-row" style={{ marginBottom: 10 }}>
              <span>分辨率宽</span>
              <select value={outWidth} onChange={(e) => setOutWidth(+e.target.value)} style={selectStyle}>
                <option value={1920}>1920（1080p）</option>
                <option value={2560}>2560（2K）</option>
                <option value={3840}>3840（4K）</option>
                <option value={1280}>1280（720p）</option>
              </select>
            </div>
            <div className="toggle-row" style={{ marginBottom: 10 }}>
              <span>帧率</span>
              <select value={outFps} onChange={(e) => setOutFps(+e.target.value)} style={selectStyle} disabled={exporting}>
                <option value={30}>30 fps</option>
                <option value={60}>60 fps</option>
              </select>
            </div>
            <div className="toggle-row" style={{ marginBottom: 10 }}>
              <span>硬件加速编码</span>
              <input type="checkbox" checked={hardwareEncode} onChange={(e) => setHardwareEncode(e.target.checked)} />
            </div>
            {exporting && <div className="progress" style={{ marginBottom: 10 }}><div style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
            <button className="btn primary" style={{ width: '100%' }} onClick={doExport} disabled={exporting}>
              {exporting ? `导出中 ${Math.round(progress * 100)}%` : '导出 MP4'}
            </button>
            <div className="toggle-row" style={{ marginTop: 12, marginBottom: 8 }}>
              <span>GIF 宽度</span>
              <select value={gifWidth} onChange={(e) => setGifWidth(+e.target.value)} style={selectStyle} disabled={exporting}>
                <option value={480}>480</option>
                <option value={720}>720</option>
                <option value={960}>960</option>
                <option value={1280}>1280</option>
              </select>
            </div>
            <button className="btn" style={{ width: '100%' }} onClick={doExportGif} disabled={exporting}>
              导出 GIF（15fps，无音频）
            </button>
            {exporting && (
              <button className="btn" style={{ width: '100%', marginTop: 8 }} onClick={cancelExport}>
                取消导出
              </button>
            )}
          </div>
        </aside>
      </div>
      <div className="timeline-area">
        <div className="timeline-controls">
          <button className="btn ghost" onClick={() => useHistory.getState().undo()} disabled={!canUndo} title="撤销 (Ctrl+Z)">↶ 撤销</button>
          <button className="btn ghost" onClick={() => useHistory.getState().redo()} disabled={!canRedo} title="重做 (Ctrl+Shift+Z)">↷ 重做</button>
          <span className="sep" />
          <button
            className={`btn ${editingMasks ? 'primary' : ''}`}
            onClick={() => { setEditingMasks((v) => !v); setSelectedMask(null) }}
            title="在预览画面上拖动创建蒙版"
          >
            {editingMasks ? '✓ 框选蒙版中' : '🖱 框选蒙版'}
          </button>
          <span className="sep" />
          <button
            className="btn primary"
            style={{ minWidth: 96, fontSize: 14 }}
            onClick={() => setPlaying((p) => !p)}
            title="播放/暂停（空格键）"
          >
            {playing ? '⏸ 暂停' : '▶ 播放'}
          </button>
          <button className="btn" onClick={() => seekBy(-5)} title="后退 5 秒（← 键）">⏪ 5s</button>
          <button className="btn" onClick={() => seekBy(5)} title="快进 5 秒（→ 键）">5s ⏩</button>
          <button
            className="btn"
            onClick={() => { setPlaying(false); setCurrentTime(0) }}
            title="回到开头（Home 键）"
          >
            ⏮ 开头
          </button>
          <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--muted)', fontWeight: 600, whiteSpace: 'nowrap' }}>
            {fmtTime(currentTime)} / {fmtTime(duration)}
          </span>
          <span className="control-hint" style={{ marginLeft: 'auto' }}>
            空格=播放/暂停 · ←/→=±5s · 点刻度尺/视频轨道=跳转 · 拖拽视频轨道=剪辑 · 双击缩放轨道=关键帧
          </span>
        </div>
        <Timeline
          duration={duration}
          currentTime={currentTime}
          subtitles={project.subtitles}
          removedSubs={removedSubs}
          manualCuts={manualCuts}
          zoomKeyframes={displayZoomKeys}
          autoZoom={autoZoom}
          onSeek={(t) => {
            setPlaying(false)
            const clips = keepClipsRef.current
            if (clips.length > 0 && !keepClipAtSource(t, clips)) {
              const nxt = nextKeepStartAfter(t, clips)
              setCurrentTime(nxt != null ? nxt : clipSourceEnd(clips[clips.length - 1]))
            } else {
              setCurrentTime(t)
            }
          }}
          onToggleSub={toggleSub}
          onAddCut={onAddCut}
          onRemoveCut={onRemoveCut}
          onMoveKeyframe={onMoveKeyframe}
          onAddKeyframe={onAddKeyframe}
          onRemoveKeyframe={onRemoveKeyframe}
          onBeginDrag={beginDrag}
          onEndDrag={endDrag}
        />
      </div>
    </div>
  )
}