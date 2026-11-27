import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { apply, TEST_HOOKS } from '../index.js'
import { fakeContext, loopbackUrls, recordHooks, tempLogPath, waitFor, withTimeout } from './helpers.js'

/** Boot the bridge with recording hooks and wait until the loopback server listens. */
async function startBridge({ foreground = false, show, config = {}, hooks = {} } = {}) {
  const ctx = fakeContext()
  const recorder = recordHooks({ logPath: tempLogPath(), foreground, show })
  apply(ctx, {
    locale: 'en',
    timeoutMinutes: 10,
    ...config,
    [TEST_HOOKS]: { ...recorder.hooks, ...hooks },
  })
  await waitFor(() => recorder.listening.length === 1)
  const handler = ctx.handlers('approval/request')[0]?.handler
  assert.equal(typeof handler, 'function', 'approval handler must be registered')
  return { ctx, ...recorder, logPath: recorder.hooks.logPath, handler }
}

test('approval: a focused window is left to the in-app card', async (t) => {
  const { ctx, shown, handler } = await startBridge({ foreground: true })
  t.after(() => ctx.dispose())
  let nextCalls = 0
  const result = await withTimeout(handler({ toolName: 'Bash' }, () => {
    nextCalls += 1
  }))
  assert.equal(result, undefined)
  assert.equal(nextCalls, 1)
  assert.equal(shown.length, 0)
})

test('approval: toast failure hands the request back to the card', async (t) => {
  const { ctx, shown, handler } = await startBridge({ show: async () => false })
  t.after(() => ctx.dispose())
  let nextCalls = 0
  const result = await withTimeout(handler({ toolName: 'Bash' }, () => {
    nextCalls += 1
  }))
  assert.equal(result, undefined)
  assert.equal(nextCalls, 1)
  assert.equal(shown.length, 1)
})

test('approval: Allow once answers allowed-once from the toast button', async (t) => {
  const { ctx, shown, dismissed, handler, logPath } = await startBridge()
  t.after(() => ctx.dispose())
  let nextCalls = 0
  const decision = handler({
    toolName: 'Bash',
    displayReason: { en: 'Run a command', zh: '运行命令' },
  }, () => {
    nextCalls += 1
  })
  await waitFor(() => shown.length === 1)
  const xml = shown[0].xml
  assert.match(xml, /Approval request · Bash/)
  assert.match(xml, /Run a command/)
  assert.match(xml, /Allow once/)
  assert.match(xml, /Deny/)
  assert.match(xml, /activationType="protocol"/)

  const urls = loopbackUrls(xml)
  const token = new URL(urls.allow).searchParams.get('t')
  assert.equal(typeof token, 'string')
  assert.ok(token.length >= 32)
  assert.ok(xml.includes(token), 'the loopback token is required in the toast URL')
  // ...but it must never be written to the log.
  const logText = readFileSync(logPath, 'utf8')
  assert.equal(logText.includes(token), false)

  const response = await fetch(urls.allow)
  assert.equal(response.status, 200)
  assert.equal(await withTimeout(decision), 'allowed-once')
  assert.equal(nextCalls, 0)
  await waitFor(() => dismissed.includes(shown[0].tag))
})

test('approval: Deny answers rejected', async (t) => {
  const { ctx, shown, handler } = await startBridge()
  t.after(() => ctx.dispose())
  let nextCalls = 0
  const decision = handler({ toolName: 'Write' }, () => {
    nextCalls += 1
  })
  await waitFor(() => shown.length === 1)
  const urls = loopbackUrls(shown[0].xml)
  const response = await fetch(urls.deny)
  assert.equal(response.status, 200)
  assert.equal(await withTimeout(decision), 'rejected')
  assert.equal(nextCalls, 0)
})

test('approval: an invalid token cannot answer the request', async (t) => {
  const { ctx, shown, handler } = await startBridge()
  t.after(() => ctx.dispose())
  const decision = handler({ toolName: 'Bash' }, () => {})
  await waitFor(() => shown.length === 1)
  const urls = loopbackUrls(shown[0].xml)
  const parsed = new URL(urls.allow)
  const forged = `http://127.0.0.1:${parsed.port}/allow?t=deadbeef&i=${parsed.searchParams.get('i')}`
  const denied = await fetch(forged)
  assert.equal(denied.status, 403)
  // The request survived the forged attempt and still settles normally.
  const accepted = await fetch(urls.allow)
  assert.equal(accepted.status, 200)
  assert.equal(await withTimeout(decision), 'allowed-once')
})

test('approval: returning to the foreground hands the request back', async (t) => {
  const { ctx, shown, dismissed, handler } = await startBridge()
  t.after(() => ctx.dispose())
  let nextCalls = 0
  const decision = handler({ toolName: 'Bash' }, () => {
    nextCalls += 1
  })
  await waitFor(() => shown.length === 1)
  const urls = loopbackUrls(shown[0].xml)
  const parsed = new URL(urls.allow)
  const stateUrl = `http://127.0.0.1:${parsed.port}/state?t=${encodeURIComponent(parsed.searchParams.get('t'))}&f=1`
  const response = await fetch(stateUrl)
  assert.equal(response.status, 200)
  assert.equal(await withTimeout(decision), undefined)
  assert.equal(nextCalls, 1)
  await waitFor(() => dismissed.length >= 1)
})

test('approval: unknown route is 404 and a missing id is harmless', async (t) => {
  const { ctx, shown, handler } = await startBridge()
  t.after(() => ctx.dispose())
  const decision = handler({ toolName: 'Bash' }, () => {})
  await waitFor(() => shown.length === 1)
  const urls = loopbackUrls(shown[0].xml)
  const parsed = new URL(urls.allow)
  const missing = await fetch(`http://127.0.0.1:${parsed.port}/nope?t=${encodeURIComponent(parsed.searchParams.get('t'))}`)
  assert.equal(missing.status, 404)
  await fetch(urls.deny)
  assert.equal(await withTimeout(decision), 'rejected')
})

test('approval: disabled configuration always passes through', async (t) => {
  const { ctx, shown, handler } = await startBridge({ config: { approval: false } })
  t.after(() => ctx.dispose())
  let nextCalls = 0
  const result = await withTimeout(handler({ toolName: 'Bash' }, () => {
    nextCalls += 1
  }))
  assert.equal(result, undefined)
  assert.equal(nextCalls, 1)
  assert.equal(shown.length, 0)
})