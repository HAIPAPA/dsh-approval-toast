import assert from 'node:assert/strict'
import test from 'node:test'

import { discoverAumid, FALLBACK_AUMID, parseStartApps } from '../lib/aumid.js'

test('aumid: parseStartApps prefers the DeepSeek Harness shortcut', () => {
  const output = [
    'Calculator|Microsoft.WindowsCalculator_8wekyb3d8bbwe!App',
    'DeepSeek Harness|com.deepseek.dsh',
    'Harness tools|com.example.harness',
    'Uninstall DeepSeek Harness|com.deepseek.uninstall',
  ].join('\r\n')
  assert.equal(parseStartApps(output), 'com.deepseek.dsh')
})

test('aumid: parseStartApps degrades gracefully', () => {
  assert.equal(parseStartApps(''), null)
  assert.equal(parseStartApps('no separator here'), null)
  assert.equal(parseStartApps('Other app|com.other.app'), null)
  // Names containing Chinese text still match on the ASCII keywords.
  assert.equal(parseStartApps('深度求索 Harness|com.deepseek.dsh'), 'com.deepseek.dsh')
  // AppIDs with unexpected characters are rejected instead of passed on.
  assert.equal(parseStartApps('DeepSeek Harness|bad app id'), null)
})

test('aumid: the fallback constant matches the installed shortcut', () => {
  assert.equal(FALLBACK_AUMID, 'com.deepseek.dsh')
})

test('aumid: discovery reports failure without throwing', async () => {
  const failed = await discoverAumid({ run: async () => ({ ok: false, error: new Error('no powershell') }) })
  assert.equal(failed, null)
  const thrown = await discoverAumid({
    run: async () => {
      throw new Error('boom')
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  })
  assert.equal(thrown, null)
})

test('aumid: discovery returns the parsed AppID', async () => {
  const appId = await discoverAumid({
    run: async () => ({ ok: true, stdout: 'DeepSeek Harness|com.deepseek.dsh\r\n' }),
  })
  assert.equal(appId, 'com.deepseek.dsh')
})