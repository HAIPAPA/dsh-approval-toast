import assert from 'node:assert/strict'
import test from 'node:test'

import { apply, TEST_HOOKS } from '../index.js'
import { fakeContext, recordHooks, sleep, tempLogPath, waitFor } from './helpers.js'

const SESSION = Object.freeze({
  id: 'session-abcdefghijklmnopqrstuvwxyz',
  header: { cwd: 'C:\\work\\my-repo', origin: 'user' },
})

async function startTurns({ config = {}, foreground = false, sessionTitle, now } = {}) {
  const ctx = fakeContext({ sessionTitle })
  const recorder = recordHooks({ logPath: tempLogPath(), foreground, now })
  apply(ctx, {
    locale: 'en',
    turns: 'always',
    ...config,
    [TEST_HOOKS]: recorder.hooks,
  })
  await waitFor(() => recorder.listening.length === 1)
  const handler = ctx.handlers('session/event')[0]?.handler
  assert.equal(typeof handler, 'function', 'session handler must be registered')
  return { ctx, ...recorder, handler }
}

function emitTurn(handler, session, { turn = 1, kind = 'completed', preview = 'Done.' } = {}) {
  handler(session, { type: 'turn/start', data: {} })
  handler(session, {
    type: 'assistant/message',
    message: { content: [{ type: 'text', text: preview }] },
  })
  handler(session, {
    type: 'turn/end',
    data: { turn, reason: { kind } },
  })
}

test('turns: the toast carries title, turn number, duration, workspace and preview', async (t) => {
  let clock = 1_000_000
  const { ctx, shown, handler } = await startTurns({
    sessionTitle: { get: () => ({ title: 'Refactor plan' }) },
    now: () => clock,
  })
  t.after(() => ctx.dispose())

  handler(SESSION, { type: 'turn/start' })
  clock += 5_000
  handler(SESSION, { type: 'assistant/message', message: { content: [{ type: 'text', text: 'All done.' }] } })
  handler(SESSION, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await waitFor(() => shown.length === 1)

  const xml = shown[0].xml
  assert.match(xml, /Turn completed/)
  assert.match(xml, /All done\./)
  assert.match(xml, /Refactor plan/)
  assert.match(xml, /turn 2/)
  assert.match(xml, /5s/)
  assert.match(xml, /my-repo/)
})

test('turns: a missing sessionTitle service only drops the title', async (t) => {
  let clock = 2_000_000
  const { ctx, shown, handler } = await startTurns({ now: () => clock })
  t.after(() => ctx.dispose())

  handler(SESSION, { type: 'turn/start' })
  clock += 4_000
  handler(SESSION, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  await waitFor(() => shown.length === 1)
  const xml = shown[0].xml
  assert.match(xml, /turn 3/)
  assert.match(xml, /4s/)
  assert.match(xml, /my-repo/)
  assert.equal(/undefined/.test(xml), false)
})

test('turns: subagent sessions and fork/interrupt markers are skipped', async (t) => {
  const { ctx, shown, handler } = await startTurns()
  t.after(() => ctx.dispose())
  const subagent = { id: 'sub-1', header: { cwd: 'C:\\work\\repo', origin: 'subagent' } }
  emitTurn(handler, subagent, { turn: 1 })
  emitTurn(handler, SESSION, { turn: 1, kind: 'forked' })
  emitTurn(handler, SESSION, { turn: 2, kind: 'interrupted' })
  await sleep(150)
  assert.equal(shown.length, 0)
})

test('turns: subagents=true posts a completion toast with subagent wording', async (t) => {
  const { ctx, shown, handler } = await startTurns({ config: { subagents: true } })
  t.after(() => ctx.dispose())
  const subagent = { id: 'sub-2', header: { cwd: 'C:\\work\\repo', origin: 'subagent' } }
  emitTurn(handler, subagent, { turn: 1, preview: 'Found two call sites.' })
  await waitFor(() => shown.length === 1)
  assert.match(shown[0].xml, /Subagent completed/)
  assert.match(shown[0].xml, /Found two call sites\./)
})

test('turns: concurrent subagent completions coalesce into one summary', async (t) => {
  const { ctx, shown, handler } = await startTurns({
    config: { subagents: true },
    sessionTitle: { get: (session) => ({ title: session.id }) },
  })
  t.after(() => ctx.dispose())
  const parent = 'main-conversation'
  const first = { id: 'sub-a', header: { origin: 'subagent', parentSession: parent, delegationDepth: 1 } }
  const second = { id: 'sub-b', header: { origin: 'subagent', parentSession: parent, delegationDepth: 1 } }
  emitTurn(handler, first, { turn: 1, preview: 'A done' })
  emitTurn(handler, second, { turn: 1, preview: 'B done' })
  await waitFor(() => shown.length === 1)
  await sleep(1_200)
  assert.equal(shown.length, 1, 'the fan-out must produce a single toast')
  assert.match(shown[0].xml, /2 subagents completed/)
  assert.match(shown[0].xml, /sub-a/)
  assert.match(shown[0].xml, /sub-b/)
})

test('turns: one subagent session is de-duplicated within the cooldown', async (t) => {
  const { ctx, shown, handler } = await startTurns({ config: { subagents: true } })
  t.after(() => ctx.dispose())
  const subagent = { id: 'sub-dup', header: { origin: 'subagent', parentSession: 'main', delegationDepth: 1 } }
  emitTurn(handler, subagent, { turn: 1, preview: 'first' })
  await waitFor(() => shown.length === 1)
  emitTurn(handler, subagent, { turn: 2, preview: 'second' })
  await sleep(1_200)
  assert.equal(shown.length, 1)
})

test('turns: nested subagent completions do not double-notify', async (t) => {
  const { ctx, shown, handler } = await startTurns({ config: { subagents: true } })
  t.after(() => ctx.dispose())
  const nested = { id: 'sub-nested', header: { origin: 'subagent', parentSession: 'sub-parent', delegationDepth: 2 } }
  emitTurn(handler, nested, { turn: 1, preview: 'nested' })
  await sleep(1_200)
  assert.equal(shown.length, 0)
})

test('turns: turns=off posts nothing at all', async (t) => {
  const { ctx, shown, handler } = await startTurns({ config: { turns: 'off' } })
  t.after(() => ctx.dispose())
  emitTurn(handler, SESSION, { turn: 1 })
  await sleep(150)
  assert.equal(shown.length, 0)
})

test('turns: turns=unfocused respects the current foreground state', async (t) => {
  let focused = true
  const { ctx, shown, handler } = await startTurns({
    config: { turns: 'unfocused' },
    foreground: () => focused,
  })
  t.after(() => ctx.dispose())

  emitTurn(handler, SESSION, { turn: 1 })
  await sleep(150)
  assert.equal(shown.length, 0, 'focused window must not receive a turn toast')

  focused = false
  emitTurn(handler, { ...SESSION, id: 'session-2' }, { turn: 2 })
  await waitFor(() => shown.length === 1)
})

test('turns: turns=always posts even while the window is focused', async (t) => {
  const { ctx, shown, handler } = await startTurns({
    config: { turns: 'always' },
    foreground: true,
  })
  t.after(() => ctx.dispose())
  emitTurn(handler, SESSION, { turn: 1 })
  await waitFor(() => shown.length === 1)
})

test('turns: one session is throttled to one toast per three seconds', async (t) => {
  let clock = 5_000_000
  const { ctx, shown, handler } = await startTurns({ now: () => clock, foreground: false })
  t.after(() => ctx.dispose())

  const runTurn = async (turn, advance) => {
    handler(SESSION, { type: 'turn/start' })
    clock += advance
    handler(SESSION, { type: 'assistant/message', message: { content: [{ type: 'text', text: `answer ${turn}` }] } })
    handler(SESSION, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
    await sleep(80)
  }

  await runTurn(1, 5_000) // toast at T+5000
  await runTurn(2, 1_000) // T+6000, only 1 s later -> throttled
  assert.equal(shown.length, 1)
  assert.match(shown[0].xml, /answer 1/)
  await runTurn(3, 4_000) // T+10000, 5 s later -> allowed again
  assert.equal(shown.length, 2)
  assert.match(shown[1].xml, /answer 3/)
})

test('turns: the throttle is per session, not global', async (t) => {
  let clock = 8_000_000
  const { ctx, shown, handler } = await startTurns({ now: () => clock })
  t.after(() => ctx.dispose())
  const first = { ...SESSION, id: 'session-a' }
  const second = { ...SESSION, id: 'session-b' }
  emitTurn(handler, first, { turn: 1 })
  await waitFor(() => shown.length === 1)
  emitTurn(handler, second, { turn: 1 })
  await waitFor(() => shown.length === 2)
})