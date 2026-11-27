import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply, TEST_HOOKS } from '../index.js'
import { createFocusProbe, koffiCandidates } from '../lib/foreground.js'
import { tempLogPath } from './helpers.js'

test('foreground: koffi is looked up next to the unpacked runtime first', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-fg-test-'))
  const resources = join(root, 'resources')
  const koffi = join(resources, 'app.asar.unpacked', 'dsh', 'node_modules', 'koffi')
  mkdirSync(koffi, { recursive: true })
  const candidates = koffiCandidates({
    resourcesPath: resources,
    execPath: join(root, 'DeepSeek Harness.exe'),
    env: {},
  })
  assert.equal(candidates[0], koffi)
})

test('foreground: executable ancestors are searched for the runtime layout', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-fg-test-'))
  const koffi = join(root, 'app.asar.unpacked', 'dsh', 'node_modules', 'koffi')
  mkdirSync(koffi, { recursive: true })
  const candidates = koffiCandidates({
    resourcesPath: join(root, 'does-not-exist'),
    execPath: join(root, 'bin', 'DeepSeek Harness.exe'),
    env: {},
  })
  assert.ok(candidates.includes(koffi))
})

test('foreground: DSH_INSTALL_DIR is used outside Electron', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-fg-test-'))
  const koffi = join(root, 'resources', 'app.asar.unpacked', 'dsh', 'node_modules', 'koffi')
  mkdirSync(koffi, { recursive: true })
  const candidates = koffiCandidates({
    resourcesPath: '',
    execPath: '',
    env: { DSH_INSTALL_DIR: join(root, 'resources', 'app.asar', 'dsh') },
  })
  assert.ok(candidates.includes(koffi))
})

test('foreground: an unloadable koffi degrades to null instead of throwing', () => {
  const probe = createFocusProbe({
    resourcesPath: join(tmpdir(), 'dsh-no-such-runtime'),
    execPath: '',
    env: {},
  })
  assert.equal(probe, null)
})

test('apply never throws, even with a broken context or garbage config', () => {
  const hooks = { logPath: tempLogPath() }
  assert.doesNotThrow(() => apply(undefined, undefined))
  assert.doesNotThrow(() => apply({}, { approval: 'junk', turns: 42, [TEST_HOOKS]: hooks }))
  const throwing = {
    logger() {
      throw new Error('logger is gone')
    },
    on() {
      throw new Error('events are gone')
    },
    inject() {},
    effect() {},
  }
  assert.doesNotThrow(() => apply(throwing, { [TEST_HOOKS]: hooks }))
})