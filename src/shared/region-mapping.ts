// Mapping between a crop rectangle in real source coordinates and its
// representation as pixels inside the on-screen region-selection preview.
// Pure and dependency-free so the round-trip arithmetic is unit-testable; the
// renderer UI is responsible for rendering the preview at the source's aspect
// ratio so the x and y scale factors are equal.

import type { SourceBounds } from './types'

export interface Crop {
  x: number
  y: number
  w: number
  h: number
}

export interface Size {
  w: number
  h: number
}

// Minimum selectable dimension, matching the recorder's guard against
// vanishingly small crops.
export const MIN_CROP = 16

export function scaleFactor(bounds: SourceBounds, display: Size): number {
  return bounds.w > 0 ? display.w / bounds.w : 1
}

export function cropToDisplay(crop: Crop, bounds: SourceBounds, display: Size): Crop {
  const s = scaleFactor(bounds, display)
  return { x: crop.x * s, y: crop.y * s, w: crop.w * s, h: crop.h * s }
}

export function displayToCrop(rect: Crop, bounds: SourceBounds, display: Size): Crop {
  const s = scaleFactor(bounds, display) || 1
  return clampCrop(
    {
      x: rect.x / s,
      y: rect.y / s,
      w: rect.w / s,
      h: rect.h / s
    },
    bounds
  )
}

export function clampCrop(crop: Crop, bounds: SourceBounds): Crop {
  const w = Math.max(MIN_CROP, Math.min(Math.round(crop.w), bounds.w))
  const h = Math.max(MIN_CROP, Math.min(Math.round(crop.h), bounds.h))
  const x = Math.max(0, Math.min(Math.round(crop.x), bounds.w - w))
  const y = Math.max(0, Math.min(Math.round(crop.y), bounds.h - h))
  return { x, y, w, h }
}

// Normalize a rectangle drawn from an arbitrary anchor (start) to a current
// point into a top-left + positive-size rectangle, in display pixels.
export function normalizeRect(start: Crop, current: { x: number; y: number }): Crop {
  const x = Math.min(start.x, current.x)
  const y = Math.min(start.y, current.y)
  const w = Math.abs(current.x - start.x)
  const h = Math.abs(current.y - start.y)
  return { x, y, w, h }
}