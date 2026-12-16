import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  keycodeToLabel,
  isModifierKeycode,
  formatKeyCombo,
  buildKeyEvent,
  keyDisplayWindows,
  visibleKeyWindow,
  buildKeypressAssLines,
  KEYPRESS_DUR
} from '../src/shared/key-display.ts'
import type { KeyPressEvent } from '../src/shared/types.ts'

test('keycodeToLabel maps known uiohook scancodes', () => {
  assert.equal(keycodeToLabel(30), 'A')
  assert.equal(keycodeToLabel(48), 'B')
  assert.equal(keycodeToLabel(57), 'Space')
  assert.equal(keycodeToLabel(28), 'Enter')
  assert.equal(keycodeToLabel(57419), '←')
  assert.equal(keycodeToLabel(99999), null)
})

test('isModifierKeycode recognises ctrl/alt/shift/meta scancodes', () => {
  for (const k of [29, 3613, 56, 3640, 42, 54, 3675, 3676]) {
    assert.ok(isModifierKeycode(k), `expected ${k} to be a modifier`)
  }
  assert.equal(isModifierKeycode(30), false)
})

test('formatKeyCombo joins modifiers then the key label', () => {
  assert.equal(formatKeyCombo('A', { ctrl: true, alt: false, shift: false, meta: false }), 'Ctrl+A')
  assert.equal(
    formatKeyCombo('S', { ctrl: true, alt: false, shift: true, meta: false }),
    'Ctrl+Shift+S'
  )
  assert.equal(formatKeyCombo('A', { ctrl: false, alt: false, shift: false, meta: true }), '⌘+A')
})

test('buildKeyEvent emits a plain key and tracks dedup state', () => {
  const r = buildKeyEvent({ keycode: 30, t: 0, ctrl: false, alt: false, shift: false, meta: false }, null)
  assert.deepEqual(r.event, { t: 0, label: 'A' })
  assert.deepEqual(r.state, { label: 'A', t: 0 })
})

test('buildKeyEvent suppresses the same key within 700ms but re-emits after 700ms of silence', () => {
  let last = null
  last = buildKeyEvent({ keycode: 30, t: 0, ctrl: false, alt: false, shift: false, meta: false }, last).state
  const dup = buildKeyEvent({ keycode: 30, t: 300, ctrl: false, alt: false, shift: false, meta: false }, last)
  assert.equal(dup.event, null)
  last = dup.state
  const stillSoon = buildKeyEvent({ keycode: 30, t: 999, ctrl: false, alt: false, shift: false, meta: false }, last)
  assert.equal(stillSoon.event, null)
  last = stillSoon.state
  const again = buildKeyEvent({ keycode: 30, t: 1700, ctrl: false, alt: false, shift: false, meta: false }, last)
  assert.deepEqual(again.event, { t: 1700, label: 'A' })
})

test('buildKeyEvent drops modifier-only presses and unknown keycodes', () => {
  const mod = buildKeyEvent({ keycode: 29, t: 0, ctrl: false, alt: false, shift: false, meta: false }, null)
  assert.equal(mod.event, null)
  const unk = buildKeyEvent({ keycode: 12345, t: 0, ctrl: false, alt: false, shift: false, meta: false }, null)
  assert.equal(unk.event, null)
})

test('buildKeyEvent formats modifier combos with the base key', () => {
  const r = buildKeyEvent({ keycode: 30, t: 0, ctrl: true, alt: false, shift: true, meta: false }, null)
  assert.deepEqual(r.event, { t: 0, label: 'Ctrl+Shift+A' })
})

test('keyDisplayWindows never lets two keys overlap: each ends at the next key', () => {
  const keys: KeyPressEvent[] = [
    { t: 0, label: 'A' },
    { t: 1000, label: 'B' },
    { t: 3000, label: 'C' }
  ]
  const w = keyDisplayWindows(keys)
  assert.equal(w.length, 3)
  assert.equal(w[0].start, 0)
  assert.equal(w[0].end, 1.0)
  assert.equal(w[1].start, 1.0)
  assert.equal(w[1].end, 2.5)
  assert.equal(w[2].start, 3.0)
  assert.equal(w[2].end, 3.0 + KEYPRESS_DUR)
  for (let i = 1; i < w.length; i++) {
    assert.ok(w[i].start >= w[i - 1].end, 'windows must not overlap')
  }
})

test('keyDisplayWindows gives an isolated key the full lifetime', () => {
  const w = keyDisplayWindows([{ t: 5000, label: 'X' }])
  assert.equal(w.length, 1)
  assert.equal(w[0].start, 5)
  assert.equal(w[0].end, 5 + KEYPRESS_DUR)
})

test('visibleKeyWindow returns the latest window containing t, else null', () => {
  const keys: KeyPressEvent[] = [
    { t: 0, label: 'A' },
    { t: 1000, label: 'B' },
    { t: 3000, label: 'C' }
  ]
  const w = keyDisplayWindows(keys)
  assert.equal(visibleKeyWindow(w, 0.5)?.label, 'A')
  assert.equal(visibleKeyWindow(w, 1.0)?.label, 'B')
  assert.equal(visibleKeyWindow(w, 2.0)?.label, 'B')
  assert.equal(visibleKeyWindow(w, 3.5)?.label, 'C')
  assert.equal(visibleKeyWindow(w, 99), null)
  assert.equal(visibleKeyWindow(w, -1), null)
})

test('buildKeypressAssLines emits valid ASS header + one dialogue per non-overlapping window', () => {
  const keys: KeyPressEvent[] = [
    { t: 0, label: 'A' },
    { t: 1000, label: 'B' },
    { t: 3000, label: 'Ctrl+Shift+A' }
  ]
  const lines = buildKeypressAssLines(keys, 1920, 1080)
  const joined = lines.join('\n')
  assert.ok(joined.includes('[Script Info]'))
  assert.ok(joined.includes('[Events]'))
  assert.ok(joined.includes('PlayResX: 1920'))
  assert.ok(joined.includes('PlayResY: 1080'))
  assert.ok(joined.includes('Style: Default,Arial,28'))
  const dialogues = lines.filter((l) => l.startsWith('Dialogue:'))
  assert.equal(dialogues.length, 3)
  for (const d of dialogues) {
    assert.ok(d.includes('\\an5'))
    assert.ok(d.includes('\\pos(960,'))
    assert.ok(d.includes('\\t('))
  }
  assert.ok(dialogues[2].includes('Ctrl+Shift+A'))
})

test('buildKeypressAssLines scales fontsize with canvas height', () => {
  const keys: KeyPressEvent[] = [{ t: 0, label: 'A' }]
  const hd = buildKeypressAssLines(keys, 1920, 1080).join('\n')
  const uh = buildKeypressAssLines(keys, 3840, 2160).join('\n')
  assert.ok(hd.includes('Arial,28,'))
  assert.ok(uh.includes('Arial,56,'))
})

test('buildKeypressAssLines escapes backslashes in labels', () => {
  const keys: KeyPressEvent[] = [{ t: 0, label: 'A\\B' }]
  const out = buildKeypressAssLines(keys, 1920, 1080).join('\n')
  assert.ok(out.includes('A\\\\B'))
})

test('buildKeypressAssLines with no keys still produces a parseable (empty events) ASS', () => {
  const lines = buildKeypressAssLines([], 1920, 1080)
  assert.ok(lines.join('\n').includes('[Events]'))
  assert.equal(lines.filter((l) => l.startsWith('Dialogue:')).length, 0)
})