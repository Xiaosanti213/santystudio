import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'path'
import { resolveBrewFrom } from '../src/shared/brew-path.ts'

test('resolveBrewFrom skips missing absolute paths and env override wins', () => {
  const dir = mkdtempSync(join(tmpdir(), 'santy-brew-'))
  const fake = join(dir, 'brew')
  writeFileSync(fake, '#!/bin/sh\nexit 0\n')
  assert.equal(resolveBrewFrom(['/definitely/not/here/brew', fake, 'brew']), fake)
  assert.equal(resolveBrewFrom(['/definitely/not/here/brew']), null)
})

