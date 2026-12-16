import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hexToAssColor, buildSubtitleForceStyle } from '../src/shared/subtitle-style.ts'
import { defaultSubtitleStyle } from '../src/shared/defaults.ts'

test('hexToAssColor converts #RRGGBB to ASS &H00BBGGRR (BGR)', () => {
  assert.equal(hexToAssColor('#FFFFFF'), '&H00FFFFFF')
  assert.equal(hexToAssColor('#000000'), '&H00000000')
  assert.equal(hexToAssColor('#FF0000'), '&H000000FF')
  assert.equal(hexToAssColor('#00FF00'), '&H0000FF00')
  assert.equal(hexToAssColor('#0000FF'), '&H00FF0000')
})

test('hexToAssColor expands 3-digit hex shorthand', () => {
  assert.equal(hexToAssColor('#fff'), '&H00FFFFFF')
  assert.equal(hexToAssColor('#abc'), '&H00CCBBAA')
})

test('buildSubtitleForceStyle includes every style field with ASS ordering', () => {
  const style = { ...defaultSubtitleStyle(), color: '#FFD700', position: 'top' as const }
  const s = buildSubtitleForceStyle(style)
  assert.ok(s.includes('FontName=PingFang SC'))
  assert.ok(s.includes('FontSize=22'))
  assert.ok(s.includes('PrimaryColour=&H0000D7FF'))
  assert.ok(s.includes('OutlineColour=&H00000000'))
  assert.ok(s.includes('Outline=2'))
  assert.ok(s.includes('Bold=1'))
  assert.ok(s.includes('MarginV=40'))
  assert.ok(s.includes('Alignment=8'))
})

test('buildSubtitleForceStyle maps positions to ASS alignment codes', () => {
  const base = defaultSubtitleStyle()
  assert.ok(buildSubtitleForceStyle({ ...base, position: 'top' }).includes('Alignment=8'))
  assert.ok(buildSubtitleForceStyle({ ...base, position: 'center' }).includes('Alignment=5'))
  assert.ok(buildSubtitleForceStyle({ ...base, position: 'bottom' }).includes('Alignment=2'))
})

test('buildSubtitleForceStyle emits Bold=0 when not bold', () => {
  const s = buildSubtitleForceStyle({ ...defaultSubtitleStyle(), bold: false })
  assert.ok(s.includes('Bold=0'))
})