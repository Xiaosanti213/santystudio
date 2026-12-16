// Cursor spotlight — a soft, gently breathing glow that follows the cursor to
// draw the viewer's eye (a Screen Studio signature effect). Implemented as a
// stack of concentric circles with a Gaussian alpha falloff so the SAME pure
// function drives both the Canvas preview and the burned-in ASS export → the
// glow is pixel-identical in preview and export (WYSIWYG).

import { sampleCursorAt } from './cursor'
import type { MousePoint } from './types'

export interface SpotlightOpts {
  // Base radius as a fraction of the canvas min dimension, so the glow scales
  // identically at any export resolution (preview and export each multiply by
  // their own min(W,H)).
  radius: number
  // Number of concentric circles that build the soft falloff; more = smoother.
  rings: number
  // Peak alpha of the innermost ring, 0..1.
  baseAlpha: number
  // Breathing speed in Hz.
  speed: number
  // Breathing amplitude as a fraction of the radius, 0..1.
  amount: number
}

export const DEFAULT_SPOTLIGHT: SpotlightOpts = {
  radius: 0.05,
  rings: 14,
  baseAlpha: 0.45,
  speed: 1.5,
  amount: 0.12
}

export interface SpotlightRing {
  r: number
  alpha: number
}

// Pure function: given time `t` (seconds on the edited timeline), returns the
// ring stack ordered outer→inner so renderers draw the faint outer rings first
// and the bright core on top. Radii are fractions of the canvas min dimension;
// both renderers multiply by their own min(W,H) → identical on-screen size.
export function spotlightRings(t: number, opts: Partial<SpotlightOpts> = {}): SpotlightRing[] {
  const o = { ...DEFAULT_SPOTLIGHT, ...opts }
  const pulse = 1 + o.amount * Math.sin(2 * Math.PI * o.speed * t)
  const base = o.radius * pulse
  const n = Math.max(1, Math.floor(o.rings))
  const rings: SpotlightRing[] = []
  const sigma = 0.42
  for (let i = 0; i < n; i++) {
    // f runs 1 → 0 across the loop, so the first emitted ring is the outer
    // (faintest) one and the last is the inner (brightest) core.
    const f = n === 1 ? 0 : 1 - i / (n - 1)
    const alpha = o.baseAlpha * Math.exp(-(f * f) / (2 * sigma * sigma))
    rings.push({ r: base * (0.15 + 0.85 * f), alpha })
  }
  return rings
}

export interface Spotlight {
  x: number
  y: number
  rings: SpotlightRing[]
}

// The glow is pinned to the same smoothed cursor sample the drawn cursor uses,
// so it always sits exactly on the cursor. Returns null when the cursor is
// hidden (no recent mouse sample), matching the custom-cursor hide behavior.
export function spotlightAt(
  mouse: MousePoint[],
  t: number,
  opts: Partial<SpotlightOpts> = {},
  smoothing = 0.06,
  maxAge = 2
): Spotlight | null {
  const s = sampleCursorAt(mouse, t, smoothing, maxAge)
  if (!s) return null
  return { x: s.x, y: s.y, rings: spotlightRings(t, opts) }
}