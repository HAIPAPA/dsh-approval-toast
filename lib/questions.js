/**
 * Question prompts.
 *
 * When the model calls `ask_user_question` while the Harness window is in the
 * background, post an informational toast so the question is visible from
 * anywhere. The request is never claimed: the handler always calls `next()`, so
 * the in-app question card (or any other answerer) stays the authoritative
 * answer path. The toast is dismissed as soon as the request settles — an
 * answer in the app, a timeout or an abort must not leave a stale prompt in
 * Action Center.
 *
 * The question request travels on the `user-questions/request` waterfall, the
 * same seam `ask_user_question` and the plan-review/approval presentations use.
 */
import { buildQuestionBody, buildQuestionTitle } from './strings.js'
import { readSessionTitle, workspaceName } from './session-info.js'
import { buildUrl, turnXml } from './toast.js'

/** A question can wait indefinitely; a bounded pulse is enough to notice it. */
const QUESTION_FLASH_MS = 60_000

/**
 * @param {object} options
 * @param {object} options.ctx Host context (for the session title service).
 * @param {object} options.state shared runtime state (`disposed`, `port`, `protocolReady`, `token`, `nextId`, `focused`, `recent`).
 * @param {()=>object} options.settings live config snapshot.
 * @param {object} options.log logger.
 * @param {object} options.strings copy table.
 * @param {string} options.locale resolved copy language.
 * @param {(xml:string,tag:string)=>Promise<boolean>} options.showToast toast deliverer.
 * @param {(tag:string)=>Promise<void>} options.dismissToast toast remover.
 * @param {(tag:string)=>void} options.remember remember a shown tag.
 * @param {(kind:string,durationMs:number)=>void} options.flashFor taskbar pulse.
 * @param {()=>Promise<boolean>} options.resolveFocused foreground policy.
 */
export function createQuestionNotifier({
  ctx, state, settings, log, strings, locale,
  showToast, dismissToast, remember, flashFor, resolveFocused,
}) {
  /** Requests already observed, so a repeated waterfall dispatch cannot double-notify. */
  const seen = new WeakSet()
  /** Entries whose toast may still be on screen (for disposal). */
  const active = new Set()

  const removeRecent = (tag) => {
    const index = state.recent.indexOf(tag)
    if (index !== -1) state.recent.splice(index, 1)
  }

  /**
   * The request is over (answered, timed out or aborted): remove its toast.
   * Unknown/never-shown entries are ignored.
   */
  const settle = (entry) => {
    if (entry === undefined || entry.settled) return
    entry.settled = true
    active.delete(entry)
    if (!entry.shown) return
    entry.shown = false
    removeRecent(entry.tag)
    try {
      void Promise.resolve(dismissToast(entry.tag)).catch(() => {})
    } catch {
      // Dismissal is best-effort.
    }
  }

  const notify = async (entry, request) => {
    let focused = true
    try {
      focused = (await resolveFocused()) === true
    } catch {
      // Unknown foreground state: assume focused, like the approval path.
      focused = true
    }
    if (focused || entry.settled || state.disposed) return

    const session = request?.agent?.session
    const headerTitle = typeof session?.header?.title === 'string' ? session.header.title.trim() : ''
    const label = readSessionTitle(ctx, session) || headerTitle || workspaceName(session)
    const title = buildQuestionTitle(label, locale)
    const body = buildQuestionBody(request?.questions, locale)
    const focusUrl = buildUrl('focus', { port: state.port, token: state.token, id: 'question' })
    let shown = false
    try {
      shown = (await showToast(turnXml({ strings, title, body, focusUrl }), entry.tag)) === true
    } catch (error) {
      log.warn('question toast failed', error)
    }
    if (!shown) {
      log.debug(`question toast tag=${entry.tag} could not be shown`)
      return
    }
    // The request may settle (or the plugin may stop) while the toast is being
    // posted; a late toast must not linger after the answer.
    if (entry.settled || state.disposed) {
      try {
        void Promise.resolve(dismissToast(entry.tag)).catch(() => {})
      } catch {
        // ignore
      }
      return
    }
    // The window may have returned to the foreground while the toast was posted.
    if (state.focused === true) {
      entry.shown = true
      settle(entry)
      return
    }
    entry.shown = true
    remember(entry.tag)
    flashFor('question', QUESTION_FLASH_MS)
    const count = Array.isArray(request?.questions) ? request.questions.length : 0
    log.info(`question toast tag=${entry.tag} questions=${count} shown=true`)
  }

  /**
   * Waterfall observer. `next()` runs first so the in-app card is never
   * delayed by the notification path, and its result is returned unchanged.
   */
  const handle = (request, next) => {
    const proceed = typeof next === 'function' ? next() : undefined
    try {
      if (!seen.has(request)) {
        seen.add(request)
        if (settings().questions === true
          && state.disposed !== true
          && state.port !== 0
          && state.protocolReady === true) {
          const entry = {
            tag: `q${++state.nextId}`,
            shown: false,
            settled: false,
          }
          active.add(entry)
          if (proceed !== null && typeof proceed === 'object' && typeof proceed.then === 'function') {
            const onDone = () => settle(entry)
            proceed.then(onDone, onDone)
          }
          void notify(entry, request).catch((error) => {
            log.warn('question notification failed', error)
          })
        }
      }
    } catch (error) {
      log.warn('question notification failed', error)
    }
    return proceed
  }

  return {
    handle,
    dispose: () => {
      for (const entry of [...active]) settle(entry)
      active.clear()
    },
  }
}