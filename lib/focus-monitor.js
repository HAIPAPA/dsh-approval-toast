/**
 * Foreground-window detection for one Host run.
 *
 * Primary strategy: poll Win32 through koffi. Fallbacks: a long-lived
 * PowerShell watcher reporting over the loopback endpoint, then a one-shot
 * probe, then "assume focused" so an approval is never swallowed.
 *
 * The Host runs in the desktop's Node-mode process (not the Electron main
 * process), so Electron's `BrowserWindow.isFocused()` is not reachable here;
 * this module is the closest stable equivalent.
 */
import { createFocusProbe, probeFocusOnce, startFocusStateWatcher } from './foreground.js'

/** Native foreground poll interval: one call costs ~0.1 ms. */
const POLL_INTERVAL_MS = 600
/** A cached watcher reading older than this is refreshed by a one-shot probe. */
const FOCUS_STALE_MS = 15_000
/** Real desktop delivery needs no more than this many watcher restarts. */
const WATCHER_RESTARTS = 5
/** Consecutive native probe failures before the PowerShell fallback takes over. */
const NATIVE_FAILURE_LIMIT = 3

/**
 * @param {object} options
 * @param {object} options.state shared runtime state (`disposed`, `port`, `token`, `focused`, `focusAt`, `nativeFailures`, `poller`, `watcher`, `restartTimer`, `watcherRestarts`).
 * @param {object} options.hooks test hooks.
 * @param {object} options.log logger.
 * @param {()=>number} options.now clock.
 * @param {string} options.processName window process name.
 * @param {(focused:boolean)=>void} options.noteFocus record a reading.
 */
export function createFocusMonitor({ state, hooks, log, now, processName, noteFocus }) {
  let nativeProbe = null
  if (typeof hooks.nativeProbe === 'function') nativeProbe = hooks.nativeProbe
  else if (hooks.nativeProbe !== false && hooks.nativeProbe !== null) {
    nativeProbe = createFocusProbe({ log, processName })
  }

  const startWatcher = () => {
    if (state.disposed || state.port === 0 || state.watcher !== undefined) return
    if (hooks.startWatcher === false) return
    if (state.watcherRestarts >= WATCHER_RESTARTS) return
    const child = startFocusStateWatcher({
      log,
      port: state.port,
      token: state.token,
      processName,
    })
    if (child === null) return
    state.watcher = child
    log.info(`foreground detection: PowerShell watcher pid=${child.pid ?? '?'}`)
    let handled = false
    const restart = (reason) => {
      if (handled) return
      handled = true
      if (state.watcher === child) state.watcher = undefined
      if (state.disposed) return
      if (state.watcherRestarts >= WATCHER_RESTARTS) {
        log.warn(`foreground watcher stopped (${reason}); using one-shot probes`)
        return
      }
      state.watcherRestarts += 1
      const timer = setTimeout(startWatcher, 3000)
      if (typeof timer.unref === 'function') timer.unref()
      state.restartTimer = timer
    }
    child.once('error', (error) => {
      log.warn('foreground watcher failed', error)
      restart('error')
    })
    child.once('exit', (code) => {
      log.debug(`foreground watcher exited code=${code}`)
      restart('exit')
    })
  }

  let disableNative = () => {}

  /**
   * Read the native probe.
   * @returns true/false when the answer is trustworthy, null otherwise. A failed
   *          query keeps the last known state; three failures fall back.
   */
  const readNative = () => {
    if (nativeProbe === null) return null
    let result
    try {
      result = nativeProbe()
    } catch (error) {
      log.warn('foreground probe threw', error)
      result = { ok: false }
    }
    if (result === true || result === false) {
      state.nativeFailures = 0
      noteFocus(result)
      return result
    }
    if (result !== null && typeof result === 'object' && result.ok === true) {
      state.nativeFailures = 0
      noteFocus(result.focused === true)
      return result.focused === true
    }
    state.nativeFailures += 1
    log.debug(`foreground probe could not determine state (${state.nativeFailures}/${NATIVE_FAILURE_LIMIT})`)
    if (state.nativeFailures >= NATIVE_FAILURE_LIMIT) {
      log.warn('foreground probe failed repeatedly; falling back to the PowerShell watcher')
      disableNative()
    }
    return null
  }

  disableNative = () => {
    if (state.poller !== undefined) {
      clearInterval(state.poller)
      state.poller = undefined
    }
    nativeProbe = null
    startWatcher()
  }

  const startNativePolling = () => {
    if (state.disposed || nativeProbe === null) return
    log.info(`foreground detection: koffi polling every ${POLL_INTERVAL_MS} ms`)
    readNative()
    if (nativeProbe === null) return
    const timer = setInterval(readNative, POLL_INTERVAL_MS)
    if (typeof timer.unref === 'function') timer.unref()
    state.poller = timer
  }

  /** Begin monitoring; tests drive state through `probeForeground` instead. */
  const start = () => {
    if (state.disposed) return
    if (typeof hooks.probeForeground === 'function') return
    if (nativeProbe !== null) {
      startNativePolling()
      return
    }
    startWatcher()
  }

  /** Whether the app window owns the foreground; unknown means "assume yes". */
  const resolveFocused = async () => {
    if (state.disposed) return true
    if (typeof hooks.probeForeground === 'function') {
      try {
        return (await hooks.probeForeground()) !== false
      } catch (error) {
        log.warn('injected foreground probe failed; assuming focused', error)
        return true
      }
    }
    if (nativeProbe !== null) {
      const value = readNative()
      if (value !== null) return value
    }
    if (state.focusAt !== 0 && now() - state.focusAt <= FOCUS_STALE_MS) return state.focused === true
    const probed = await probeFocusOnce({ log, processName })
    if (probed === null) {
      log.warn('foreground state is unknown; assuming the window is focused')
      return true
    }
    noteFocus(probed)
    return probed
  }

  const stop = () => {
    if (state.poller !== undefined) {
      clearInterval(state.poller)
      state.poller = undefined
    }
    if (state.restartTimer !== undefined) {
      clearTimeout(state.restartTimer)
      state.restartTimer = undefined
    }
    if (state.watcher !== undefined) {
      try {
        state.watcher.kill()
      } catch {
        // ignore
      }
      state.watcher = undefined
    }
  }

  return { start, resolveFocused, stop }
}
