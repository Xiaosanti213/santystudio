import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildWizardReport,
  findBlackHoleDevice,
  formatBytes,
  isBlackHoleDevice,
  type AudioProbeResult
} from '../src/shared/audio-check.ts'

const GB = 1024 * 1024 * 1024

function baseProbe(over: Partial<AudioProbeResult> = {}): AudioProbeResult {
  return {
    platform: 'darwin',
    micPermission: 'granted',
    cameraPermission: 'granted',
    screenPermission: 'granted',
    blackholeInstalled: true,
    brewAvailable: true,
    diskFreeBytes: 100 * GB,
    ...over
  }
}

function report(over: Partial<AudioProbeResult> = {}, extra = {}) {
  return buildWizardReport({
    probe: baseProbe(over),
    hasBlackHoleDevice: true,
    systemAudioOn: false,
    cameraOn: false,
    micLevel: -1,
    systemLevel: -1,
    ...extra
  })
}

test('isBlackHoleDevice matches label and deviceId case-insensitively', () => {
  assert.equal(isBlackHoleDevice({ label: 'BlackHole 2ch' }), true)
  assert.equal(isBlackHoleDevice({ label: '麦克风', deviceId: 'blackhole' }), true)
  assert.equal(isBlackHoleDevice({ label: 'MacBook Pro 麦克风' }), false)
  assert.equal(findBlackHoleDevice([{ label: 'A' }, { label: 'BlackHole' }])?.label, 'BlackHole')
  assert.equal(findBlackHoleDevice([{ label: 'A' }]), undefined)
})

test('formatBytes scales units and stays safe on bad input', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(1023), '1023 B')
  assert.equal(formatBytes(1024), '1.0 KB')
  assert.equal(formatBytes(3 * GB), '3.0 GB')
  assert.equal(formatBytes(20 * GB), '20 GB')
  assert.equal(formatBytes(-5), '未知')
  assert.equal(formatBytes(NaN), '未知')
})

test('fully-ready Mac probe has no warn/error rows and all readiness flags true', () => {
  const r = report()
  assert.equal(r.rows.some((x) => x.level === 'warn' || x.level === 'error'), false)
  assert.equal(r.micReady, true)
  assert.equal(r.cameraReady, true)
  assert.equal(r.systemReady, true)
  assert.equal(r.diskReady, true)
})

test('denied mic permission blocks recording and surfaces fix copy', () => {
  const r = report({ micPermission: 'denied' })
  const mic = r.rows.find((x) => x.key === 'mic')!
  assert.equal(mic.level, 'error')
  assert.equal(r.micReady, false)
  assert.ok(r.tips.some((t) => t.includes('麦克风')))
})

test('unknown mic permission (never prompted) is a warn, not a hard block', () => {
  const r = report({ micPermission: 'unknown' })
  assert.equal(r.rows.find((x) => x.key === 'mic')!.level, 'warn')
  assert.equal(r.micReady, true)
})

test('denied screen permission on mac includes the restart reminder', () => {
  const r = report({ screenPermission: 'denied' })
  assert.equal(r.rows.find((x) => x.key === 'screen')!.level, 'error')
  assert.ok(r.tips.some((t) => t.includes('重启')))
})

test('screen permission is informational on non-mac platforms', () => {
  const r = report({ platform: 'win32', screenPermission: 'not-applicable' })
  assert.equal(r.rows.find((x) => x.key === 'screen')!.level, 'info')
})

test('camera row only appears when camera is on; denied camera blocks', () => {
  const off = report({ cameraPermission: 'denied' }, { cameraOn: false })
  assert.equal(off.rows.some((x) => x.key === 'camera'), false)
  assert.equal(off.cameraReady, true)

  const on = report({ cameraPermission: 'denied' }, { cameraOn: true })
  assert.equal(on.rows.find((x) => x.key === 'camera')!.level, 'error')
  assert.equal(on.cameraReady, false)
  assert.ok(on.tips.some((t) => t.includes('摄像头')))
})

test('system audio on mac without BlackHole blocks; with device present it is ready', () => {
  const missing = report({ blackholeInstalled: false }, { systemAudioOn: true, hasBlackHoleDevice: false })
  assert.equal(missing.systemReady, false)
  assert.ok(missing.rows.some((x) => x.key === 'blackhole' && x.level !== 'ok'))

  const ready = report(
    { blackholeInstalled: true },
    { systemAudioOn: true, hasBlackHoleDevice: true }
  )
  assert.equal(ready.systemReady, true)
  assert.equal(ready.rows.find((x) => x.key === 'blackhole')!.level, 'ok')
})

test('disk space thresholds: <1GB blocks, <5GB warns, plenty is ok', () => {
  const full = report({ diskFreeBytes: 0.5 * GB })
  assert.equal(full.rows.find((x) => x.key === 'disk')!.level, 'error')
  assert.equal(full.diskReady, false)
  assert.ok(full.tips.some((t) => t.includes('磁盘')))

  const tight = report({ diskFreeBytes: 3 * GB })
  assert.equal(tight.rows.find((x) => x.key === 'disk')!.level, 'warn')
  assert.equal(tight.diskReady, true)

  const lots = report({ diskFreeBytes: 200 * GB })
  assert.equal(lots.rows.find((x) => x.key === 'disk')!.level, 'ok')
  assert.equal(lots.diskReady, true)
})

test('null disk free is informational and never blocks', () => {
  const r = report({ diskFreeBytes: null })
  assert.equal(r.rows.find((x) => x.key === 'disk')!.level, 'info')
  assert.equal(r.diskReady, true)
})