/**
 * Approval takeover: while the window is unfocused, claim an approval request
 * and answer it from a toast with «Allow once / Deny» buttons. Every failure
 * path calls `next()` so the in-app card always remains the authoritative
 * fallback.
 */
import { approvalXml, buildUrl } from './toast.js'

/**
 * @param {object} options
 * @param {object} options.state shared runtime state (`pending`, `recent`, `nextId`, `port`, `protocolReady`, `disposed`, `token`).
 * @param {()=>object} options.settings live config snapshot.
 * @param {object} options.log logger.
 * @param {object} options.strings copy table.
 * @param {number} options.approvalTimeoutMs unanswered-toast deadline.
 * @param {(xml:string,tag:string)=>Promise<boolean>} options.showToast toast deliverer.
 * @param {(tag:string)=>Promise<void>} options.dismissToast toast remover.
 * @param {()=>Promise<boolean>} options.resolveFocused foreground policy.
 * @param {{stop:(reason:string)=>void}} options.attention taskbar flash facade.
 * @param {(tag:string)=>void} options.remember remember a shown tag.
 * @param {(kind:string,durationMs:number)=>void} options.flashFor taskbar pulse.
 */
export function createApprovalController({
  state, settings, log, strings, approvalTimeoutMs,
  showToast, dismissToast, resolveFocused, attention, remember, flashFor,
}) {
  /** Resolve one pending approval; unknown ids are ignored. */
  const settle = (id, decision) => {
    const entry = state.pending.get(id)
    if (entry === undefined) return false
    state.pending.delete(id)
    if (entry.timer !== undefined) clearTimeout(entry.timer)
    if (entry.signal !== undefined && typeof entry.signal.removeEventListener === 'function') {
      try {
        entry.signal.removeEventListener('abort', entry.onAbort)
      } catch {
        // ignore
      }
    }
    const index = state.recent.indexOf(entry.tag)
    if (index !== -1) state.recent.splice(index, 1)
    void Promise.resolve(dismissToast(entry.tag)).catch(() => {})
    entry.resolve(decision)
    // The pending request is gone: stop pulsing the taskbar for it.
    if (state.pending.size === 0) attention.stop('settled')
    return true
  }

  /** Hand every pending approval back to the in-app card. */
  const settleAll = (decision) => {
    for (const id of [...state.pending.keys()]) settle(id, decision)
  }

  const showApproval = async (id, request) => {
    const urls = {
      focus: buildUrl('focus', { port: state.port, token: state.token, id }),
      allow: buildUrl('allow', { port: state.port, token: state.token, id }),
      deny: buildUrl('deny', { port: state.port, token: state.token, id }),
    }
    const tag = `ap${id}`
    let shown = false
    try {
      shown = (await showToast(approvalXml({ strings, request, urls }), tag)) === true
    } catch (error) {
      log.warn('approval toast failed', error)
    }
    if (shown) remember(tag)
    else log.debug(`approval toast id=${id} could not be shown`)
    // Pulse the taskbar until the request is answered, the window is focused
    // or the approval times out.
    if (shown) flashFor('approval', approvalTimeoutMs)
    return shown
  }

  const handle = async (request, next) => {
    const proceed = () => (typeof next === 'function' ? next() : undefined)
    let pendingId
    try {
      if (settings().approval !== true) return proceed()
      if (state.disposed || state.port === 0 || state.protocolReady !== true) {
        log.debug(`approval pass-through port=${state.port} ready=${state.protocolReady} disposed=${state.disposed}`)
        return proceed()
      }
      const focused = await resolveFocused()
      if (focused) return proceed()

      const id = String(++state.nextId)
      pendingId = id
      const tag = `ap${id}`
      let resolveDecision
      const decision = new Promise((resolve) => {
        resolveDecision = resolve
      })
      const entry = {
        tag,
        resolve: resolveDecision,
        timer: undefined,
        signal: undefined,
        onAbort: undefined,
      }
      state.pending.set(id, entry)
      entry.timer = setTimeout(() => settle(id, 'focus'), approvalTimeoutMs)
      if (typeof entry.timer.unref === 'function') entry.timer.unref()

      const signal = request?.signal
      if (signal !== null && signal !== undefined && typeof signal.addEventListener === 'function') {
        if (signal.aborted === true) {
          settle(id, 'focus')
        } else {
          entry.signal = signal
          entry.onAbort = () => settle(id, 'focus')
          signal.addEventListener('abort', entry.onAbort, { once: true })
        }
      }

      log.debug(`approval claimed id=${id}`)
      const shown = await showApproval(id, request)
      if (!state.pending.has(id)) {
        // The request was settled (return to app, timeout, abort) while the
        // toast was being posted; make sure a late toast does not linger.
        if (shown) void Promise.resolve(dismissToast(tag)).catch(() => {})
        return proceed()
      }
      if (!shown) settle(id, 'focus')

      const choice = await decision
      if (choice === 'allow') return 'allowed-once'
      if (choice === 'deny') return 'rejected'
      return proceed()
    } catch (error) {
      // A request that was already claimed must not be left dangling.
      if (pendingId !== undefined) settle(pendingId, 'focus')
      log.warn('approval notification failed; using the in-app card', error)
      return proceed()
    }
  }

  return { handle, settle, settleAll }
}
