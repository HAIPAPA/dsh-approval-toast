import assert from 'node:assert/strict'
import test from 'node:test'

import { apply, TEST_HOOKS } from '../index.js'
import { fakeContext, recordHooks, sleep, tempLogPath, waitFor } from './helpers.js'

async function startJobs({ config = {} } = {}) {
  const ctx = fakeContext()
  const recorder = recordHooks({ logPath: tempLogPath() })
  apply(ctx, { locale: 'en', ...config, [TEST_HOOKS]: recorder.hooks })
  await waitFor(() => recorder.listening.length === 1)
  return { ctx, ...recorder }
}

test('jobs: settled jobs nobody awaited produce one toast', async (t) => {
  const { ctx, shown } = await startJobs()
  t.after(() => ctx.dispose())
  assert.equal(ctx.jobsSubscribers.length, 1)
  const subscriber = ctx.jobsSubscribers[0]
  assert.deepEqual(subscriber.filter, { owners: 'all' })

  subscriber.handler({
    type: 'settled',
    awaited: false,
    job: {
      id: 'job-0000000001',
      label: 'build',
      status: 'completed',
      startedAt: 1_000,
      finishedAt: 6_000,
      detail: 'artifact ready',
    },
  })
  await waitFor(() => shown.length === 1)
  const xml = shown[0].xml
  assert.match(xml, /Background job finished/)
  assert.match(xml, /build/)
  assert.match(xml, /Completed/)
  assert.match(xml, /5s/)
  assert.match(xml, /artifact ready/)
})

test('jobs: awaited settlements and unrelated events stay silent', async (t) => {
  const { ctx, shown } = await startJobs()
  t.after(() => ctx.dispose())
  const subscriber = ctx.jobsSubscribers[0]
  subscriber.handler({ type: 'settled', awaited: true, job: { id: 'a', status: 'completed' } })
  subscriber.handler({ type: 'started', job: { id: 'b' } })
  await sleep(150)
  assert.equal(shown.length, 0)
})

test('jobs: jobs=false keeps the subscription but posts nothing', async (t) => {
  // The switch is volatile: the plugin stays subscribed so turning it on later
  // takes effect without a remount, but every event is gated on the live value.
  const { ctx, shown } = await startJobs({ config: { jobs: false } })
  t.after(() => ctx.dispose())
  assert.equal(ctx.jobsSubscribers.length, 1)
  ctx.jobsSubscribers[0].handler({
    type: 'settled',
    awaited: false,
    job: { id: 'job-off', label: 'build', status: 'completed' },
  })
  await sleep(150)
  assert.equal(shown.length, 0)
})

test('jobs: turning the live switch on takes effect without a remount', async (t) => {
  const ctx = fakeContext()
  const recorder = recordHooks({ logPath: tempLogPath() })
  const config = { locale: 'en', jobs: false, [TEST_HOOKS]: recorder.hooks }
  apply(ctx, config)
  await waitFor(() => recorder.listening.length === 1)
  t.after(() => ctx.dispose())
  const subscriber = ctx.jobsSubscribers[0]
  const event = { type: 'settled', awaited: false, job: { id: 'job-live', label: 'build', status: 'completed' } }
  subscriber.handler(event)
  await sleep(100)
  assert.equal(recorder.shown.length, 0)
  // The Loader commits a volatile edit in place; re-reading the same object sees it.
  config.jobs = true
  subscriber.handler(event)
  await waitFor(() => recorder.shown.length === 1)
})

test('jobs: a missing jobs service is not fatal', async (t) => {
  const ctx = fakeContext()
  // Simulate a Host without the jobs service: inject never calls back.
  ctx.inject = () => {}
  const recorder = recordHooks({ logPath: tempLogPath() })
  apply(ctx, { locale: 'en', [TEST_HOOKS]: recorder.hooks })
  await waitFor(() => recorder.listening.length === 1)
  t.after(() => ctx.dispose())
  assert.equal(recorder.shown.length, 0)
})