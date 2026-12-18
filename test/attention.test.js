/**
 * Taskbar flash policy, plus its integration through `apply()`.
 * Nothing here touches the desktop: the Win32 facade is injected.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { apply, TEST_HOOKS } from '../index.js'
import { createAttention } from '../lib/attention.js'
import { fakeContext, loopbackUrls, recordHooks, sleep, tempLogPath, waitFor, withTimeout } from './helpers.js'

/** Records what the policy asked the Win32 layer to do. */
function fakeNative({ hwnd = 4242, throwOnFlash = false } = {}) {
  const calls = { find: 0, flash: [], stop: [] }
  return {
    calls,
    isWindow: () => hwnd !== null,
    findWindow: () => {
      calls.find += 1
      return hwnd
    },
    flash: (target, options) => {
      if (throwOnFlash) throw new Error('FlashWindowEx exploded')
      calls.flash.push({ hwnd: target, ...options })
      return false // FALSE is the normal answer for a background window
    },
    stop: (target) => {
      calls.stop.push(target)
      return true
    },
  }
}

test('attention: approvals pulse until focused, completions flash a bounded burst', () => {
  const native = fakeNative()
  const attention = createAttention({ native })
  assert.equal(attention.start({ kind: 'approval', durationMs: 60_000 }), true)
  assert.deepEqual(native.calls.flash[0], { hwnd: 4242, untilFocused: true, count: 0 })

  attention.start({ kind: 'job', durationMs: 8_000 })
  assert.deepEqual(native.calls.flash[1], { hwnd: 4242, untilFocused: false, count: 6 })

  // The window is looked up once, then reused while it is still valid.
  assert.equal(native.calls.find, 1)
  attention.dispose()
})

test('attention: questions pulse until focused, like approvals', () => {
  const native = fakeNative()
  const attention = createAttention({ native })
  assert.equal(attention.start({ kind: 'question', durationMs: 60_000 }), true)
  assert.deepEqual(native.calls.flash[0], { hwnd: 4242, untilFocused: true, count: 0 })
  attention.dispose()
})

test('attention: stop sends FLASHW_STOP once and tolerates repeats', () => {
  const native = fakeNative()
  const attention = createAttention({ native })
  attention.start({ kind: 'approval', durationMs: 0 })

  assert.equal(attention.stop('settled'), true)
  assert.deepEqual(native.calls.stop, [4242])
  assert.equal(attention.stop('again'), false)
  assert.deepEqual(native.calls.stop, [4242])
})

test('attention: an unknown window degrades to no flash', () => {
  const native = fakeNative({ hwnd: null })
  const attention = createAttention({ native })
  assert.equal(attention.start({ kind: 'approval' }), false)
  assert.equal(native.calls.flash.length, 0)
})

test('attention: a failing FlashWindowEx never throws at the caller', () => {
  const native = fakeNative({ throwOnFlash: true })
  const attention = createAttention({ native })
  assert.equal(attention.start({ kind: 'turn' }), false)
})

test('attention: a missing koffi disables the feature without throwing', () => {
  const attention = createAttention({ native: null })
  assert.equal(attention.available, false)
  assert.equal(attention.start({ kind: 'approval' }), false)
  assert.equal(attention.stop(), false)
  attention.dispose()
})

test('attention: the duration timer stops a flash the user never answered', async () => {
  const native = fakeNative()
  const attention = createAttention({ native })
  attention.start({ kind: 'turn', durationMs: 30 })
  await sleep(120)
  assert.deepEqual(native.calls.stop, [4242])
})

/** Boot the bridge with recording hooks; `attention` is a fake facade. */
async function startBridge({ foreground = false, show, config = {}, attention } = {}) {
  const ctx = fakeContext()
  const recorder = recordHooks({ logPath: tempLogPath(), foreground, show })
  apply(ctx, {
    locale: 'en',
    ...config,
    [TEST_HOOKS]: { ...recorder.hooks, attention },
  })
  await waitFor(() => recorder.listening.length === 1)
  const handler = ctx.handlers('approval/request')[0]?.handler
  assert.equal(typeof handler, 'function', 'approval handler must be registered')
  return { ctx, attention, handler, ...recorder }
}

test('approval: showing a toast starts the taskbar flash, answering it stops it', async (t) => {
  const native = fakeNative()
  const attention = createAttention({ native })
  const { ctx, shown, handler } = await startBridge({ attention })
  t.after(() => ctx.dispose())

  const decision = handler({ toolName: 'Bash' }, () => {})
  await waitFor(() => shown.length === 1)
  await waitFor(() => native.calls.flash.length === 1)
  assert.equal(native.calls.flash[0].untilFocused, true)

  await fetch(loopbackUrls(shown[0].xml).allow)
  assert.equal(await withTimeout(decision), 'allowed-once')
  await waitFor(() => native.calls.stop.length === 1)
})

test('approval: returning to the app also stops the flash', async (t) => {
  const native = fakeNative()
  const attention = createAttention({ native })
  const { ctx, shown, handler } = await startBridge({ attention })
  t.after(() => ctx.dispose())

  const decision = handler({ toolName: 'Bash' }, () => {})
  await waitFor(() => shown.length === 1)
  const parsed = new URL(loopbackUrls(shown[0].xml).allow)
  const token = encodeURIComponent(parsed.searchParams.get('t'))
  await fetch(`http://127.0.0.1:${parsed.port}/state?t=${token}&f=1`)
  assert.equal(await withTimeout(decision), undefined)
  await waitFor(() => native.calls.stop.length >= 1)
})

test('approval: flash=false keeps the taskbar untouched', async (t) => {
  const native = fakeNative()
  const attention = createAttention({ native })
  const { ctx, shown, handler } = await startBridge({ config: { flash: false }, attention })
  t.after(() => ctx.dispose())

  const decision = handler({ toolName: 'Bash' }, () => {})
  await waitFor(() => shown.length === 1)
  assert.equal(native.calls.flash.length, 0)
  await fetch(loopbackUrls(shown[0].xml).deny)
  assert.equal(await withTimeout(decision), 'rejected')
})

test('jobs: a completion toast flashes the taskbar for a bounded time', async (t) => {
  const native = fakeNative()
  const attention = createAttention({ native })
  const { ctx, shown } = await startBridge({ attention })
  t.after(() => ctx.dispose())

  ctx.jobsSubscribers[0].handler({
    type: 'settled',
    awaited: false,
    job: { id: 'job-0000000002', label: 'build', status: 'completed', startedAt: 0, finishedAt: 1_000 },
  })
  await waitFor(() => shown.length === 1)
  await waitFor(() => native.calls.flash.length === 1)
  assert.equal(native.calls.flash[0].untilFocused, false)
  assert.equal(native.calls.flash[0].count, 6)
})

test('jobs: the taskbar still flashes when the window is already focused', async (t) => {
  const native = fakeNative()
  const attention = createAttention({ native })
  const { ctx, shown } = await startBridge({ attention })
  t.after(() => ctx.dispose())

  const settleJob = (id) => ctx.jobsSubscribers[0].handler({
    type: 'settled',
    awaited: false,
    job: { id, label: 'build', status: 'completed', startedAt: 0, finishedAt: 1_000 },
  })

  // The first toast hands us the loopback port and token.
  settleJob('job-ready')
  await waitFor(() => shown.length === 1)
  const parsed = new URL(loopbackUrls(shown[0].xml).focus)
  const token = encodeURIComponent(parsed.searchParams.get('t'))

  // The fallback watcher reports the window as focused...
  await fetch(`http://127.0.0.1:${parsed.port}/state?t=${token}&f=1`)
  // ...and the next completion must still pulse the taskbar: a full-screen
  // browser or a second monitor can hide the toast itself.
  settleJob('job-focused')
  await waitFor(() => shown.length === 2)
  await waitFor(() => native.calls.flash.length === 2)
})