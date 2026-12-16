import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sanitizeProjectName } from '../src/shared/project-name.ts'

test('sanitizeProjectName trims surrounding whitespace', () => {
  assert.equal(sanitizeProjectName('  hello  '), 'hello')
  assert.equal(sanitizeProjectName('\tname\n'), 'name')
})

test('sanitizeProjectName collapses internal whitespace runs to a single space', () => {
  assert.equal(sanitizeProjectName('a   b'), 'a b')
  assert.equal(sanitizeProjectName('a\t\tb'), 'a b')
})

test('sanitizeProjectName returns empty string for blank or non-string input', () => {
  assert.equal(sanitizeProjectName(''), '')
  assert.equal(sanitizeProjectName('   '), '')
  assert.equal(sanitizeProjectName(null), '')
  assert.equal(sanitizeProjectName(undefined), '')
  assert.equal(sanitizeProjectName(123), '')
})

test('sanitizeProjectName leaves a clean name untouched', () => {
  assert.equal(sanitizeProjectName('产品演示 v2'), '产品演示 v2')
})