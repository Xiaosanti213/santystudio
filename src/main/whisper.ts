import { spawn } from 'child_process'
import { existsSync, readFileSync, unlinkSync } from 'fs'
import { join, dirname } from 'path'
import { modelsDir } from './paths'
import { extractAudioWav } from './ffmpeg'
import type { SubtitleSegment, WordToken } from '../shared/types'

export interface TranscribeOptions {
  language?: string
  model?: 'tiny' | 'base' | 'small' | 'medium' | 'large-v3'
}

function defaultWhisperBin(): string {
  if (process.platform === 'darwin') return 'whisper-cpp'
  if (process.platform === 'win32') return 'whisper-cli.exe'
  return 'whisper-cpp'
}

function modelFile(opts: TranscribeOptions): string {
  return join(modelsDir(), `ggml-${opts.model || 'base'}.bin`)
}

function parseSrt(content: string): SubtitleSegment[] {
  const blocks = content.replace(/\r\n/g, '\n').split(/\n\n+/)
  const out: SubtitleSegment[] = []
  const toSec = (s: string): number => {
    const [h, m, rest] = s.split(':')
    const [sec, ms] = rest.split(',')
    return +h * 3600 + +m * 60 + +sec + +ms / 1000
  }
  for (const block of blocks) {
    const lines = block.split('\n').filter(Boolean)
    if (lines.length < 2) continue
    const timeMatch = lines[1]?.match(/(\d{2}:\d{2}:\d{2},\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2},\d{3})/)
    if (!timeMatch) continue
    const text = lines.slice(2).join(' ').trim()
    if (!text) continue
    out.push({
      id: `sub-${out.length}`,
      start: toSec(timeMatch[1]),
      end: toSec(timeMatch[2]),
      text,
      words: evenSplitWords(text, toSec(timeMatch[1]), toSec(timeMatch[2]), `sub-${out.length}`)
    })
  }
  return out
}

function isCjk(text: string): boolean {
  return /[\u3000-\u9fff\uff00-\uffef]/.test(text)
}

function evenSplitWords(text: string, start: number, end: number, prefix: string): WordToken[] {
  const clean = text.trim()
  if (!clean) return []
  const tokens: string[] = isCjk(clean)
    ? Array.from(clean).filter((c) => /\S/.test(c))
    : clean.match(/[^\s，。、！？；：,.!?;:]+/g) || []
  if (tokens.length === 0) return []
  const span = Math.max(0, end - start)
  const per = span / tokens.length
  return tokens.map((tok, i) => ({
    id: `${prefix}-w${i}`,
    start: +(start + i * per).toFixed(3),
    end: +(start + (i + 1) * per).toFixed(3),
    text: tok
  }))
}

interface JsonToken {
  text?: string
  offsets?: { from?: number; to?: number }
  t?: number
  t_dtw?: number
  p?: number
}
interface JsonSegment {
  text?: string
  offsets?: { from?: number; to?: number }
  tokens?: JsonToken[]
}

function parseJsonTranscript(content: string): SubtitleSegment[] | null {
  let data: { transcription?: JsonSegment[] }
  try {
    data = JSON.parse(content)
  } catch {
    return null
  }
  const segs = data.transcription
  if (!Array.isArray(segs) || segs.length === 0) return null
  const out: SubtitleSegment[] = []
  segs.forEach((seg, idx) => {
    const segFrom = (seg.offsets?.from ?? 0) / 1000
    const segTo = (seg.offsets?.to ?? segFrom) / 1000
    const text = (seg.text || '').trim()
    const id = `sub-${idx}`
    let words: WordToken[] | undefined
    if (Array.isArray(seg.tokens) && seg.tokens.length > 0) {
      const toks = seg.tokens.filter((tk) => (tk.text || '').trim())
      if (toks.length > 0 && toks.some((tk) => tk.offsets?.from != null || tk.t != null)) {
        words = toks.map((tk, i) => {
          const from = (tk.offsets?.from ?? tk.t ?? 0) / 1000
          const to = (tk.offsets?.to ?? tk.t_dtw ?? from + 0.05) / 1000
          return {
            id: `${id}-w${i}`,
            start: +from.toFixed(3),
            end: +Math.max(from + 0.01, to).toFixed(3),
            text: (tk.text || '').trim()
          }
        })
      }
    }
    out.push({
      id,
      start: segFrom,
      end: Math.max(segFrom + 0.05, segTo),
      text: text || (words?.map((w) => w.text).join(' ') ?? ''),
      words: words || evenSplitWords(text || '', segFrom, segTo, id)
    })
  })
  return out.length > 0 ? out : null
}

export class WhisperNotReadyError extends Error {
  constructor(msg: string) {
    super(msg)
    this.name = 'WhisperNotReadyError'
  }
}

export async function transcribe(
  audioPath: string,
  duration: number,
  opts: TranscribeOptions = {}
): Promise<SubtitleSegment[]> {
  void duration
  const bin = process.env.SANTY_WHISPER_BIN || defaultWhisperBin()
  const model = modelFile(opts)
  const binExists = bin !== defaultWhisperBin() || existsSync(bin)
  const modelExists = existsSync(model)

  if (!binExists || !modelExists) {
    throw new WhisperNotReadyError(
      `未配置本地 Whisper：可执行文件=${binExists ? '就绪' : '缺失'}，模型=${modelExists ? '就绪' : '缺失'}（${model}）。请在「设置」中指定 whisper.cpp 路径并放入 ggml 模型。`
    )
  }

  // whisper-cli expects 16 kHz mono WAV; transcode any other container first.
  let inputPath = audioPath
  let tmpWav: string | null = null
  if (!/\.wav$/i.test(audioPath)) {
    tmpWav = join(dirname(audioPath), `whisper-${Date.now()}.wav`)
    await extractAudioWav(audioPath, tmpWav)
    inputPath = tmpWav
  }

  const outBase = join(dirname(inputPath), `transcript-${Date.now()}`)
  const jsonPath = `${outBase}.json`
  const srtPath = `${outBase}.srt`
  try {
    const args = [
      '-m',
      model,
      '-f',
      inputPath,
      '-oj',
      '-osrt',
      '-of',
      outBase,
      '-l',
      opts.language || 'zh',
      '--max-len',
      '0'
    ]
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(bin, args, { windowsHide: true })
      let err = ''
      proc.stderr.on('data', (d) => (err += d.toString()))
      proc.on('error', reject)
      proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.slice(-800)))))
    })
    if (existsSync(jsonPath)) {
      const parsed = parseJsonTranscript(readFileSync(jsonPath, 'utf8'))
      if (parsed) return parsed
    }
    if (existsSync(srtPath)) {
      return parseSrt(readFileSync(srtPath, 'utf8'))
    }
    return []
  } finally {
    if (tmpWav && existsSync(tmpWav)) {
      try { unlinkSync(tmpWav) } catch { /* best-effort cleanup */ }
    }
  }
}

export function whisperStatus(modelName?: string): { bin: boolean; model: boolean; modelPath: string; ready: boolean } {
  const model = modelFile({ model: (modelName as TranscribeOptions['model']) || 'base' })
  const bin = existsSync(process.env.SANTY_WHISPER_BIN || defaultWhisperBin())
  const modelExists = existsSync(model)
  return { bin, model: modelExists, modelPath: model, ready: bin && modelExists }
}