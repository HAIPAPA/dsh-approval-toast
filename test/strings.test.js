import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildTurnMeta,
  describeApproval,
  formatDuration,
  getStrings,
  jobStatusLabel,
  resolveLocale,
  turnTitle,
} from '../lib/strings.js'

function fakeIntl(locale) {
  return {
    DateTimeFormat: () => ({
      resolvedOptions: () => ({ locale }),
    }),
  }
}

test('strings: explicit locale wins over the runtime locale', () => {
  assert.equal(resolveLocale('zh', fakeIntl('en-US')), 'zh')
  assert.equal(resolveLocale('en', fakeIntl('zh-CN')), 'en')
})

test('strings: auto follows Intl and falls back to English', () => {
  assert.equal(resolveLocale('auto', fakeIntl('zh-CN')), 'zh')
  assert.equal(resolveLocale('auto', fakeIntl('zh-Hant-TW')), 'zh')
  assert.equal(resolveLocale('auto', fakeIntl('en-GB')), 'en')
  assert.equal(resolveLocale('auto', fakeIntl('fr-FR')), 'en')
  assert.equal(resolveLocale('auto', { DateTimeFormat: () => { throw new Error('boom') } }), 'en')
  assert.ok(['zh', 'en'].includes(resolveLocale(undefined)))
})

test('strings: the two copy tables carry the localized labels', () => {
  assert.equal(getStrings('zh').allowOnce, '允许一次')
  assert.equal(getStrings('zh').deny, '拒绝')
  assert.equal(getStrings('en').allowOnce, 'Allow once')
  assert.equal(getStrings('en').deny, 'Deny')
  assert.match(getStrings('zh').approvalTitle('Bash'), /审批请求/)
  assert.match(getStrings('en').approvalTitle('Bash'), /Approval request/)
  assert.equal(getStrings('zh').jobTitle, '后台任务完成')
  assert.equal(getStrings('en').jobTitle, 'Background job finished')
})

test('strings: durations are rendered per locale', () => {
  assert.equal(formatDuration(800, 'en'), '1s')
  assert.equal(formatDuration(5000, 'en'), '5s')
  assert.equal(formatDuration(83_000, 'en'), '1m 23s')
  assert.equal(formatDuration(120_000, 'en'), '2m')
  assert.equal(formatDuration(5000, 'zh'), '5 秒')
  assert.equal(formatDuration(83_000, 'zh'), '1 分 23 秒')
  assert.equal(formatDuration(Number.NaN, 'en'), '1s')
})

test('strings: approval text prefers the configured language', () => {
  const request = { displayReason: { zh: '运行命令', en: 'Run a command' } }
  assert.equal(describeApproval(request, 'zh'), '运行命令')
  assert.equal(describeApproval(request, 'en'), 'Run a command')
  assert.equal(describeApproval({ reason: 'raw reason' }, 'en'), 'raw reason')
  assert.equal(describeApproval({}, 'zh'), getStrings('zh').approvalFallback)
  assert.equal(describeApproval({ displayReason: { en: 'only english' } }, 'zh'), 'only english')
})

test('strings: turn title and job status cover known and unknown values', () => {
  assert.equal(turnTitle('completed', 'zh'), '任务已完成')
  assert.equal(turnTitle('error', 'en'), 'Turn failed')
  assert.equal(turnTitle('something-new', 'en'), getStrings('en').turnFallbackTitle)
  assert.equal(jobStatusLabel('completed', 'en'), 'Completed')
  assert.equal(jobStatusLabel('killed', 'zh'), '已取消')
  assert.equal(jobStatusLabel('odd', 'en'), 'odd')
})

test('strings: turn metadata joins title, turn, duration and workspace', () => {
  assert.equal(
    buildTurnMeta('en', { title: 'Refactor', turn: 2, durationMs: 5000, workspace: 'repo' }),
    'Refactor · turn 2 · 5s · repo',
  )
  assert.equal(
    buildTurnMeta('zh', { title: '重构', turn: 3, durationMs: 65_000, workspace: '仓库' }),
    '重构 · 第 3 轮 · 耗时 1 分 5 秒 · 仓库',
  )
  // Missing pieces simply disappear; sub-second turns omit the duration.
  assert.equal(buildTurnMeta('en', { turn: 1, durationMs: 400 }), 'turn 1')
  assert.equal(buildTurnMeta('en', {}), '')
  assert.equal(buildTurnMeta('en', { title: '  ', workspace: '' }), '')
})