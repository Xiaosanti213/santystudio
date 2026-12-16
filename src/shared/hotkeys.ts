// Global recording hotkey configuration. Pure and dependency-free so the
// accelerator math (normalization, validation, conflict detection, and the
// KeyboardEvent -> Electron accelerator conversion) is unit-testable without
// booting Electron. The main process only consumes the normalized strings and
// hands them to `globalShortcut.register`.

export type HotkeyAction = 'toggle-record' | 'pause-record'

export interface HotkeyConfig {
  'toggle-record': string
  'pause-record': string
}

export const DEFAULT_HOTKEYS: HotkeyConfig = {
  // CommandOrControl auto-adapts to Cmd on macOS and Ctrl on Windows/Linux at
  // registration time, so a single stored value works cross-platform.
  'toggle-record': 'CommandOrControl+Shift+R',
  'pause-record': 'CommandOrControl+Shift+S'
}

// Modifier tokens accepted by Electron's globalShortcut, mapped to their
// canonical spelling so user input like "ctrl+shift+r" normalizes cleanly.
// Ctrl/Control/Cmd/Command all collapse to CommandOrControl, which Electron
// resolves to Cmd on macOS and Ctrl elsewhere at registration time. Storing one
// canonical token keeps a single binding working across platforms; Alt/Shift
// keep their own tokens because they have no platform synonym.
const MODIFIER_ALIASES: Record<string, string> = {
  command: 'CommandOrControl',
  cmd: 'CommandOrControl',
  control: 'CommandOrControl',
  ctrl: 'CommandOrControl',
  commandorcontrol: 'CommandOrControl',
  cmdorctrl: 'CommandOrControl',
  alt: 'Alt',
  option: 'Alt',
  altgr: 'AltGr',
  shift: 'Shift',
  super: 'Super',
  meta: 'Super'
}

const MODIFIER_TOKENS = new Set(Object.values(MODIFIER_ALIASES))

// Non-modifier key names recognized by Electron. Kept to the common set users
// would realistically bind; anything else fails validation rather than silently
// registering a dead shortcut.
const VALID_KEYS = new Set<string>([
  ...'abcdefghijklmnopqrstuvwxyz'.split(''),
  ...'0123456789'.split(''),
  ...Array.from({ length: 24 }, (_, i) => `f${i + 1}`),
  'space', 'tab', 'backspace', 'delete', 'insert', 'return', 'enter',
  'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown',
  'escape', 'esc', 'volumeup', 'volumedown', 'volumemute',
  'medianexttrack', 'mediaprevioustrack', 'mediastop', 'mediaplaypause'
])

const KEY_ALIASES: Record<string, string> = {
  ' ': 'Space',
  spacebar: 'Space',
  esc: 'Escape',
  enter: 'Return',
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right'
}

function canonicalKey(raw: string): string {
  const k = KEY_ALIASES[raw.toLowerCase()] ?? raw
  return k.length === 1 ? k.toUpperCase() : k.charAt(0).toUpperCase() + k.slice(1)
}

// Normalize a free-form accelerator string into the exact spelling Electron
// expects: modifiers first (in a stable order), then the primary key, all
// title-cased. Returns '' for empty input so callers can treat it as "unset".
export function normalizeAccelerator(input: string): string {
  const raw = input.split('+')
  const parts = raw
    .map((p) => {
      // A literal space segment in a multi-part binding ("ctrl+ ") is the
      // Space key; trim() would drop it, so detect it before trimming. A
      // single all-space segment (input "   ") is treated as empty instead.
      if (p.trim() === '' && p.includes(' ') && raw.length > 1) return 'Space'
      return p.trim()
    })
    .filter((p) => p.length > 0)
  if (parts.length === 0) return ''

  const mods: string[] = []
  let key = ''
  for (const part of parts) {
    const canon = MODIFIER_ALIASES[part.toLowerCase()]
    if (canon) {
      if (!mods.includes(canon)) mods.push(canon)
    } else {
      key = canonicalKey(part)
    }
  }
  if (!key) return ''

  // Stable modifier order: CommandOrControl/Command/Control, Alt/Option, Shift, Super.
  const order = ['CommandOrControl', 'Command', 'Control', 'Alt', 'Option', 'AltGr', 'Shift', 'Super', 'Meta']
  mods.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  return [...mods, key].join('+')
}

// Validate that a normalized accelerator is registerable: at least one
// non-modifier key, all modifiers known, primary key recognized.
export function validateAccelerator(accel: string): { ok: true } | { ok: false; reason: string } {
  const norm = normalizeAccelerator(accel)
  if (!norm) return { ok: false, reason: '请输入快捷键' }
  const parts = norm.split('+')
  const key = parts[parts.length - 1]
  if (!VALID_KEYS.has(key.toLowerCase())) {
    return { ok: false, reason: `不支持的按键：${key}` }
  }
  for (let i = 0; i < parts.length - 1; i++) {
    if (!MODIFIER_TOKENS.has(parts[i])) {
      return { ok: false, reason: `不支持的修饰键：${parts[i]}` }
    }
  }
  if (parts.length === 1) {
    return { ok: false, reason: '至少需要一个修饰键（Ctrl/Alt/Shift）' }
  }
  return { ok: true }
}

export function hasHotkeyConflict(cfg: HotkeyConfig): boolean {
  return (
    normalizeAccelerator(cfg['toggle-record']) === normalizeAccelerator(cfg['pause-record']) &&
    cfg['toggle-record'].length > 0
  )
}

// Convert a key press (from the settings capture input) into an Electron
// accelerator string. Accepts the minimal field set of a KeyboardEvent so it is
// unit-testable in Node (no DOM required). We deliberately map Meta/Ctrl to
// CommandOrControl so one stored binding works on every platform.
export function eventToAccelerator(e: {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}): string {
  const mods: string[] = []
  if (e.metaKey || e.ctrlKey) mods.push('CommandOrControl')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')

  const key = e.key
  // Ignore pure modifier presses — they cannot be a primary key.
  if (['Control', 'Meta', 'Shift', 'Alt', 'AltGraph'].includes(key)) return ''

  let primary: string
  if (key === ' ') primary = 'Space'
  else if (key.length === 1) primary = key.toUpperCase()
  else primary = canonicalKey(key)

  if (!VALID_KEYS.has(primary.toLowerCase())) return ''
  return normalizeAccelerator([...mods, primary].join('+'))
}

// Render a stored accelerator for display in the current platform's notation
// (e.g. CommandOrControl -> ⌘ on macOS, Ctrl elsewhere).
export function acceleratorLabel(accel: string, platform: NodeJS.Platform): string {
  const norm = normalizeAccelerator(accel)
  if (!norm) return '未设置'
  const isMac = platform === 'darwin'
  return norm
    .replace(/CommandOrControl/g, isMac ? '⌘' : 'Ctrl')
    .replace(/Command/g, isMac ? '⌘' : 'Ctrl')
    .replace(/Control/g, 'Ctrl')
    .replace(/Alt/g, isMac ? '⌥' : 'Alt')
    .replace(/Option/g, '⌥')
    .replace(/Shift/g, isMac ? '⇧' : 'Shift')
    .replace(/\+/g, isMac ? '' : '+')
}