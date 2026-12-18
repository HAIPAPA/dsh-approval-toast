import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_CONFIG, SETTINGS, normalizeConfig } from '../lib/config.js'

test('config: defaults are derived from the single SETTINGS table', () => {
  assert.deepEqual(Object.keys(DEFAULT_CONFIG).sort(), Object.keys(SETTINGS).sort())
  for (const [key, field] of Object.entries(SETTINGS)) {
    assert.equal(DEFAULT_CONFIG[key], field.default, `${key} default is derived`)
    assert.equal(typeof field.normalize, 'function', `${key} has a normalizer`)
    assert.equal(typeof field.volatile, 'boolean', `${key} declares volatility`)
  }
})

test('config: missing or garbage input yields the defaults', () => {
  for (const input of [undefined, null, 42, 'nope', [], {}]) {
    const config = normalizeConfig(input)
    assert.deepEqual(config, DEFAULT_CONFIG)
  }
})

test('config: valid values pass through', () => {
  const config = normalizeConfig({
    approval: false,
    questions: false,
    jobs: false,
    turns: 'always',
    flash: false,
    timeoutMinutes: 3,
    locale: 'zh',
  })
  assert.deepEqual(config, {
    approval: false,
    questions: false,
    jobs: false,
    turns: 'always',
    flash: false,
    subagents: false,
    progress: true,
    timeoutMinutes: 3,
    locale: 'zh',
  })
})

test('config: question notifications are on by default and accept YAML spellings', () => {
  assert.equal(normalizeConfig({}).questions, true)
  assert.equal(normalizeConfig({ questions: 'off' }).questions, false)
  assert.equal(normalizeConfig({ questions: 0 }).questions, false)
  assert.equal(normalizeConfig({ questions: 'on' }).questions, true)
  assert.equal(normalizeConfig({ questions: 'junk' }).questions, true)
})

test('config: the taskbar flash is on by default and accepts YAML spellings', () => {
  assert.equal(normalizeConfig({}).flash, true)
  assert.equal(normalizeConfig({ flash: 'off' }).flash, false)
  assert.equal(normalizeConfig({ flash: 0 }).flash, false)
  assert.equal(normalizeConfig({ flash: 'junk' }).flash, true)
})

test('config: subagent notices are off by default and accept YAML spellings', () => {
  assert.equal(normalizeConfig({}).subagents, false)
  assert.equal(normalizeConfig({ subagents: true }).subagents, true)
  assert.equal(normalizeConfig({ subagents: 'on' }).subagents, true)
  assert.equal(normalizeConfig({ subagents: 'off' }).subagents, false)
})

test('config: booleans accept YAML/env spellings and reject junk', () => {
  assert.equal(normalizeConfig({ approval: 'false' }).approval, false)
  assert.equal(normalizeConfig({ approval: 'OFF' }).approval, false)
  assert.equal(normalizeConfig({ approval: 0 }).approval, false)
  assert.equal(normalizeConfig({ approval: 'yes' }).approval, true)
  assert.equal(normalizeConfig({ approval: 1 }).approval, true)
  assert.equal(normalizeConfig({ approval: 'maybe' }).approval, true)
  assert.equal(normalizeConfig({ jobs: 'nope' }).jobs, true)
})

test('config: turns only accepts the three documented modes', () => {
  assert.equal(normalizeConfig({ turns: ' ALWAYS ' }).turns, 'always')
  assert.equal(normalizeConfig({ turns: 'unfocused' }).turns, 'unfocused')
  assert.equal(normalizeConfig({ turns: 'off' }).turns, 'off')
  assert.equal(normalizeConfig({ turns: 'sometimes' }).turns, 'unfocused')
  assert.equal(normalizeConfig({ turns: true }).turns, 'unfocused')
})

test('config: timeoutMinutes is clamped and rejects non-positive values', () => {
  assert.equal(normalizeConfig({ timeoutMinutes: 0.5 }).timeoutMinutes, 0.5)
  assert.equal(normalizeConfig({ timeoutMinutes: '7' }).timeoutMinutes, 7)
  assert.equal(normalizeConfig({ timeoutMinutes: 0 }).timeoutMinutes, 10)
  assert.equal(normalizeConfig({ timeoutMinutes: -3 }).timeoutMinutes, 10)
  assert.equal(normalizeConfig({ timeoutMinutes: Number.NaN }).timeoutMinutes, 10)
  assert.equal(normalizeConfig({ timeoutMinutes: Number.POSITIVE_INFINITY }).timeoutMinutes, 10)
  assert.equal(normalizeConfig({ timeoutMinutes: 0.0001 }).timeoutMinutes, 0.05)
  assert.equal(normalizeConfig({ timeoutMinutes: 999999 }).timeoutMinutes, 1440)
})

test('config: locale normalizes tags but falls back on unknown values', () => {
  assert.equal(normalizeConfig({ locale: 'auto' }).locale, 'auto')
  assert.equal(normalizeConfig({ locale: 'ZH-cn' }).locale, 'zh')
  assert.equal(normalizeConfig({ locale: 'en-US' }).locale, 'en')
  assert.equal(normalizeConfig({ locale: 'fr' }).locale, 'auto')
  assert.equal(normalizeConfig({ locale: 7 }).locale, 'auto')
})

test('config: unknown keys are ignored and the result is a fresh object', () => {
  const source = { approval: true, custom: 'value' }
  const config = normalizeConfig(source)
  assert.equal('custom' in config, false)
  config.approval = false
  assert.equal(source.approval, true)
})