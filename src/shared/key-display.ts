import type { KeyPressEvent } from './types'

const KEY_LABELS: Record<number, string> = {
  1: 'Esc',
  14: '⌫',
  15: 'Tab',
  28: 'Enter',
  57: 'Space',
  58: 'CapsLock',
  3657: 'PageUp',
  3665: 'PageDown',
  3663: 'End',
  3655: 'Home',
  57419: '←',
  57416: '↑',
  57421: '→',
  57424: '↓',
  3666: 'Insert',
  3667: 'Delete',
  11: '0',
  2: '1',
  3: '2',
  4: '3',
  5: '4',
  6: '5',
  7: '6',
  8: '7',
  9: '8',
  10: '9',
  30: 'A',
  48: 'B',
  46: 'C',
  32: 'D',
  18: 'E',
  33: 'F',
  34: 'G',
  35: 'H',
  23: 'I',
  36: 'J',
  37: 'K',
  38: 'L',
  50: 'M',
  49: 'N',
  24: 'O',
  25: 'P',
  16: 'Q',
  19: 'R',
  31: 'S',
  20: 'T',
  22: 'U',
  47: 'V',
  17: 'W',
  45: 'X',
  21: 'Y',
  44: 'Z',
  82: 'Num0',
  79: 'Num1',
  80: 'Num2',
  81: 'Num3',
  75: 'Num4',
  76: 'Num5',
  77: 'Num6',
  71: 'Num7',
  72: 'Num8',
  73: 'Num9',
  55: 'Num*',
  78: 'Num+',
  74: 'Num-',
  83: 'Num.',
  3637: 'Num/',
  59: 'F1',
  60: 'F2',
  61: 'F3',
  62: 'F4',
  63: 'F5',
  64: 'F6',
  65: 'F7',
  66: 'F8',
  67: 'F9',
  68: 'F10',
  87: 'F11',
  88: 'F12',
  39: ';',
  13: '=',
  51: ',',
  12: '-',
  52: '.',
  53: '/',
  41: '`',
  26: '[',
  43: '\\',
  27: ']',
  40: "'"
}

const MODIFIER_KEYCODES = new Set<number>([29, 3613, 56, 3640, 42, 54, 3675, 3676])

const PRINTABLE_KEYCODES = new Set<number>([
  2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
  16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 30, 31, 32, 33, 34, 35, 36,
  37, 38, 39, 40, 41, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 55, 57,
  71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 3637
])

export function isModifierKeycode(keycode: number): boolean {
  return MODIFIER_KEYCODES.has(keycode)
}

export function keycodeToLabel(keycode: number): string | null {
  return KEY_LABELS[keycode] ?? null
}

export function isPlainTextInput(input: KeydownInput): boolean {
  if (input.ctrl || input.alt || input.meta) return false
  return PRINTABLE_KEYCODES.has(input.keycode)
}

export interface KeyModifiers {
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
}

export function formatKeyCombo(label: string, mods: KeyModifiers): string {
  const parts: string[] = []
  if (mods.ctrl) parts.push('Ctrl')
  if (mods.alt) parts.push('Alt')
  if (mods.shift) parts.push('Shift')
  if (mods.meta) parts.push('⌘')
  parts.push(label)
  return parts.join('+')
}

export interface KeydownInput extends KeyModifiers {
  keycode: number
  t: number
}

const REPEAT_SUPPRESS_MS = 700

export interface KeyDedupState {
  label: string | null
  t: number
}

export function buildKeyEvent(
  input: KeydownInput,
  last: KeyDedupState | null
): { event: KeyPressEvent | null; state: KeyDedupState } {
  if (isModifierKeycode(input.keycode)) {
    return { event: null, state: last ?? { label: null, t: 0 } }
  }
  const label = keycodeToLabel(input.keycode)
  if (!label) {
    return { event: null, state: last ?? { label: null, t: 0 } }
  }
  const combo = formatKeyCombo(label, {
    ctrl: input.ctrl,
    alt: input.alt,
    shift: input.shift,
    meta: input.meta
  })
  const state: KeyDedupState = { label: combo, t: input.t }
  if (last && last.label === combo && input.t - last.t < REPEAT_SUPPRESS_MS) {
    return { event: null, state }
  }
  return { event: { t: input.t, label: combo }, state }
}

export function escapeAssText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\{/g, '(').replace(/\}/g, ')').replace(/\n/g, ' ')
}

export function formatAssTime(t: number): string {
  if (!isFinite(t) || t < 0) t = 0
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const s = Math.floor(t % 60)
  const cs = Math.floor((t - Math.floor(t)) * 100)
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

export const KEYPRESS_DUR = 1.5

export interface KeyDisplayWindow {
  start: number
  end: number
  label: string
}

// Collapse a key's on-screen lifetime so it never overlaps the next key: when
// keys are typed in quick succession only the latest is visible, which keeps
// both the preview canvas and the burned-in ASS clean. Shared by preview and
// export so the two stay WYSIWYG.
export function keyDisplayWindows(keys: KeyPressEvent[]): KeyDisplayWindow[] {
  const out: KeyDisplayWindow[] = []
  for (let i = 0; i < keys.length; i++) {
    const start = keys[i].t / 1000
    const nextStart = i + 1 < keys.length ? keys[i + 1].t / 1000 : Infinity
    const end = Math.min(start + KEYPRESS_DUR, nextStart)
    if (end > start) out.push({ start, end, label: keys[i].label })
  }
  return out
}

export function visibleKeyWindow(windows: KeyDisplayWindow[], t: number): KeyDisplayWindow | null {
  let found: KeyDisplayWindow | null = null
  for (const w of windows) {
    if (t >= w.start && t < w.end) found = w
  }
  return found
}

export function buildKeypressAssLines(keys: KeyPressEvent[], W: number, H: number): string[] {
  const lines: string[] = []
  const fs = Math.max(14, Math.round((28 * H) / 1080))
  const windows = keyDisplayWindows(keys)
  lines.push('[Script Info]')
  lines.push('ScriptType: v4.00+')
  lines.push(`PlayResX: ${W}`)
  lines.push(`PlayResY: ${H}`)
  lines.push('WrapStyle: 0')
  lines.push('ScaledBorderAndShadow: yes')
  lines.push('')
  lines.push('[V4+ Styles]')
  lines.push(
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding'
  )
  lines.push(
    `Style: Default,Arial,${fs},&H00FFFFFF,&H000000FF,&H00202020,&H00000000,1,0,0,0,100,100,0,0,3,8,0,5,0,0,0,1`
  )
  lines.push('')
  lines.push('[Events]')
  lines.push('Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text')
  const y = Math.round(H * 0.84)
  for (const w of windows) {
    const durMs = Math.max(1, Math.round((w.end - w.start) * 1000))
    const fadeIn = Math.min(120, Math.floor(durMs / 2))
    const fadeOut = Math.min(380, durMs - fadeIn)
    const fadeOutStart = durMs - fadeOut
    const text = escapeAssText(w.label)
    lines.push(
      `Dialogue: 0,${formatAssTime(w.start)},${formatAssTime(w.end)},Default,,0,0,0,,{\\an5\\pos(${Math.round(W / 2)},${y})\\bord0\\shad0\\3a&H50&\\t(0,${fadeIn},\\3a&H50&)\\t(${fadeOutStart},${durMs},\\3a&HFF&\\1a&HFF&)}${text}`
    )
  }
  return lines
}