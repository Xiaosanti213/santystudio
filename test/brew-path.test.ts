import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'path'
import { resolveBrewFrom, resolveBrewPath } from '../src/shared/brew-path.ts'

test('resolveBrewFrom skips missing absolute paths and env override wins', () => {
  const dir = mkdtempSync(join(tmpdir(), 'santy-brew-'))
  const fake = join(dir, 'brew')
  writeFileSync(fake, '#!/bin/sh\nexit 0\n')
  assert.equal(resolveBrewFrom(['/definitely/not/here/brew', fake, 'brew']), fake)
  assert.equal(resolveBrewFrom(['/definitely/not/here/brew']), null)
})

test('resolveBrewPath returns an absolute brew binary on this mac', () => {
  const b = resolveBrewPath()
  assert.ok(b, 'Homebrew 应能被探测到')
  if (b !== 'brew') assert.ok(b.startsWith('/'), 'GUI 进程 PATH 无 brew，必须返回绝对路径')
})
