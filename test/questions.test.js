/**
 * Question prompts: the `user-questions/request` observer must notify only
 * while the window is unfocused, must never claim or alter the request, and
 * must remove its toast once the question settles.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { apply, TEST_HOOKS } from '../index.js'
import { fakeContext, recordHooks, sleep, tempLogPath, waitFor, withTimeout } from './helpers.js'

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
  const entry = ctx.handlers('user-questions/request')[0]
  const handler = entry?.handler
  assert.equal(typeof handler, 'function', 'question handler must be registered')
  return { ctx, entry, handler, ...recorder }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

const request = {
  questions: [{
    id: 'cleanup',
    header: 'Confirm',
    question: 'Proceed with the destructive cleanup?',
    options: [{ label: 'Yes, delete them' }, { label: 'No, keep them' }],
  }],
  agent: { session: { header: { id: 'session-1', title: 'Cleanup task' } } },
}

const answer = { answers: [{ id: 'cleanup', selected: ['Yes, delete them'] }] }

test('questions: an unfocused window gets a toast and the request passes through', async (t) => {
  const { ctx, entry, handler, shown, dismissed } = await startBridge()
  t.after(() => ctx.dispose())

  const downstream = deferred()
  let nextCalls = 0
  const result = handler(request, () => {
    nextCalls += 1
    return downstream.promise
  })
  await waitFor(() => shown.length === 1)

  assert.equal(entry.options?.prepend, true, 'the observer must run before the in-app answerer')
  assert.equal(nextCalls, 1)
  const xml = shown[0].xml
  assert.match(xml, /Question for you · Cleanup task/)
  assert.match(xml, /Confirm/)
  assert.match(xml, /Proceed with the destructive cleanup\?/)
  assert.match(xml, /Options: Yes, delete them \/ No, keep them/)

  downstream.resolve(answer)
  assert.deepEqual(await withTimeout(result), answer, 'the downstream answer is returned unchanged')
  await waitFor(() => dismissed.includes(shown[0].tag))
})

test('questions: a focused window is left to the in-app card', async (t) => {
  const { ctx, handler, shown } = await startBridge({ foreground: true })
  t.after(() => ctx.dispose())
  const result = handler(request, () => Promise.resolve(answer))
  assert.deepEqual(await withTimeout(result), answer)
  await sleep(50)
  assert.equal(shown.length, 0)
})

test('questions: the switch turns the toast off', async (t) => {
  const { ctx, handler, shown } = await startBridge({ config: { questions: false } })
  t.after(() => ctx.dispose())
  const result = handler(request, () => Promise.resolve(answer))
  assert.deepEqual(await withTimeout(result), answer)
  await sleep(50)
  assert.equal(shown.length, 0)
})

test('questions: a downstream failure still propagates', async (t) => {
  const { ctx, handler, shown, dismissed } = await startBridge()
  t.after(() => ctx.dispose())
  const failure = new Error('ASK_TIMED_OUT')
  const downstream = deferred()
  const result = handler(request, () => downstream.promise)
  await waitFor(() => shown.length === 1)
  downstream.reject(failure)
  await assert.rejects(withTimeout(result), (error) => error === failure)
  await waitFor(() => dismissed.includes(shown[0].tag))
})

test('questions: a shown toast pulses the taskbar as a question', async (t) => {
  const flashes = []
  const attention = {
    start: (options) => {
      flashes.push(options)
      return true
    },
    stop: () => {},
    dispose: () => {},
    available: true,
  }
  const { ctx, handler, shown } = await startBridge({ hooks: { attention } })
  t.after(() => ctx.dispose())
  const downstream = deferred()
  const result = handler(request, () => downstream.promise)
  await waitFor(() => shown.length === 1)
  await waitFor(() => flashes.length === 1)
  assert.equal(flashes[0].kind, 'question')
  downstream.resolve(answer)
  await withTimeout(result)
})