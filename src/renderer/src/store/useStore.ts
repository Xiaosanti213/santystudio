import { create } from 'zustand'
import type { ProjectMeta } from '../../../shared/types'

export type View = 'home' | 'recorder' | 'editor'

interface AppState {
  view: View
  projectId: string | null
  project: ProjectMeta | null
  setView: (v: View) => void
  setProject: (p: ProjectMeta | null) => void
  updateProject: (patch: Partial<ProjectMeta>) => void
}

export const useStore = create<AppState>((set, get) => ({
  view: 'home',
  projectId: null,
  project: null,
  setView: (view) => set({ view }),
  setProject: (p) => set({ project: p, projectId: p?.id ?? null }),
  updateProject: (patch) => {
    const cur = get().project
    if (!cur) return
    const next = { ...cur, ...patch }
    set({ project: next })
    window.api.saveProject(next)
  }
}))