import { create } from 'zustand'
import { useStore } from './useStore'
import type { Annotation, Chapter, Highlight, MaskRegion, ManualCut, ProjectMeta, ZoomKeyframe } from '../../../shared/types'

interface Snapshot {
  removedSubs: string[]
  masks: MaskRegion[]
  annotations: Annotation[] | undefined
  zoomKeyframes: ZoomKeyframe[] | undefined
  manualCuts: ManualCut[] | undefined
  chapters: Chapter[]
  highlights: Highlight[] | undefined
}

type EditPatch = Pick<
  ProjectMeta,
  'removedSubs' | 'masks' | 'annotations' | 'zoomKeyframes' | 'manualCuts' | 'chapters' | 'highlights'
>

function snap(p: ProjectMeta): Snapshot {
  return {
    removedSubs: [...p.removedSubs],
    masks: p.masks.map((m) => ({ ...m })),
    annotations: p.annotations?.map((a) => ({ ...a })),
    zoomKeyframes: p.zoomKeyframes?.map((k) => ({ ...k })),
    manualCuts: p.manualCuts?.map((c) => ({ ...c })),
    chapters: p.chapters?.map((c) => ({ ...c })) ?? [],
    highlights: p.highlights?.map((h) => ({ ...h }))
  }
}

const MAX = 80

interface HistoryState {
  past: Snapshot[]
  future: Snapshot[]
  begin: () => void
  commit: (patch: Partial<EditPatch>) => void
  live: (patch: Partial<EditPatch>) => void
  undo: () => void
  redo: () => void
  reset: () => void
  canUndo: () => boolean
  canRedo: () => boolean
}

export const useHistory = create<HistoryState>((set, get) => ({
  past: [],
  future: [],
  begin: () => {
    const cur = useStore.getState().project
    if (!cur) return
    set((s) => ({ past: [...s.past, snap(cur)].slice(-MAX), future: [] }))
  },
  live: (patch) => {
    useStore.getState().updateProject(patch)
  },
  commit: (patch) => {
    const cur = useStore.getState().project
    if (!cur) return
    set((s) => ({ past: [...s.past, snap(cur)].slice(-MAX), future: [] }))
    useStore.getState().updateProject(patch)
  },
  undo: () => {
    const s = get()
    if (s.past.length === 0) return
    const cur = useStore.getState().project
    if (!cur) return
    const prev = s.past[s.past.length - 1]
    set({ past: s.past.slice(0, -1), future: [snap(cur), ...s.future].slice(0, MAX) })
    useStore.getState().updateProject(prev)
  },
  redo: () => {
    const s = get()
    if (s.future.length === 0) return
    const cur = useStore.getState().project
    if (!cur) return
    const next = s.future[0]
    set({ past: [...s.past, snap(cur)].slice(-MAX), future: s.future.slice(1) })
    useStore.getState().updateProject(next)
  },
  reset: () => set({ past: [], future: [] }),
  canUndo: () => get().past.length > 0,
  canRedo: () => get().future.length > 0
}))