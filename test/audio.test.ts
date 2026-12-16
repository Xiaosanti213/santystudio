import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildAudioFilterChain, computeDuckGain } from '../src/shared/audio.ts'

test('buildAudioFilterChain with nothing enabled returns an empty alias line to the output label', () => {
  const lines = buildAudioFilterChain('rawa', 'aud', {})
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes('[rawa]anull[aud]'), lines.join('\n'))
})

test('buildAudioFilterChain with denoise only emits afftdn then an anull alias', () => {
  const lines = buildAudioFilterChain('rawa', 'aud', { denoise: true })
  const joined = lines.join('\n')
  assert.ok(joined.includes('afftdn'), joined)
  assert.ok(!joined.includes('loudnorm'), joined)
  // final label must be [aud]
  assert.ok(/\[aud\];?$/.test(lines[lines.length - 1]), lines[lines.length - 1])
})

test('buildAudioFilterChain with normalize only emits loudnorm directly to the output label', () => {
  const lines = buildAudioFilterChain('rawa', 'aud', { normalize: true })
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes('loudnorm=I=-16:TP=-1.5:LRA=11'), lines[0])
  assert.ok(lines[0].includes('[aud]'), lines[0])
})

test('buildAudioFilterChain with both chains denoise before loudnorm', () => {
  const lines = buildAudioFilterChain('rawa', 'aud', { denoise: true, normalize: true })
  assert.equal(lines.length, 2)
  assert.ok(lines[0].includes('afftdn'), lines[0])
  assert.ok(lines[1].includes('loudnorm'), lines[1])
  // loudnorm consumes the denoise intermediate and emits [aud]
  const dnLabel = lines[0].match(/\[([a-z_]+)\];?$/)?.[1]
  assert.ok(dnLabel, lines[0])
  assert.ok(lines[1].includes(`[${dnLabel}]`), lines[1])
  assert.ok(lines[1].includes('[aud]'), lines[1])
  assert.ok(!lines.join('\n').includes('anull'), 'no alias needed when both filters run')
})

test('buildAudioFilterChain preserves the requested input/output labels', () => {
  const lines = buildAudioFilterChain('in', 'out', { denoise: true, normalize: true })
  assert.ok(lines[0].startsWith('[in]'), lines[0])
  assert.ok(lines[lines.length - 1].includes('[out]'), lines[lines.length - 1])
})

test('computeDuckGain stays at base when the voice is below threshold', () => {
  assert.equal(computeDuckGain(0, 0.8), 0.8)
  assert.equal(computeDuckGain(0.01, 0.8), 0.8)
})

test('computeDuckGain fully ducks to base*floor well above the knee', () => {
  // threshold 0.02, knee at 0.08; a loud voice must reach the floor.
  assert.equal(computeDuckGain(1, 0.8), 0.8 * 0.2)
  assert.equal(computeDuckGain(0.5, 0.5), 0.5 * 0.2)
})

test('computeDuckGain interpolates linearly across the soft knee', () => {
  // At the midpoint between threshold (0.02) and knee (0.08) the gain should
  // be the average of base and base*floor.
  const base = 0.8
  const mid = computeDuckGain(0.05, base)
  const expected = base * (1 + (0.2 - 1) * 0.5)
  assert.ok(Math.abs(mid - expected) < 1e-9, `${mid} vs ${expected}`)
})

test('computeDuckGain honors a custom floor and threshold', () => {
  // floor 0 means music mutes entirely when ducking; threshold 0.1 means quiet
  // voices (0.05) do not trigger it at all.
  assert.equal(computeDuckGain(0.05, 1, 0, 0.1), 1)
  assert.equal(computeDuckGain(0.5, 1, 0, 0.1), 0)
})