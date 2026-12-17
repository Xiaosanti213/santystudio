import { createRequire } from 'module'

export type GlobalClickButton = 'left' | 'right' | 'double'

export interface GlobalKeyEvent {
  keycode: number
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
  t: number
}

interface UiohookMouseEvent {
  type: string
  button?: number
  x?: number
  y?: number
}

interface UiohookKeyboardEvent {
  type: string
  keycode: number
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

interface Uiohook {
  on(event: string, cb: (e: any) => void): void
  start(): void
  stop(): void
}

let cached: Uiohook | null | undefined
function getHook(): Uiohook | null {
  if (cached !== undefined) return cached
  try {
    const req = createRequire(import.meta.url)
    // uiohook-napi exports the EventEmitter instance as `uIOhook`, not as the
    // module object itself. Taking the module root leaves `.on` undefined.
    const mod = req('uiohook-napi') as { uIOhook?: Uiohook }
    cached = mod?.uIOhook ?? null
  } catch {
    cached = null
  }
  return cached
}

let started = false
let mouseDownRegistered = false
let keyDownRegistered = false
const listeners = new Set<(btn: GlobalClickButton) => void>()
const keyListeners = new Set<(e: GlobalKeyEvent) => void>()
let pendingLeft: NodeJS.Timeout | null = null
let lastLeft = { t: 0, x: 0, y: 0 }

function emit(btn: GlobalClickButton): void {
  for (const l of listeners) l(btn)
}

function emitKey(e: GlobalKeyEvent): void {
  for (const l of keyListeners) l(e)
}

function onMouseDown(e: UiohookMouseEvent): void {
  if (e.button === 1) {
    const now = Date.now()
    const dx = (e.x ?? 0) - lastLeft.x
    const dy = (e.y ?? 0) - lastLeft.y
    const moved = dx * dx + dy * dy > 25 * 25
    if (pendingLeft && now - lastLeft.t < 320 && !moved) {
      clearTimeout(pendingLeft)
      pendingLeft = null
      lastLeft = { t: 0, x: 0, y: 0 }
      emit('double')
      return
    }
    lastLeft = { t: now, x: e.x ?? 0, y: e.y ?? 0 }
    pendingLeft = setTimeout(() => {
      pendingLeft = null
      emit('left')
    }, 280)
  } else if (e.button === 2) {
    emit('right')
  }
}

function onKeyDown(e: UiohookKeyboardEvent): void {
  emitKey({
    keycode: e.keycode,
    ctrl: e.ctrlKey,
    alt: e.altKey,
    shift: e.shiftKey,
    meta: e.metaKey,
    t: Date.now()
  })
}

function ensureHookStarted(): boolean {
  if (started) return true
  const h = getHook()
  if (!h) return false
  try {
    h.start()
    started = true
    return true
  } catch {
    started = false
    return false
  }
}

function maybeStopHook(): void {
  if (listeners.size > 0 || keyListeners.size > 0) return
  if (pendingLeft) {
    clearTimeout(pendingLeft)
    pendingLeft = null
  }
  if (started) {
    try {
      getHook()?.stop()
    } catch {
      // ignore
    }
    started = false
  }
  mouseDownRegistered = false
  keyDownRegistered = false
}

export function globalHookAvailable(): boolean {
  return getHook() !== null
}

export function startGlobalClicks(onClick: (btn: GlobalClickButton) => void): boolean {
  listeners.add(onClick)
  const h = getHook()
  if (!h) {
    listeners.delete(onClick)
    return false
  }
  if (!mouseDownRegistered) {
    h.on('mousedown', onMouseDown)
    mouseDownRegistered = true
  }
  if (!ensureHookStarted()) {
    listeners.delete(onClick)
    return false
  }
  return true
}

export function stopGlobalClicks(onClick: (btn: GlobalClickButton) => void): void {
  listeners.delete(onClick)
  maybeStopHook()
}

export function startGlobalKeys(onKey: (e: GlobalKeyEvent) => void): boolean {
  keyListeners.add(onKey)
  const h = getHook()
  if (!h) {
    keyListeners.delete(onKey)
    return false
  }
  if (!keyDownRegistered) {
    h.on('keydown', onKeyDown)
    keyDownRegistered = true
  }
  if (!ensureHookStarted()) {
    keyListeners.delete(onKey)
    return false
  }
  return true
}

export function stopGlobalKeys(onKey: (e: GlobalKeyEvent) => void): void {
  keyListeners.delete(onKey)
  maybeStopHook()
}