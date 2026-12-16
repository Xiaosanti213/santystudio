import type { SubtitleStyle } from './types'

export function hexToAssColor(hex: string): string {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  const r = full.slice(0, 2)
  const g = full.slice(2, 4)
  const b = full.slice(4, 6)
  return `&H00${b}${g}${r}`.toUpperCase()
}

export function buildSubtitleForceStyle(style: SubtitleStyle): string {
  const alignment = style.position === 'top' ? 8 : style.position === 'center' ? 5 : 2
  return [
    `FontName=${style.fontFamily}`,
    `FontSize=${style.fontSize}`,
    `PrimaryColour=${hexToAssColor(style.color)}`,
    `OutlineColour=${hexToAssColor(style.outlineColor)}`,
    `BorderStyle=1`,
    `Outline=${style.outlineWidth}`,
    `Shadow=0`,
    `Bold=${style.bold ? 1 : 0}`,
    `MarginV=${style.marginV}`,
    `Alignment=${alignment}`
  ].join(',')
}