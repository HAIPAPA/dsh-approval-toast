/**
 * Plan progress: summing plan lists across sessions, the background-only
 * policy, and the taskbar facade's deduplication. No test touches the desktop.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createPlanProgress } from '../lib/plans.js'
import { createTaskbarProgress } from '../lib/taskbar.js'
import { sleep } from './helpers.js'

const silentLog = { debug() {}, info() {}, warn() {}, error() {} }

function fakeTaskbar() {
  const calls = []
  return {
    calls,
    show: (completed, total) => {
      calls.push(['show', completed, total])
      return true
    },
    hide: () => {
      calls.push(['hide'])
      return true
    },
    dispose() {},
    get available() { return true },
  }
}

function todo(status) {
  return { content: `task-${Math.random()}`, status }
}

function makeProgress({ focused = false, progress = true, debounceMs = 0, ctx = {}, taskbar } = {}) {
  const state = { disposed: false, focused }
  const settings = () => ({ progress })
  const plans = createPlanProgress({ ctx, state, settings, log: silentLog, taskbar, debounceMs })
  return { state, plans, taskbar }
}

test('plans: one session draws its own progress', () => {
  const taskbar = fakeTaskbar()
  const { plans } = makeProgress({ taskbar })
  plans.handleSessionEvent({ id: 'a' }, { type: 'todo/write', data: { todos: [todo('completed'), todo('pending')] } })
  assert.deepEqual(taskbar.calls.at(-1), ['show', 1, 2])
})

test('plans: several sessions are added together', () => {
  const taskbar = fakeTaskbar()
  const { plans } = makeProgress({ taskbar })
  plans.handleSessionEvent({ id: 'a' }, { type: 'todo/write', data: { todos: [todo('completed'), todo('pending')] } })
  plans.handleSessionEvent({ id: 'b' }, { type: 'todo/write', data: { todos: [todo('completed'), todo('completed'), todo('in_progress')] } })
  assert.deepEqual(taskbar.calls.at(-1), ['show', 3, 5])
  assert.deepEqual(plans.count(), { pending: 1, inProgress: 1, completed: 3, total: 5 })
})

test('plans: nothing is drawn while the window is focused', () => {
  const taskbar = fakeTaskbar()
  const { state, plans } = makeProgress({ focused: true, taskbar })
  plans.handleSessionEvent({ id: 'a' }, { type: 'todo/write', data: { todos: [todo('pending')] } })
  assert.deepEqual(taskbar.calls, [['hide']])
  state.focused = false
  plans.refresh()
  assert.deepEqual(taskbar.calls.at(-1), ['show', 0, 1])
})

test('plans: the switch turns the bar off', () => {
  const taskbar = fakeTaskbar()
  const { plans } = makeProgress({ progress: false, taskbar })
  plans.handleSessionEvent({ id: 'a' }, { type: 'todo/write', data: { todos: [todo('pending')] } })
  assert.deepEqual(taskbar.calls, [['hide']])
})

test('plans: turn/start clears the standing plan', () => {
  const taskbar = fakeTaskbar()
  const { plans } = makeProgress({ taskbar })
  plans.handleSessionEvent({ id: 'a' }, { type: 'todo/write', data: { todos: [todo('pending'), todo('completed')] } })
  plans.handleSessionEvent({ id: 'a' }, { type: 'turn/start' })
  assert.equal(plans.count().total, 0)
  assert.deepEqual(taskbar.calls, [['show', 1, 2], ['hide']])
})

test('plans: a fully completed plan hides instead of holding a full bar', () => {
  const taskbar = fakeTaskbar()
  const { plans } = makeProgress({ taskbar })
  plans.handleSessionEvent({ id: 'a' }, { type: 'todo/write', data: { todos: [todo('completed'), todo('completed')] } })
  assert.deepEqual(taskbar.calls, [['hide']])
})

test('plans: a closed session stops counting', () => {
  const taskbar = fakeTaskbar()
  const { plans } = makeProgress({ taskbar })
  plans.handleSessionEvent({ id: 'a' }, { type: 'todo/write', data: { todos: [todo('pending')] } })
  plans.handleSessionDisposed({ id: 'a' })
  assert.equal(plans.count().total, 0)
  assert.deepEqual(taskbar.calls.at(-1), ['hide'])
})

test('plans: existing sessions are seeded from the todos projection', () => {
  const taskbar = fakeTaskbar()
  const ctx = {
    get(name) {
      if (name === 'sessions') return { list: () => [{ id: 's1' }] }
      if (name === 'sessionProjections') {
        return { snapshot: () => ({ values: { todos: [todo('pending'), todo('completed'), todo('in_progress')] } }) }
      }
      return undefined
    },
  }
  const { plans } = makeProgress({ ctx, taskbar })
  plans.seed()
  assert.deepEqual(plans.count(), { pending: 1, inProgress: 1, completed: 1, total: 3 })
  assert.deepEqual(taskbar.calls.at(-1), ['show', 1, 3])
})

test('plans: an arriving session with an existing plan is picked up', () => {
  const taskbar = fakeTaskbar()
  const ctx = {
    get(name) {
      if (name === 'sessionProjections') {
        return { snapshot: () => ({ values: { todos: [todo('pending')] } }) }
      }
      return undefined
    },
  }
  const { plans } = makeProgress({ ctx, taskbar })
  plans.handleSessionCreated({ id: 'later' })
  assert.deepEqual(plans.count(), { pending: 1, inProgress: 0, completed: 0, total: 1 })
  assert.deepEqual(taskbar.calls.at(-1), ['show', 0, 1])
})

test('plans: bursts of updates are coalesced', async () => {
  const taskbar = fakeTaskbar()
  const { plans } = makeProgress({ taskbar, debounceMs: 30 })
  plans.handleSessionEvent({ id: 'a' }, { type: 'todo/write', data: { todos: [todo('pending')] } })
  plans.handleSessionEvent({ id: 'b' }, { type: 'todo/write', data: { todos: [todo('pending')] } })
  assert.deepEqual(taskbar.calls, [])
  await sleep(80)
  assert.deepEqual(taskbar.calls, [['show', 0, 2]])
})

test('taskbar: deduplicates repeated values and clears on hide', () => {
  const calls = []
  const native = {
    isWindow: () => true,
    findWindow: () => 7,
    setProgress: (hwnd, completed, total) => {
      calls.push(['set', hwnd, completed, total])
      return true
    },
    clear: (hwnd) => {
      calls.push(['clear', hwnd])
      return true
    },
  }
  const progress = createTaskbarProgress({ native })
  assert.equal(progress.show(1, 2), true)
  assert.equal(progress.show(1, 2), true)
  assert.deepEqual(calls, [['set', 7, 1, 2]])
  progress.show(2, 2)
  assert.deepEqual(calls.at(-1), ['set', 7, 2, 2])
  progress.hide()
  assert.deepEqual(calls.at(-1), ['clear', 7])
})

test('taskbar: a missing COM layer disables the bar without throwing', () => {
  const progress = createTaskbarProgress({ native: null })
  assert.equal(progress.available, false)
  assert.equal(progress.show(1, 2), false)
  assert.equal(progress.hide(), false)
  progress.dispose()
})
