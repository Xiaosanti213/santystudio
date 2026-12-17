import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assessWhisperSetup,
  isValidWhisperModel,
  modelDownloadUrl,
  modelFilename,
  modelMirrors,
  WHISPER_MODELS,
  type WhisperSetupFacts
} from '../src/shared/whisper-setup.ts'

function facts(over: Partial<WhisperSetupFacts> = {}): WhisperSetupFacts {
  return {
    platform: 'darwin',
    configuredBin: '',
    configuredBinExists: false,
    defaultBinOnPath: null,
    model: 'base',
    modelPath: '/Users/x/Library/Application Support/SantyStudio/models/ggml-base.bin',
    modelExists: false,
    modelSizeBytes: 0,
    hasBrew: true,
    ...over
  }
}

test('isValidWhisperModel accepts the known set and rejects unknowns', () => {
  for (const m of WHISPER_MODELS) assert.equal(isValidWhisperModel(m), true)
  assert.equal(isValidWhisperModel('large-v2'), false)
  assert.equal(isValidWhisperModel(''), false)
  assert.equal(isValidWhisperModel('BASE'), false)
})

test('modelFilename is ggml-<model>.bin', () => {
  assert.equal(modelFilename('base'), 'ggml-base.bin')
  assert.equal(modelFilename('large-v3'), 'ggml-large-v3.bin')
})

test('modelDownloadUrl builds a huggingface resolve URL and strips trailing slashes', () => {
  assert.equal(
    modelDownloadUrl('base', 'https://huggingface.co'),
    'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin'
  )
  assert.equal(
    modelDownloadUrl('small', 'https://hf-mirror.com/'),
    'https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-small.bin'
  )
})

test('modelMirrors returns primary then backup, de-duplicating when they match', () => {
  assert.deepEqual(modelMirrors(), ['https://huggingface.co', 'https://hf-mirror.com'])
  assert.deepEqual(modelMirrors('https://hf-mirror.com'), ['https://hf-mirror.com'])
  assert.deepEqual(modelMirrors('https://hf-mirror.com/'), ['https://hf-mirror.com'])
  assert.deepEqual(modelMirrors('https://example.com'), ['https://example.com', 'https://hf-mirror.com'])
})

test('assessWhisperSetup is ready only when both bin and model are present', () => {
  const ready = assessWhisperSetup(
    facts({ configuredBin: '/opt/homebrew/bin/whisper-cpp', configuredBinExists: true, modelExists: true })
  )
  assert.equal(ready.ready, true)
  assert.equal(ready.binReady, true)
  assert.equal(ready.modelReady, true)
  assert.equal(ready.binPath, '/opt/homebrew/bin/whisper-cpp')

  const noModel = assessWhisperSetup(facts({ configuredBin: '/x', configuredBinExists: true, modelExists: false }))
  assert.equal(noModel.ready, false)
  assert.equal(noModel.modelReady, false)

  const noBin = assessWhisperSetup(facts({ configuredBin: '/x', configuredBinExists: false, modelExists: true }))
  assert.equal(noBin.ready, false)
  assert.equal(noBin.binReady, false)
})

test('assessWhisperSetup treats a default-named binary on PATH as ready', () => {
  const r = assessWhisperSetup(facts({ configuredBin: '', defaultBinOnPath: '/usr/local/bin/whisper-cpp', modelExists: true }))
  assert.equal(r.binReady, true)
  assert.equal(r.binPath, '/usr/local/bin/whisper-cpp')
  assert.equal(r.ready, true)
})

test('assessWhisperSetup prefers the configured absolute path over the PATH lookup', () => {
  const r = assessWhisperSetup(
    facts({
      configuredBin: '/custom/whisper-cpp',
      configuredBinExists: true,
      defaultBinOnPath: '/usr/local/bin/whisper-cpp',
      modelExists: true
    })
  )
  assert.equal(r.binPath, '/custom/whisper-cpp')
})

test('assessWhisperSetup exposes canAutoInstallBin only on mac with brew', () => {
  assert.equal(assessWhisperSetup(facts({ platform: 'darwin', hasBrew: true })).canAutoInstallBin, true)
  assert.equal(assessWhisperSetup(facts({ platform: 'darwin', hasBrew: false })).canAutoInstallBin, false)
  assert.equal(assessWhisperSetup(facts({ platform: 'win32', hasBrew: false })).canAutoInstallBin, false)
})

test('assessWhisperSetup passes model size through', () => {
  const r = assessWhisperSetup(facts({ modelExists: true, modelSizeBytes: 142 * 1024 * 1024 }))
  assert.equal(r.modelSizeBytes, 142 * 1024 * 1024)
  assert.equal(r.model, 'base')
  assert.equal(r.modelPath, '/Users/x/Library/Application Support/SantyStudio/models/ggml-base.bin')
})