/**
 * Test doubles shared by the suite: a minimal Cordis-like context, a temp log
 * path, toast hooks that record XML, and a few async helpers.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Minimal context that mirrors the parts of the Cordis API the plugin uses.
 * `effect` runs immediately and remembers the returned disposer; `inject`
 * hands back a scoped context whose `jobs.events.subscribe` is recorded.
 */
export function fakeContext({ sessionTitle } = {}) {
  const handlers = new Map()
  const disposers = []
  const jobsSubscribers = []

  const context = {
    logger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
    on(name, handler, options) {
      const list = handlers.get(name) ?? []
      list.push({ handler, options })
      handlers.set(name, list)
      return () => {
        const current = handlers.get(name) ?? []
        handlers.set(name, current.filter((entry) => entry.handler !== handler))
      }
    },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return () => {}
    },
    inject(dependencies, callback) {
      const scoped = {
        ...context,
        jobs: {
          events: {
            subscribe(filter, handler) {
              jobsSubscribers.push({ filter, handler })
              return () => {}
            },
          },
        },
      }
      callback(scoped)
    },
    get(name) {
      if (name === 'sessionTitle') return sessionTitle
      return undefined
    },
    handlers(name) {
      return handlers.get(name) ?? []
    },
    jobsSubscribers,
    dispose() {
      while (disposers.length > 0) {
        const dispose = disposers.pop()
        try {
          dispose()
        } catch {
          // tests only care that cleanup does not throw
        }
      }
    },
  }
  return context
}

/** A log path inside a fresh temp directory. */
export function tempLogPath(prefix = 'dsh-toast-test-') {
  return join(mkdtempSync(join(tmpdir(), prefix)), 'dsh-approval-toast.log')
}

/**
 * Recorder hooks. The plugin uses the real toast executor in production; tests
 * capture the generated XML and simulate the button activation over HTTP.
 */
export function recordHooks({ logPath, foreground = false, show = async () => true, now } = {}) {
  const shown = []
  const dismissed = []
  const listening = []
  const hooks = {
    logPath,
    showToast: async (xml, tag) => {
      shown.push({ xml, tag })
      return show(xml, tag)
    },
    dismissToast: async (tag) => {
      dismissed.push(tag)
    },
    registerScheme: () => true,
    discoverAumid: async () => 'com.test.dsh',
    probeForeground: typeof foreground === 'function' ? foreground : async () => foreground,
    nativeProbe: null,
    // Tests must never touch the real taskbar; suites that exercise the flash
    // policy pass their own fake facade instead.
    attention: null,
    taskbar: null,
    startWatcher: false,
    onListening: (port) => {
      listening.push(port)
    },
  }
  if (typeof now === 'function') hooks.now = now
  return { hooks, shown, dismissed, listening }
}

/** Decode the five XML entities the toast builder emits. */
export function decodeXml(text) {
  return String(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** All `launch`/`arguments` protocol URLs inside a toast document. */
export function toastUrls(xml) {
  return [...String(xml).matchAll(/(?:launch|arguments)="([^"]*)"/g)].map((match) => decodeXml(match[1]))
}

/**
 * Map `dsh-approval://<kind>?p=&t=&i=` URLs to plain loopback URLs, which is how
 * a real button click reaches the plugin.
 */
export function loopbackUrls(xml) {
  const result = {}
  for (const raw of toastUrls(xml)) {
    let parsed
    try {
      parsed = new URL(raw)
    } catch {
      continue
    }
    const kind = parsed.host === '' ? parsed.pathname.replace(/^\/+/, '') : parsed.host
    result[kind] = `http://127.0.0.1:${parsed.searchParams.get('p')}/${kind}?t=${encodeURIComponent(parsed.searchParams.get('t') ?? '')}&i=${encodeURIComponent(parsed.searchParams.get('i') ?? '')}`
  }
  return result
}

export function sleep(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds)
  })
}

/** Poll until `predicate` is truthy; fail with a readable message on timeout. */
export async function waitFor(predicate, { timeoutMs = 5000, intervalMs = 20 } = {}) {
  const started = Date.now()
  for (;;) {
    if (await predicate()) return
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out')
    await sleep(intervalMs)
  }
}

/** Fail a test instead of hanging when a promise never settles. */
export async function withTimeout(promise, timeoutMs = 5000, message = 'operation timed out') {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}