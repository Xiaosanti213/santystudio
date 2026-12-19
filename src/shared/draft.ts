import type {
  EditDraft,
  Highlight,
  ManualCut,
  MousePoint,
  ProjectMeta,
  ZoomKeyframe
} from './types'
import { computeKeepClips } from './clips'

function mergeCuts(existing: ManualCut[], incoming: ManualCut[]): ManualCut[] {
  const out = [...existing]
  for (const c of incoming) {
    const duplicated = out.some((e) => c.start >= e.start && c.end <= e.end)
    if (!duplicated) out.push(c)
  }
  return out.sort((a, b) => a.start - b.start)
}

function zoomFocusAt(t: number, mouse: MousePoint[]): { cx: number; cy: number } {
  const near = mouse.filter((p) => Math.abs(p.t / 1000 - t) < 1.5)
  if (near.length === 0) return { cx: 0.5, cy: 0.5 }
  return {
    cx: near.reduce((s, p) => s + p.x, 0) / near.length,
    cy: near.reduce((s, p) => s + p.y, 0) / near.length
  }
}

/**
 * Turns a proposed draft into a project patch, honoring the per-suggestion
 * `enabled` set. Existing edits are preserved: cuts are merged without
 * duplicating overlaps, and zoom/chapters are only replaced when the draft
 * actually proposes them.
 */
export function draftToPatch(
  draft: EditDraft,
  enabled: Set<string>,
  project: ProjectMeta,
  mouse: MousePoint[]
): Partial<ProjectMeta> {
  const patch: Partial<ProjectMeta> = {}

  const dels = draft.deletions.filter((d) => enabled.has(d.id))
  if (dels.length > 0) {
    const removedSubs = Array.from(
      new Set([...(project.removedSubs ?? []), ...dels.flatMap((d) => d.subIds)])
    )
    patch.removedSubs = removedSubs
    const incoming = dels.map<ManualCut>((d) => ({
      id: `ai-${d.id}`,
      start: d.start,
      end: d.end
    }))
    patch.manualCuts = mergeCuts(project.manualCuts ?? [], incoming)
  }

  const chapters = draft.chapters.filter((c) => enabled.has(c.id))
  if (chapters.length > 0) {
    patch.chapters = [...chapters].sort((a, b) => a.start - b.start)
  }

  const zooms = draft.zooms.filter((z) => enabled.has(z.id))
  if (zooms.length > 0) {
    const keys: ZoomKeyframe[] = zooms
      .map((z) => {
        const focus = typeof z.cx === 'number' && typeof z.cy === 'number' ? { cx: z.cx, cy: z.cy } : zoomFocusAt(z.t, mouse)
        return { t: z.t, zoom: z.zoom, cx: focus.cx, cy: focus.cy }
      })
      .sort((a, b) => a.t - b.t)
    patch.zoomKeyframes = keys
  }

  const highlights: Highlight[] = draft.highlights
    .filter((h) => enabled.has(h.id))
    .map((h) => ({ id: h.id, start: h.start, end: h.end, label: h.label }))
  if (highlights.length > 0) {
    patch.highlights = [...(project.highlights ?? []), ...highlights]
  }

  return patch
}

export function allDraftIds(draft: EditDraft): string[] {
  return [
    ...draft.deletions.map((d) => d.id),
    ...draft.chapters.map((c) => c.id),
    ...draft.highlights.map((h) => h.id),
    ...draft.zooms.map((z) => z.id)
  ]
}

export interface DraftStats {
  deletionCount: number
  removedSeconds: number
  chapterCount: number
  highlightCount: number
  zoomCount: number
}

export function draftStats(draft: EditDraft, enabled: Set<string>): DraftStats {
  const dels = draft.deletions.filter((d) => enabled.has(d.id))
  return {
    deletionCount: dels.length,
    removedSeconds: dels.reduce((s, d) => s + Math.max(0, d.end - d.start), 0),
    chapterCount: draft.chapters.filter((c) => enabled.has(c.id)).length,
    highlightCount: draft.highlights.filter((h) => enabled.has(h.id)).length,
    zoomCount: draft.zooms.filter((z) => enabled.has(z.id)).length
  }
}

/**
 * Unattended variant of draftToPatch: accept every suggestion. Used by the
 * one-click auto-edit pipeline, where there is no user to tick checkboxes.
 */
export function applyDraftToProject(project: ProjectMeta, draft: EditDraft): Partial<ProjectMeta> {
  return draftToPatch(draft, new Set(allDraftIds(draft)), project, project.mouse ?? [])
}

export function prepareAutoEditPatch(project: ProjectMeta, draft: EditDraft): Partial<ProjectMeta> {
  const patch = applyDraftToProject(project, draft)
  if (project.chapters.length > 0) delete patch.chapters
  if (project.zoomKeyframes?.length) delete patch.zoomKeyframes
  patch.clips = computeKeepClips(
    project.duration,
    project.subtitles,
    patch.removedSubs ?? project.removedSubs,
    patch.manualCuts ?? project.manualCuts
  )
  return patch
}