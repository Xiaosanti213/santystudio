import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  acceleratorLabel,
  DEFAULT_HOTKEYS,
  eventToAccelerator,
  hasHotkeyConflict,
  normalizeAccelerator,
  validateAccelerator
} from '../src/shared/hotkeys.ts'

test('default hotkeys are present and non-empty', () => {
  assert.ok(DEFAULT_HOTKEYS['toggle-record'].length > 0)
  assert.ok(DEFAULT_HOTKEYS['pause-record'].length > 0)
  assert.notEqual(DEFAULT_HOTKEYS['toggle-record'], DEFAULT_HOTKEYS['pause-record'])
})

test('normalizeAccelerator lowercases and reorders modifiers into canonical spelling', () => {
  assert.equal(normalizeAccelerator('ctrl+shift+r'), 'CommandOrControl+Shift+R')
  assert.equal(normalizeAccelerator('SHIFT+ALT+a'), 'Alt+Shift+A')
  assert.equal(normalizeAccelerator('  cmd + R  '), 'CommandOrControl+R')
  assert.equal(normalizeAccelerator('Control+Shift+S'), 'CommandOrControl+Shift+S')
})

test('normalizeAccelerator deduplicates modifiers and keeps a single primary key', () => {
  assert.equal(normalizeAccelerator('ctrl+ctrl+shift+shift+f5'), 'CommandOrControl+Shift+F5')
  assert.equal(normalizeAccelerator('alt+alt+alt+x'), 'Alt+X')
})

test('normalizeAccelerator returns empty string for empty or modifier-only input', () => {
  assert.equal(normalizeAccelerator(''), '')
  assert.equal(normalizeAccelerator('   '), '')
  assert.equal(normalizeAccelerator('ctrl+shift'), '')
})

test('normalizeAccelerator canonicalizes space and arrow keys', () => {
  assert.equal(normalizeAccelerator('ctrl+ '), 'CommandOrControl+Space')
  assert.equal(normalizeAccelerator('shift+arrowup'), 'Shift+Up')
})

test('validateAccelerator accepts well-formed accelerators', () => {
  assert.equal(validateAccelerator('CommandOrControl+Shift+R').ok, true)
  assert.equal(validateAccelerator('alt+f12').ok, true)
})

test('validateAccelerator rejects single keys and unknown keys', () => {
  assert.equal(validateAccelerator('R').ok, false)
  assert.deepEqual(validateAccelerator('R'), { ok: false, reason: '至少需要一个修饰键（Ctrl/Alt/Shift）' })
  assert.equal(validateAccelerator('ctrl+§').ok, false)
})

test('hasHotkeyConflict detects duplicate bindings', () => {
  assert.equal(
    hasHotkeyConflict({ 'toggle-record': 'ctrl+shift+r', 'pause-record': 'ctrl+shift+s' }),
    false
  )
  assert.equal(
    hasHotkeyConflict({ 'toggle-record': 'ctrl+shift+r', 'pause-record': 'CommandOrControl+Shift+R' }),
    true
  )
})

const ev = (p: Partial<{ key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }>) => ({
  key: '',
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...p
})

test('eventToAccelerator maps Ctrl/Meta to CommandOrControl and extracts the primary key', () => {
  assert.equal(eventToAccelerator(ev({ key: 'r', ctrlKey: true, shiftKey: true })), 'CommandOrControl+Shift+R')
  assert.equal(eventToAccelerator(ev({ key: 'S', metaKey: true })), 'CommandOrControl+S')
  assert.equal(eventToAccelerator(ev({ key: 'F5', altKey: true })), 'Alt+F5')
})

test('eventToAccelerator ignores pure modifier presses and unsupported keys', () => {
  assert.equal(eventToAccelerator(ev({ key: 'Shift', shiftKey: true })), '')
  assert.equal(eventToAccelerator(ev({ key: '§', ctrlKey: true })), '')
})

test('acceleratorLabel renders platform-native notation', () => {
  assert.equal(acceleratorLabel('CommandOrControl+Shift+R', 'darwin'), '⌘⇧R')
  assert.equal(acceleratorLabel('CommandOrControl+Shift+R', 'win32'), 'Ctrl+Shift+R')
  assert.equal(acceleratorLabel('Alt+S', 'darwin'), '⌥S')
  assert.equal(acceleratorLabel('', 'win32'), '未设置')
})