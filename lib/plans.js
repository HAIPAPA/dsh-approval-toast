/**
 * Plan progress for the taskbar.
 *
 * Sessions that used `todo_write` carry a plan list. This module keeps one
 * current count per session, sums them, and drives the taskbar progress bar
 * while the window is in the background. Several sessions with plans are added
 * together, so the bar reflects all outstanding work at once.
 *
 * The list itself is a session projection (`todos`, owned by
 * `@deepseek-ai/dsh-tool-todo`): `todo/write` replaces it and `turn/start`
 * clears it. Live updates come from the `session/event` feed the plugin already
 * listens to; sessions that already had a plan when the plugin loaded are
 * seeded from `ctx.sessionProjections.snapshot()`.
 */
import { getStrings } from './strings.js'

/** Counts of one plan list. */
function countsOf(todos) {
  let pending = 0
  let inProgress = 0
  let completed = 0
  for (const item of todos) {
    if (item?.status === 'completed') completed += 1
    else if (item?.status === 'in_progress') inProgress += 1
    else pending += 1
  }
  return { pending, inProgress, completed, total: todos.length }
}

/**
 * @param {object} options
 * @param {object} options.ctx Host context (session + projection registries).
 * @param {object} options.state shared runtime state (`disposed`, `focused`).
 * @param {()=>object} options.settings live config snapshot.
 * @param {object} options.log logger.
 * @param {object} options.taskbar taskbar facade from `./taskbar.js`.
 * @param {number} [options.debounceMs=120] coalesce bursts of todo writes.
 */
export function createPlanProgress({ ctx, state, settings, log, taskbar, debounceMs = 120 }) {
  /** sessionId -> { pending, inProgress, completed, total } */
  const plans = new Map()
  let timer
  let lastShown = { completed: 0, total: 0, visible: false }

  const service = (name) => {
    try {
      return typeof ctx?.get === 'function' ? ctx.get(name) : undefined
    } catch {
      return undefined
    }
  }

  const sessionsService = () => service('sessions')
  const projectionService = () => service('sessionProjections')

  const remember = (sessionId, todos) => {
    if (typeof sessionId !== 'string' || sessionId === '') return false
    if (!Array.isArray(todos) || todos.length === 0) return plans.delete(sessionId)
    const next = countsOf(todos)
    const previous = plans.get(sessionId)
    if (previous !== undefined && previous.total === next.total
      && previous.completed === next.completed && previous.pending === next.pending) {
      return false
    }
    plans.set(sessionId, next)
    return true
  }

  const forget = (sessionId) => {
    if (typeof sessionId !== 'string') return false
    return plans.delete(sessionId)
  }

  const aggregate = () => {
    let pending = 0
    let inProgress = 0
    let completed = 0
    let total = 0
    for (const plan of plans.values()) {
      pending += plan.pending
      inProgress += plan.inProgress
      completed += plan.completed
      total += plan.total
    }
    return { pending, inProgress, completed, total }
  }

  /** Push the current aggregate to the taskbar, hiding it when nothing is left. */
  const apply = () => {
    if (state.disposed) return
    const live = settings()
    const sum = aggregate()
    // Only show while work remains: a finished plan disappears instead of
    // leaving a full green bar behind forever.
    const active = live.progress !== false && state.focused === false
      && sum.total > 0 && sum.completed < sum.total
    if (!active) {
      if (lastShown.visible) log.debug('plan progress hidden')
      lastShown = { completed: 0, total: 0, visible: false }
      taskbar.hide()
      return
    }
    const ok = taskbar.show(sum.completed, sum.total) === true
    if (!ok) log.warn(`plan progress could not be drawn (${sum.completed}/${sum.total})`)
    if (ok && (!lastShown.visible || lastShown.completed !== sum.completed || lastShown.total !== sum.total)) {
      log.info(`plan progress ${sum.completed}/${sum.total} sessions=${plans.size}`)
    }
    lastShown = { completed: sum.completed, total: sum.total, visible: ok }
  }

  /** Coalesce rapid updates (a fan-out of subagents each writes a plan). */
  const refresh = () => {
    if (state.disposed) return
    if (debounceMs <= 0) {
      apply()
      return
    }
    if (timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      apply()
    }, debounceMs)
    if (typeof timer.unref === 'function') timer.unref()
  }

  /** Live updates from the session event feed. */
  const handleSessionEvent = (session, event) => {
    if (state.disposed) return
    const sessionId = typeof session?.id === 'string' ? session.id : ''
    if (sessionId === '') return
    const type = event?.type
    if (type === 'todo/write') {
      const todos = Array.isArray(event?.data?.todos) ? event.data.todos : []
      const counts = countsOf(todos)
      remember(sessionId, todos)
      log.info(`plan write session=${sessionId.slice(-8)} total=${counts.total} done=${counts.completed}`)
      refresh()
      return
    }
    if (type === 'turn/start') {
      // The `todos` projection clears the standing plan when the next turn begins.
      if (forget(sessionId)) {
        log.info(`plan cleared session=${sessionId.slice(-8)}`)
        refresh()
      }
    }
  }

  const handleSessionDisposed = (session) => {
    if (state.disposed) return
    const sessionId = typeof session === 'string' ? session : session?.id
    if (forget(sessionId)) refresh()
  }

  /** Last standing plan in a session log: `todo/write` sets it, `turn/start` clears it. */
  const readPlanFromLog = (session) => {
    try {
      if (typeof session?.snapshotEvents !== 'function') return undefined
      const events = session.snapshotEvents()
      let plan
      for (const event of events) {
        if (event?.type === 'todo/write') plan = event.data?.todos
        else if (event?.type === 'turn/start') plan = null
      }
      return plan
    } catch (error) {
      log.debug('plan log read failed', error)
      return undefined
    }
  }

  /** Read one session's standing plan from the projection, when it is available. */
  const seedOne = (session) => {
    try {
      const registry = projectionService()
      if (registry !== undefined && typeof registry.snapshot === 'function') {
        const snapshot = registry.snapshot(session)
        const todos = snapshot?.values?.todos
        if (Array.isArray(todos) || todos === null) {
          remember(session.id, todos ?? [])
          return
        }
      }
    } catch (error) {
      log.debug('plan seed skipped one session', error)
    }
    // The `todos` projection is absent when `dsh-tool-todo` is not composed:
    // fall back to the log itself, so a plan written before the plugin loaded
    // still counts.
    const fromLog = readPlanFromLog(session)
    if (Array.isArray(fromLog) || fromLog === null) remember(session.id, fromLog ?? [])
  }

  /** A session became live (opened, restored or created): read its plan. */
  const handleSessionCreated = (session) => {
    if (state.disposed) return
    seedOne(session)
    refresh()
  }

  /**
   * Seed the map with plans that already existed when the plugin loaded, using
   * the client-visible projection. Silent when either service is absent.
   */
  const seed = () => {
    if (state.disposed) return
    try {
      const sessions = sessionsService()
      if (sessions !== undefined && typeof sessions.list === 'function') {
        for (const session of sessions.list()) seedOne(session)
      }
    } catch (error) {
      log.debug('plan seed failed', error)
    }
    log.info(`plan seed ${describe()}`)
    apply()
  }

  const dispose = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    plans.clear()
    if (lastShown.visible) {
      lastShown = { completed: 0, total: 0, visible: false }
      try { taskbar.hide() } catch { /* ignore */ }
    }
  }

  /** Human-readable status for the log line (localized not required there). */
  const describe = () => {
    const sum = aggregate()
    return `plans=${plans.size} done=${sum.completed}/${sum.total}`
  }

  return {
    handleSessionEvent,
    handleSessionCreated,
    handleSessionDisposed,
    seed,
    refresh,
    dispose,
    describe,
    count: () => aggregate(),
  }
}

/** Localized one-line summary of the current plan progress (for tests/diagnostics). */
export function planProgressText(sum, locale) {
  const strings = getStrings(locale)
  const label = strings.planProgress ?? 'Plan'
  return `${label} ${sum.completed}/${sum.total}`
}
