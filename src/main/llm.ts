import { randomUUID } from 'crypto'
import type { Chapter, SubtitleSegment } from '../shared/types'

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

function transcriptText(subs: SubtitleSegment[]): string {
  return subs
    .slice(0, 600)
    .map((s) => `[${s.start.toFixed(1)}s] ${s.text}`)
    .join('\n')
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

export function llmStatus(): { configured: boolean; model: string } {
  const cfg = readConfig()
  return { configured: !!cfg, model: cfg?.model || '(未配置)' }
}