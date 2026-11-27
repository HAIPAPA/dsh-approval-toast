import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createLogger, MAX_LOG_BYTES, redact } from '../lib/log.js'

function workDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-log-test-'))
}

test('log: writes timestamped lines to the configured file', () => {
  const file = join(workDir(), 'toast.log')
  const logger = createLogger({ file, now: () => new Date('2026-01-02T03:04:05.000Z') })
  logger.info('hello')
  logger.warn('careful', new Error('bad thing'))
  const text = readFileSync(file, 'utf8')
  assert.match(text, /^2026-01-02T03:04:05\.000Z INFO hello$/m)
  assert.match(text, /WARN careful \| Error: bad thing/)
})

test('log: the token never reaches the file', () => {
  const file = join(workDir(), 'toast.log')
  const logger = createLogger({ file })
  const token = '0123456789abcdef0123456789abcdef0123'
  logger.info(`state url http://127.0.0.1:4100/allow?t=${token}&i=7`)
  logger.warn(`token=${token}`)
  logger.error('raw token in an error', new Error(`failed for ${token}`))
  const text = readFileSync(file, 'utf8')
  assert.equal(text.includes(token), false)
  assert.ok(text.includes('[redacted]'))
  assert.ok(text.includes('t=[redacted]'))
  assert.equal(text.includes('allow?t='), true)
})

test('log: redact handles query, key/value and bare hex secrets', () => {
  assert.equal(redact('.../focus?t=abc&i=1'), '.../focus?t=[redacted]&i=1')
  assert.equal(redact('TOKEN: "s3cret"'), 'TOKEN: [redacted]')
  assert.equal(redact('hash 0123456789abcdef0123456789abcdef'), 'hash [redacted]')
  assert.equal(redact('nothing to hide'), 'nothing to hide')
})

test('log: rotates into a single .1 file once the limit is reached', () => {
  const file = join(workDir(), 'toast.log')
  const logger = createLogger({ file, maxBytes: 120 })
  for (let index = 0; index < 10; index += 1) logger.info(`line ${index} ${'x'.repeat(40)}`)
  assert.equal(existsSync(file), true)
  assert.equal(existsSync(`${file}.1`), true)
  assert.ok(statSync(file).size <= 120)
  assert.ok(statSync(`${file}.1`).size > 0)
  // The active file keeps only the newest lines.
  assert.match(readFileSync(file, 'utf8'), /line 9 /)
})

test('log: default limit is 256 KiB', () => {
  assert.equal(MAX_LOG_BYTES, 256 * 1024)
})

test('log: debug lines only appear when debugging is enabled', () => {
  const file = join(workDir(), 'toast.log')
  createLogger({ file }).debug('hidden')
  assert.equal(existsSync(file), false)
  createLogger({ file, debug: true }).debug('visible')
  assert.match(readFileSync(file, 'utf8'), /DEBUG visible/)
})

test('log: the Host logger sink receives redacted text and errors', () => {
  const calls = []
  const token = '0123456789abcdef0123456789abcdef0123'
  const logger = createLogger({
    file: join(workDir(), 'toast.log'),
    sink: (level, message, error) => calls.push({ level, message, error: error?.message }),
  })
  logger.warn(`token=${token}`, new Error(`failed with t=${token}`))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].message.includes(token), false)
  assert.ok(calls[0].error.includes('[redacted]'))
  assert.equal(calls[0].error.includes(token), false)
})

test('log: filesystem failures never throw', () => {
  const dir = workDir()
  const blocker = join(dir, 'blocker')
  writeFileSync(blocker, 'not a directory', 'utf8')
  const logger = createLogger({ file: join(blocker, 'toast.log') })
  assert.doesNotThrow(() => logger.info('still safe'))
  assert.doesNotThrow(() => logger.warn('still safe', new Error('boom')))
  // A throwing sink (e.g. a torn-down ctx.logger) must be swallowed too.
  const sinkLogger = createLogger({
    file: join(workDir(), 'toast.log'),
    sink: () => {
      throw new Error('sink is gone')
    },
  })
  assert.doesNotThrow(() => sinkLogger.info('safe'))
})