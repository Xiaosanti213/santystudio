import { spawn } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join, dirname } from 'path'
import { modelsDir } from './paths'
import type { SubtitleSegment } from '../shared/types'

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
      text
    })
  }
  return out
}

function mockSegments(duration: number): SubtitleSegment[] {
  const out: SubtitleSegment[] = []
  const len = Math.max(1, Math.floor(duration / 4))
  for (let i = 0; i < len; i++) {
    out.push({
      id: `sub-${i}`,
      start: i * 4,
      end: Math.min(duration, (i + 1) * 4),
      text: `[演示字幕 ${i + 1}] 这是未配置本地 Whisper 模型时的占位文本。在设置中指定 whisper.cpp 路径即可生成真实字幕。`
    })
  }
  return out
}

export async function transcribe(
  audioPath: string,
  duration: number,
  opts: TranscribeOptions = {}
): Promise<SubtitleSegment[]> {
  const bin = process.env.SANTY_WHISPER_BIN || defaultWhisperBin()
  const model = modelFile(opts)
  const binExists = bin !== defaultWhisperBin() || existsSync(bin)
  const modelExists = existsSync(model)

  if (!binExists || !modelExists) {
    return mockSegments(duration)
  }

  const outBase = join(dirname(audioPath), `transcript-${Date.now()}`)
  const srtPath = `${outBase}.srt`
  const args = [
    '-m',
    model,
    '-f',
    audioPath,
    '-osrt',
    '-of',
    outBase,
    '-l',
    opts.language || 'zh'
  ]
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(bin, args, { windowsHide: true })
    let err = ''
    proc.stderr.on('data', (d) => (err += d.toString()))
    proc.on('error', reject)
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.slice(-800)))))
  })
  if (existsSync(srtPath)) {
    return parseSrt(readFileSync(srtPath, 'utf8'))
  }
  return mockSegments(duration)
}

export function whisperStatus(): { bin: boolean; model: boolean; modelPath: string } {
  const model = modelFile({})
  return {
    bin: existsSync(process.env.SANTY_WHISPER_BIN || defaultWhisperBin()),
    model: existsSync(model),
    modelPath: model
  }
}