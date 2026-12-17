import type {
  Chapter,
  DraftDeletion,
  DraftHighlight,
  EditDraft,
  EditSkill,
  SubtitleSegment
} from './types'

export interface SkillDef {
  id: EditSkill
  label: string
  description: string
  focus: string
}

export const EDIT_SKILLS: SkillDef[] = [
  {
    id: 'tutorial',
    label: '软件教程',
    description: '保留操作步骤，剪掉等待与重复，突出点击位置',
    focus:
      'This is a software tutorial. Keep every distinct operation step in order. Remove long pauses while the speaker thinks or waits for a load, repeated sentences, and filler words ("um", "uh", "like", "呃", "嗯", "那个"). Preserve the exact moment a click or menu action is described.'
  },
  {
    id: 'product',
    label: '产品演示',
    description: '突出功能亮点与价值，精简铺垫，节奏紧凑',
    focus:
      'This is a product demo. Lead with the most impressive feature within the first few seconds. Trim setup chatter, tangents, and dead air. Keep segments that show a feature working or deliver a clear value proposition; cut anything that does not advance the pitch.'
  },
  {
    id: 'course',
    label: '课程口播',
    description: '保留知识脉络，删去口误与停顿，保留完整讲解',
    focus:
      'This is a lecture or course recording. Preserve the full logical flow of the explanation. Remove only obvious mistakes (repeated/restarted sentences), long silences, and filler — never cut content that carries meaning, even if it is slow.'
  },
  {
    id: 'short',
    label: '短视频',
    description: '强节奏，快速进入重点，删除冗余，适合碎片化观看',
    focus:
      'This is a short-form video. Be aggressive: open on the hook, cut every redundant or slow moment, keep only the highest-energy sentences. The result should feel tight and fast-paced; aim to remove 30-50% of the runtime without losing the core message.'
  }
]

export function skillLabel(id: EditSkill): string {
  return EDIT_SKILLS.find((s) => s.id === id)?.label ?? id
}

let idCounter = 0
function uid(prefix: string): string {
  idCounter += 1
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`
}

export function transcriptText(subs: SubtitleSegment[], max = 600): string {
  return subs
    .slice(0, max)
    .map((s) => `[${s.start.toFixed(1)}s] ${s.text}`)
    .join('\n')
}

export function buildDraftPrompt(
  skill: EditSkill,
  hint: string | undefined,
  subs: SubtitleSegment[],
  duration: number
): { system: string; user: string } {
  const def = EDIT_SKILLS.find((s) => s.id === skill) ?? EDIT_SKILLS[0]
  const system =
    'You are an expert video editor. Given a timestamped transcript, you propose a rough edit draft. ' +
    'Return ONLY a single JSON object, no markdown, no commentary.'
  const user =
    `${def.focus}\n\n` +
    `The video is about ${duration.toFixed(0)} seconds long. ` +
    (hint ? `Additional user intent: ${hint}\n` : '') +
    'Analyze the transcript and return a JSON object with exactly these keys:\n' +
    '- "summary": one short sentence (under 30 words) describing what you cut and why.\n' +
    '- "deletions": array of {"start": number, "end": number, "reason": string}. ' +
    'Each is a span to remove. start/end are seconds from the transcript. Only remove filler, long pauses, repeated/mistaken lines, and off-topic content — never the core message. Keep at least 40% of the runtime.\n' +
    '- "chapters": array of {"start": number, "title": string}. 3 to 8 coherent chapters; start is a transcript second.\n' +
    '- "highlights": array of {"start": number, "end": number, "label": string, "reason": string}. ' +
    '0 to 6 key segments worth keeping front-and-center; label under 10 words.\n' +
    '- "zooms": array of {"t": number, "zoom": number, "reason": string}. ' +
    '0 to 8 moments that deserve a closer look; zoom between 1.1 and 1.4. Omit cx/cy.\n\n' +
    'All timestamps must be real seconds that appear in the transcript. Transcript:\n' +
    transcriptText(subs)
  return { system, user }
}

function voicedSpans(subs: SubtitleSegment[]): [number, number][] {
  const voiced: [number, number][] = []
  for (const s of subs) {
    if (s.words && s.words.length > 0) {
      for (const w of s.words) voiced.push([w.start, w.end])
    } else {
      voiced.push([s.start, s.end])
    }
  }
  voiced.sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const v of voiced) {
    const last = merged[merged.length - 1]
    if (last && v[0] <= last[1]) last[1] = Math.max(last[1], v[1])
    else merged.push([v[0], v[1]])
  }
  return merged
}

export function subsInside(start: number, end: number, subs: SubtitleSegment[]): string[] {
  const ids: string[] = []
  for (const s of subs) {
    if (s.start >= start - 0.05 && s.end <= end + 0.05) {
      ids.push(s.id)
      if (s.words) for (const w of s.words) ids.push(w.id)
    }
  }
  return ids
}

export function heuristicEditDraft(
  subs: SubtitleSegment[],
  duration: number,
  skill: EditSkill
): EditDraft {
  const empty: EditDraft = {
    skill,
    summary: '',
    deletions: [],
    chapters: [],
    highlights: [],
    zooms: []
  }
  if (subs.length === 0) return empty

  const minGap = skill === 'short' ? 0.8 : 1.2
  const padding = 0.2
  const voiced = voicedSpans(subs)

  const deletions: DraftDeletion[] = []
  let cursor = 0
  let idx = 0
  const pushGap = (gapStart: number, gapEnd: number): void => {
    const cutStart = Math.min(gapStart + padding, gapEnd)
    const cutEnd = Math.max(gapEnd - padding, cutStart)
    if (cutEnd - cutStart >= minGap) {
      deletions.push({
        id: uid('del'),
        start: cutStart,
        end: cutEnd,
        reason: '长静音 / 无语音间隙',
        subIds: subsInside(cutStart, cutEnd, subs)
      })
    }
  }
  for (const [s, e] of voiced) {
    pushGap(cursor, Math.min(s, duration))
    cursor = Math.max(cursor, e)
    idx += 1
  }
  pushGap(cursor, duration)

  if (skill === 'short') {
    const byLen = [...subs].sort((a, b) => b.end - b.start - (a.end - a.start))
    for (const s of byLen.slice(0, 2)) {
      const span = s.end - s.start
      if (span > 4) {
        const mid = s.start + span / 2
        const cutStart = mid - 0.6
        const cutEnd = mid + 0.6
        if (!deletions.some((d) => cutStart < d.end && d.start < cutEnd)) {
          deletions.push({
            id: uid('del'),
            start: Math.max(s.start, cutStart),
            end: Math.min(s.end, cutEnd),
            reason: '短视频节奏：精简冗长句',
            subIds: []
          })
        }
      }
    }
    deletions.sort((a, b) => a.start - b.start)
  }

  const chapters: Chapter[] = []
  if (subs.length >= 6) {
    let last = -Infinity
    for (let i = 1; i < subs.length; i++) {
      if (subs[i].start - subs[i - 1].end > 3 && subs[i].start - last > 20) {
        chapters.push({ id: uid('ch'), title: `章节 ${chapters.length + 1}`, start: subs[i].start })
        last = subs[i].start
      }
    }
    if (chapters.length === 0) {
      const every = Math.ceil(subs.length / 4)
      for (let i = every; i < subs.length; i += every) {
        chapters.push({ id: uid('ch'), title: `章节 ${chapters.length + 1}`, start: subs[i].start })
      }
    }
  }

  const highlights: DraftHighlight[] = []
  const byLen = [...subs].sort((a, b) => b.end - b.start - (a.end - a.start))
  for (const s of byLen.slice(0, 4)) {
    if (s.end - s.start > 2.5) {
      highlights.push({
        id: uid('hl'),
        start: s.start,
        end: s.end,
        label: s.text.slice(0, 12),
        reason: '信息量较大的讲解片段'
      })
    }
  }
  highlights.sort((a, b) => a.start - b.start)

  return {
    skill,
    summary:
      deletions.length > 0
        ? `检测到 ${deletions.length} 处可精简片段（长静音/冗余），建议 ${chapters.length} 个章节。`
        : '未发现明显可精简片段，已生成分段建议。',
    deletions,
    chapters,
    highlights,
    zooms: []
  }
}