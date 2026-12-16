import { create } from 'zustand'
import type { ProjectMeta } from '../../../shared/types'

export type View = 'home' | 'recorder' | 'editor' | 'settings'

interface AppState {
  view: View
  projectId: string | null
  project: ProjectMeta | null
  setView: (v: View) => void
  setProject: (p: ProjectMeta | null) => void
  updateProject: (patch: Partial<ProjectMeta>) => void
  flushSave: () => void
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
let pending: ProjectMeta | null = null

export const useStore = create<AppState>((set, get) => ({
  view: 'home',
  projectId: null,
  project: null,
  setView: (view) => set({ view }),
  setProject: (p) => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
    if (pending) { window.api.saveProject(pending); pending = null }
    set({ project: p, projectId: p?.id ?? null })
  },
  updateProject: (patch) => {
    const cur = get().project
    if (!cur) return
    const next = { ...cur, ...patch }
    set({ project: next })
    pending = next
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      if (pending) window.api.saveProject(pending)
      pending = null
      saveTimer = null
    }, 250)
  },
  flushSave: () => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
    if (pending) { window.api.saveProject(pending); pending = null }
  }
}))