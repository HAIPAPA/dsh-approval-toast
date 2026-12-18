/**
 * Windows toast notifications for DeepSeek Harness.
 *
 * Notification sources:
 * - Approval requests (`approval/request`): while the app is in the background,
 *   the plugin answers the request itself and offers «Allow once / Deny»
 *   buttons. The in-app card is only presented when the window is focused, when
 *   the user returns to the app, on timeout, or when the toast cannot be shown.
 * - Background job settlements (`ctx.jobs.events`): a completion toast for jobs
 *   no caller was waiting on.
 * - Finished agent turns (`session/event`): a completion toast with the session
 *   title, turn number, duration and workspace.
 * - Finished subagent turns (`session/event`, `header.origin === 'subagent'`):
 *   an opt-in, off-by-default completion toast, aggregated per parent
 *   conversation so a fan-out of children does not flood notifications.
 * - Questions from DSH (`user-questions/request`): while the window is in the
 *   background, the prompt posted by `ask_user_question` (or a plan-review /
 *   approval presentation) raises an informational toast. The request is never
 *   claimed: the in-app card stays the authoritative answer path.
 * - Plan progress (`session/event`, `todo_write`): while the window is in the
 *   background, the summed plan progress of every session is drawn on the
 *   taskbar button (`lib/plans.js` + `lib/taskbar.js`).
 *
 * The seven switches (approval, questions, jobs, turns, flash, subagents,
 * progress) are `.volatile()` fields of the row schema, edited from the
 * plugin's configuration page on the Web Plugins page and re-read on every
 * decision.
 *
 * Every fallback path hands the approval back to the in-app card: a missing
 * service, a missing PowerShell, an unloadable koffi or a failed toast must never
 * leave a request unanswered.
 *
 * This file is the orchestrator; the pieces live in `lib/`:
 * `loopback.js` (HTTP callback endpoint), `focus-monitor.js` (foreground
 * detection), `approval.js` (approval takeover), `jobs.js` (job notices) and
 * `turns.js` (turn/subagent notices).
 */
import { randomBytes } from 'node:crypto'

import { discoverAumid, FALLBACK_AUMID } from './lib/aumid.js'
import { createApprovalController } from './lib/approval.js'
import { createAttention } from './lib/attention.js'
import { liveConfig } from './lib/config.js'
import { createFocusMonitor } from './lib/focus-monitor.js'
import { createJobNotifier } from './lib/jobs.js'
import { createLoopbackServer } from './lib/loopback.js'
import { createLogger } from './lib/log.js'
import { defaultLogPath } from './lib/paths.js'
import { createPlanProgress } from './lib/plans.js'
import { createQuestionNotifier } from './lib/questions.js'
import { registerScheme } from './lib/scheme.js'
import { getStrings, resolveLocale } from './lib/strings.js'
import { createTaskbarProgress } from './lib/taskbar.js'
import { createToaster } from './lib/toast.js'
import { createTurnNotifier } from './lib/turns.js'

/**
 * Loader row schema. Declaring it turns the row into a configurable plugin:
 * the settings service projects its volatile switches into the plugin's
 * configuration page on the Web Plugins page.
 */
export { Config } from './lib/schema.js'

/** Window identity used by every foreground strategy. */
const PROCESS_NAME = 'DeepSeek Harness'
/** How many recent notification tags to remember for dismissal. */
const RECENT_LIMIT = 10
/** 18 random bytes -> 36 hex characters embedded in every toast URL. */
const TOKEN_BYTES = 18

/**
 * Test-only injection point. Production config comes from `cordis.patch.yml`
 * and never sets this symbol; tests pass executors, a clock and a fake
 * foreground source without touching the desktop.
 */
export const TEST_HOOKS = Symbol.for('dsh-approval-toast.test-hooks')

function readHooks(config) {
  if (config === null || typeof config !== 'object') return {}
  const hooks = config[TEST_HOOKS]
  return hooks !== null && typeof hooks === 'object' ? hooks : {}
}

function createLogSink(ctx) {
  let logger
  try {
    logger = typeof ctx?.logger === 'function' ? ctx.logger('approval-toast') : undefined
  } catch {
    logger = undefined
  }
  return (level, message, error) => {
    try {
      const method = typeof logger?.[level] === 'function' ? logger[level] : logger?.info
      if (typeof method !== 'function') return
      if (error === undefined) method.call(logger, message)
      else method.call(logger, message, error)
    } catch {
      // The Host logger can disappear during shutdown.
    }
  }
}

/**
 * Plugin entry point. Never throws: a broken notification bridge must not take
 * down the Host's approval waterfall.
 */
export function apply(ctx, rawConfig) {
  let log
  try {
    const hooks = readHooks(rawConfig)
    const config = liveConfig(rawConfig)
    // Volatile switches are re-read on each decision; `config` is only the
    // activation-time snapshot used for the locale and approval timer.
    const settings = () => liveConfig(rawConfig)
    log = createLogger({
      file: typeof hooks.logPath === 'string' && hooks.logPath !== '' ? hooks.logPath : defaultLogPath(),
      debug: process.env.DSH_APPROVAL_TOAST_DEBUG === '1',
      sink: createLogSink(ctx),
    })
    runBridge(ctx, config, settings, hooks, log)
  } catch (error) {
    try {
      log?.error('toast bridge could not start', error)
    } catch {
      // apply() must stay silent on failure
    }
  }
}

function runBridge(ctx, config, settings, hooks, log) {
  if (ctx === null || typeof ctx !== 'object') {
    log.warn('plugin context is missing; notifications are disabled')
    return
  }

  const locale = resolveLocale(config.locale)
  const strings = getStrings(locale)
  const now = typeof hooks.now === 'function' ? hooks.now : () => Date.now()
  const approvalTimeoutMs = Math.round(config.timeoutMinutes * 60_000)

  const state = {
    disposed: false,
    /** Loopback port; 0 until the server is listening. */
    port: 0,
    /** Random per-run secret; toast URLs are useless without it. */
    token: randomBytes(TOKEN_BYTES).toString('hex'),
    nextId: 0,
    pending: new Map(),
    protocolReady: false,
    server: undefined,
    poller: undefined,
    watcher: undefined,
    restartTimer: undefined,
    watcherRestarts: 0,
    /** Last known foreground state; null until a probe answered. */
    focused: null,
    focusAt: 0,
    nativeFailures: 0,
    aumid: FALLBACK_AUMID,
    /** Recently shown tags, so returning to the app can clear Action Center. */
    recent: [],
  }

  const toaster = createToaster({ log, getAumid: () => state.aumid })
  const showToast = typeof hooks.showToast === 'function'
    ? hooks.showToast
    : (toastXml, tag) => toaster.show(toastXml, tag)
  const dismissToast = typeof hooks.dismissToast === 'function'
    ? hooks.dismissToast
    : (tag) => toaster.dismiss(tag)

  /**
   * Taskbar attention flash. Cosmetic only: it never blocks or fails a
   * notification, and it is switched off by the live `flash` switch.
   */
  const attention = hooks.attention === null
    ? { start: () => false, stop: () => false, dispose: () => {}, available: false }
    : (hooks.attention !== undefined && typeof hooks.attention === 'object'
      ? hooks.attention
      : createAttention({ log, processName: PROCESS_NAME, enabled: true }))

  /**
   * Plan progress on the taskbar button. Cosmetic like the flash: a missing
   * koffi/COM path disables it without touching any notification.
   */
  const taskbar = hooks.taskbar === null
    ? { show: () => false, hide: () => false, dispose: () => {}, available: false }
    : (hooks.taskbar !== undefined && typeof hooks.taskbar === 'object'
      ? hooks.taskbar
      : createTaskbarProgress({ log, processName: PROCESS_NAME }))

  const plans = createPlanProgress({ ctx, state, settings, log, taskbar })

  /**
   * Every toast that actually reaches the screen also pulses the taskbar. The
   * window being focused is not a reason to stay silent: a full-screen browser,
   * a game or a second monitor can hide the toast, and the taskbar button is the
   * one place the request is visible from anywhere.
   */
  const flashFor = (kind, durationMs) => {
    if (settings().flash !== true) return
    try {
      attention.start({ kind, durationMs })
    } catch (error) {
      log.debug('taskbar flash failed', error)
    }
  }

  const remember = (tag) => {
    state.recent.push(tag)
    while (state.recent.length > RECENT_LIMIT) state.recent.shift()
  }

  /** Clear our notifications still sitting in Action Center. */
  const drainRecent = async () => {
    if (state.recent.length === 0) return
    const tags = state.recent.splice(0)
    for (const tag of tags) {
      try {
        await dismissToast(tag)
      } catch (error) {
        log.debug('dismiss failed', error)
      }
    }
  }

  // Late-bound foreground policy: the approval and turn controllers are built
  // before the focus monitor, but only call it at request time.
  let resolveFocused = async () => true

  const approval = createApprovalController({
    state, settings, log, strings, approvalTimeoutMs,
    showToast, dismissToast,
    resolveFocused: () => resolveFocused(),
    attention, remember, flashFor,
  })

  /**
   * Record a foreground reading. The false -> true edge is what hands pending
   * approvals back to the in-app card and clears our Action Center entries.
   */
  const noteFocus = (focused) => {
    const previous = state.focused
    state.focused = focused === true
    state.focusAt = now()
    if (previous !== state.focused) {
      log.debug(`window focus=${state.focused}`)
      plans.refresh()
    }
    if (state.focused && previous !== true) {
      log.debug('window is in the foreground')
      attention.stop('focus')
      approval.settleAll('focus')
      void drainRecent()
    }
  }

  const focus = createFocusMonitor({ state, hooks, log, now, processName: PROCESS_NAME, noteFocus })
  resolveFocused = () => focus.resolveFocused()

  const server = createLoopbackServer({
    state,
    log,
    onState: noteFocus,
    onDecision: (decision, id) => approval.settle(id, decision),
    onListening: (port) => {
      if (typeof hooks.onListening === 'function') {
        try {
          hooks.onListening(port)
        } catch {
          // test hook
        }
      }
      focus.start()
    },
  })

  const jobs = createJobNotifier({ ctx, state, settings, log, strings, showToast, remember, flashFor })

  const turns = createTurnNotifier({
    ctx, state, settings, log, strings, locale, now,
    showToast, remember, flashFor,
    resolveFocused: () => resolveFocused(),
  })

  const questions = createQuestionNotifier({
    ctx, state, settings, log, strings, locale,
    showToast, dismissToast, remember, flashFor,
    resolveFocused: () => resolveFocused(),
  })

  // ---- lifecycle ------------------------------------------------------------

  const startBridge = () => {
    server.start()
    let ready = false
    try {
      ready = (typeof hooks.registerScheme === 'function'
        ? hooks.registerScheme()
        : registerScheme({ log })) === true
    } catch (error) {
      log.warn('URL scheme registration failed', error)
    }
    state.protocolReady = ready
    if (!ready) log.warn('toast buttons are unavailable: URL scheme registration failed')
    log.info(`bridge started locale=${locale} approval=${settings().approval} questions=${settings().questions} jobs=${settings().jobs} turns=${settings().turns} subagents=${settings().subagents} flash=${settings().flash} progress=${settings().progress}`)
    try {
      plans.seed()
    } catch (error) {
      log.debug('plan progress seed skipped', error)
    }
  }

  const stop = () => {
    if (state.disposed) return
    state.disposed = true
    approval.settleAll('focus')
    state.pending.clear()
    turns.dispose()
    questions.dispose()
    plans.dispose()
    focus.stop()
    server.close()
    state.recent.length = 0
    try {
      attention.dispose()
    } catch {
      // ignore
    }
    try {
      taskbar.dispose()
    } catch {
      // ignore
    }
    log.info('stopped')
  }

  let registered = false
  try {
    if (typeof ctx.on === 'function') {
      ctx.on('approval/request', approval.handle, { prepend: true })
      ctx.on('user-questions/request', questions.handle, { prepend: true })
      ctx.on('session/event', turns.handleSessionEvent)
      ctx.on('session/event', plans.handleSessionEvent)
      ctx.on('session/created', plans.handleSessionCreated)
      ctx.on('session/disposed', plans.handleSessionDisposed)
      registered = true
    } else {
      log.warn('event API is unavailable; approval notifications are disabled')
    }
  } catch (error) {
    log.warn('event handlers could not be registered', error)
  }
  if (!registered) return

  jobs.subscribe()

  const discover = typeof hooks.discoverAumid === 'function'
    ? hooks.discoverAumid
    : () => discoverAumid({ log })
  void (async () => {
    try {
      const appId = await discover()
      if (state.disposed) return
      if (typeof appId === 'string' && appId.trim() !== '') {
        state.aumid = appId.trim()
        log.info(`aumid=${state.aumid}`)
      } else {
        log.info(`aumid fallback=${state.aumid}`)
      }
    } catch (error) {
      log.warn('AUMID discovery failed; keeping the fallback id', error)
    }
  })()

  try {
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => {
        startBridge()
        return stop
      }, 'approval-toast: windows notifications')
    } else {
      startBridge()
    }
  } catch (error) {
    log.error('toast bridge could not start', error)
    stop()
  }
}
