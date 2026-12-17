import { randomUUID } from 'crypto'
import type { Chapter, DraftDeletion, DraftHighlight, DraftZoom, EditDraft, EditSkill, MousePoint, SubtitleSegment } from '../shared/types'
import { buildDraftPrompt, heuristicEditDraft, subsInside, transcriptText } from '../shared/edit-skills'
import { applyLlmFillers, ruleBasedFillerWords } from '../shared/filler'
import type { FillerResult } from '../shared/filler'

interface LlmConfig {
  apiKey: string
  baseUrl: string
  model: string
}

function readConfig(): LlmConfig | null {
  const apiKey = process.env.SANTY_LLM_API_KEY || process.env.OPENAI_API_KEY
  if (!apiKey) return null
  return {
    apiKey,
    baseUrl: process.env.SANTY_LLM_BASE_URL || 'https://api.openai.com/v1',
    model: process.env.SANTY_LLM_MODEL || 'gpt-4o-mini'
  }
}

function parseChapters(raw: string): Chapter[] {
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start < 0 || end < 0) return []
  try {
    const arr = JSON.parse(raw.slice(start, end + 1)) as { title: string; start: number }[]
    return arr
      .filter((c) => typeof c.title === 'string' && typeof c.start === 'number')
      .map((c) => ({ id: randomUUID(), title: c.title, start: c.start }))
      .sort((a, b) => a.start - b.start)
  } catch {
    return []
  }
}

async function chatChapters(subs: SubtitleSegment[], hint?: string): Promise<Chapter[]> {
  const cfg = readConfig()
  if (!cfg) return []
  const prompt =
    `You are a video editor assistant. Given the transcript with timestamps below, split it into 3-8 coherent chapters. ` +
    `Return ONLY a JSON array of objects {"title": string, "start": number} where start is the second timestamp from the transcript. ` +
    (hint ? `The user's intent: ${hint}. ` : '') +
    `Keep titles concise (under 12 words). Transcript:\n${transcriptText(subs)}`

  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.3,
        messages: [
          { role: 'system', content: 'You return only valid JSON arrays, no markdown, no commentary.' },
          { role: 'user', content: prompt }
        ]
      })
    })
    if (!res.ok) return []
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] }
    const content = data?.choices?.[0]?.message?.content || ''
    return parseChapters(content)
  } catch {
    return []
  }
}

function heuristicChapters(subs: SubtitleSegment[]): Chapter[] {
  if (subs.length < 6) return []
  const gap = 12
  const chapters: Chapter[] = []
  let last = -Infinity
  for (let i = 1; i < subs.length; i++) {
    if (subs[i].start - subs[i - 1].end > gap && subs[i].start - last > 30) {
      chapters.push({ id: randomUUID(), title: `章节 ${chapters.length + 1}`, start: subs[i].start })
      last = subs[i].start
    }
  }
  if (chapters.length === 0) {
    const every = Math.ceil(subs.length / 4)
    for (let i = every; i < subs.length; i += every) {
      chapters.push({ id: randomUUID(), title: `章节 ${chapters.length + 1}`, start: subs[i].start })
    }
  }
  return chapters
}

export async function generateChapters(subs: SubtitleSegment[], hint?: string): Promise<Chapter[]> {
  if (subs.length === 0) return []
  const fromLlm = await chatChapters(subs, hint)
  if (fromLlm.length > 0) return fromLlm
  return heuristicChapters(subs)
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

export function parseDraft(
  raw: string,
  skill: EditSkill,
  subs: SubtitleSegment[],
  duration: number
): EditDraft | null {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let obj: {
    summary?: unknown
    deletions?: unknown
    chapters?: unknown
    highlights?: unknown
    zooms?: unknown
  }
  try {
    obj = JSON.parse(raw.slice(start, end + 1)) as typeof obj
  } catch {
    return null
  }
  const inDuration = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= duration

  const deletions: DraftDeletion[] = Array.isArray(obj.deletions)
    ? (obj.deletions as Array<Record<string, unknown>>)
        .filter(
          (d) => inDuration(d.start) && inDuration(d.end) && d.end > d.start
        )
        .map((d) => {
          const s = d.start as number
          const e = d.end as number
          return {
            id: randomUUID(),
            start: s,
            end: e,
            reason: typeof d.reason === 'string' ? d.reason : '',
            subIds: subsInside(s, e, subs)
          }
        })
    : []

  const chapters: Chapter[] = Array.isArray(obj.chapters)
    ? (obj.chapters as Array<Record<string, unknown>>)
        .filter((c) => typeof c.title === 'string' && inDuration(c.start))
        .map((c) => ({ id: randomUUID(), title: c.title as string, start: c.start as number }))
        .sort((a, b) => a.start - b.start)
    : []

  const highlights: DraftHighlight[] = Array.isArray(obj.highlights)
    ? (obj.highlights as Array<Record<string, unknown>>)
        .filter(
          (h) =>
            inDuration(h.start) && inDuration(h.end) && h.end > h.start
        )
        .map((h) => ({
          id: randomUUID(),
          start: h.start as number,
          end: h.end as number,
          label: typeof h.label === 'string' ? h.label : '重点片段',
          reason: typeof h.reason === 'string' ? h.reason : ''
        }))
        .sort((a, b) => a.start - b.start)
    : []

  const zooms: DraftZoom[] = Array.isArray(obj.zooms)
    ? (obj.zooms as Array<Record<string, unknown>>)
        .filter((z) => inDuration(z.t) && typeof z.zoom === 'number' && Number.isFinite(z.zoom))
        .map((z) => ({
          id: randomUUID(),
          t: z.t as number,
          zoom: clamp(z.zoom as number, 1, 1.6),
          cx: typeof z.cx === 'number' ? clamp(z.cx as number, 0, 1) : undefined,
          cy: typeof z.cy === 'number' ? clamp(z.cy as number, 0, 1) : undefined,
          reason: typeof z.reason === 'string' ? z.reason : ''
        }))
        .sort((a, b) => a.t - b.t)
    : []

  if (deletions.length === 0 && chapters.length === 0 && highlights.length === 0 && zooms.length === 0) {
    return null
  }

  return {
    skill,
    source: 'llm',
    summary: typeof obj.summary === 'string' ? obj.summary : '',
    deletions,
    chapters,
    highlights,
    zooms
  }
}

function resolveZoomCoords(zooms: DraftZoom[], mouse: MousePoint[]): DraftZoom[] {
  return zooms.map((z) => {
    if (typeof z.cx === 'number' && typeof z.cy === 'number') return z
    const near = mouse.filter((p) => Math.abs(p.t / 1000 - z.t) < 1.5)
    let cx = 0.5
    let cy = 0.5
    if (near.length > 0) {
      cx = near.reduce((s, p) => s + p.x, 0) / near.length
      cy = near.reduce((s, p) => s + p.y, 0) / near.length
    }
    return { ...z, cx, cy }
  })
}

async function chatDraft(
  subs: SubtitleSegment[],
  skill: EditSkill,
  hint: string | undefined,
  duration: number,
  mouse: MousePoint[]
): Promise<EditDraft | null> {
  const cfg = readConfig()
  if (!cfg) return null
  const { system, user } = buildDraftPrompt(skill, hint, subs, duration)
  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.3,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user }
        ]
      })
    })
    if (!res.ok) return null
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] }
    const content = data?.choices?.[0]?.message?.content || ''
    const draft = parseDraft(content, skill, subs, duration)
    if (!draft) return null
    return { ...draft, zooms: resolveZoomCoords(draft.zooms, mouse) }
  } catch {
    return null
  }
}

export async function generateEditDraft(
  subs: SubtitleSegment[],
  skill: EditSkill,
  hint: string | undefined,
  duration: number,
  mouse: MousePoint[]
): Promise<EditDraft> {
  if (subs.length === 0) return heuristicEditDraft(subs, duration, skill)
  const fromLlm = await chatDraft(subs, skill, hint, duration, mouse)
  if (fromLlm) return fromLlm
  return heuristicEditDraft(subs, duration, skill)
}

const FILLER_BATCH_SIZE = 400

export function parseFillerJudgement(raw: string): Array<{ index: number; fillers: string[] }> | null {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let obj: { segments?: unknown }
  try {
    obj = JSON.parse(raw.slice(start, end + 1)) as typeof obj
  } catch {
    return null
  }
  if (!Array.isArray(obj.segments)) return null
  const out: Array<{ index: number; fillers: string[] }> = []
  for (const s of obj.segments as Array<Record<string, unknown>>) {
    if (typeof s.index !== 'number' || !Number.isInteger(s.index) || s.index < 0) continue
    const fillers = Array.isArray(s.fillers)
      ? ((s.fillers as unknown[]).filter((f) => typeof f === 'string') as string[])
      : []
    out.push({ index: s.index, fillers })
  }
  return out
}

// Semantic filler detection: the LLM judges *which* phrases are discourse
// markers per sentence (so a real "那个东西" is not deleted), then we map its
// answers back to exact word ids in shared/filler.ts. Without an LLM configured
// (or on any failure) we fall back to the rule-based dictionary.
async function chatFillerWords(subs: SubtitleSegment[], hint?: string): Promise<FillerResult | null> {
  const cfg = readConfig()
  if (!cfg) return null
  const judgedAll: Array<{ index: number; fillers: string[] }> = []
  try {
    for (let offset = 0; offset < subs.length; offset += FILLER_BATCH_SIZE) {
      const batch = subs.slice(offset, offset + FILLER_BATCH_SIZE)
      const transcript = batch.map((s, i) => `[${offset + i}] ${s.text}`).join('\n')
      const prompt =
        `You are a transcript cleaner for a vlog / podcast. In each line, identify filler words, ` +
        `hesitations and verbal tics that carry no real meaning and can be deleted without breaking ` +
        `the sentence (e.g. "嗯","啊","呃","那个","就是说","你知道","我觉得","um","uh","you know",` +
        `"i mean","basically","actually"). CRITICAL: do NOT mark content words even if they resemble ` +
        `fillers — "那个东西" means "that thing" and must be kept. Return ONLY a JSON object ` +
        `{"segments":[{"index":0,"fillers":["嗯","那个"]},...]} where fillers are exact substrings of ` +
        `the line. Lines with no filler get an empty array or can be omitted. ` +
        (hint ? `User intent: ${hint}. ` : '') +
        `Transcript (one line per segment, [index] prefix):\n${transcript}`
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({
          model: cfg.model,
          temperature: 0.2,
          messages: [
            { role: 'system', content: 'You return only valid JSON, no markdown, no commentary.' },
            { role: 'user', content: prompt }
          ]
        })
      })
      if (!res.ok) return null
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[] }
      const content = data?.choices?.[0]?.message?.content || ''
      const judged = parseFillerJudgement(content)
      if (!judged) return null
      judgedAll.push(...judged)
    }
    return applyLlmFillers(subs, judgedAll)
  } catch {
    return null
  }
}

export async function detectFillerWords(subs: SubtitleSegment[], hint?: string): Promise<FillerResult> {
  if (subs.length === 0) return { items: [], wordIds: [], source: 'rule' }
  const fromLlm = await chatFillerWords(subs, hint)
  if (fromLlm) return fromLlm
  return ruleBasedFillerWords(subs)
}

export function llmStatus(): { configured: boolean; model: string } {
  const cfg = readConfig()
  return { configured: !!cfg, model: cfg?.model || '(未配置)' }
}