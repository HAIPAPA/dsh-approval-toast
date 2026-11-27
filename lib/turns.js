/**
 * Turn and subagent completion notices.
 *
 * Main-conversation turns post one toast per finished turn (throttled per
 * session). Delegated subagents are aggregated: consecutive subagent completions
 * under the same parent conversation are coalesced into a single toast, so a
 * fan-out of many children cannot flood the notification center.
 */
import { buildTurnMeta, subagentSummaryBody, subagentSummaryTitle, turnTitle } from './strings.js'
import { buildUrl, turnXml } from './toast.js'
import {
  assistantPreview, isSubagentSession, readSessionTitle, subagentDepth,
  subagentParentKey, workspaceName,
} from './session-info.js'

/** At most one main-turn toast per session in this window. */
const TURN_THROTTLE_MS = 3_000
/** Wait this long after the last subagent completion before posting the summary. */
const SUBAGENT_DEBOUNCE_MS = 800
/** Ignore repeated completions from one subagent session within this window. */
const SUBAGENT_COOLDOWN_MS = 30_000

/**
 * @param {object} options
 * @param {object} options.ctx Host context (for the session title service).
 * @param {object} options.state shared runtime state (`disposed`, `port`, `protocolReady`, `token`).
 * @param {()=>object} options.settings live config snapshot.
 * @param {object} options.log logger.
 * @param {object} options.strings copy table.
 * @param {string} options.locale resolved copy language.
 * @param {()=>number} options.now clock.
 * @param {(xml:string,tag:string)=>Promise<boolean>} options.showToast toast deliverer.
 * @param {(tag:string)=>void} options.remember remember a shown tag.
 * @param {(kind:string,durationMs:number)=>void} options.flashFor taskbar pulse.
 * @param {()=>Promise<boolean>} options.resolveFocused foreground policy.
 */
export function createTurnNotifier({
  ctx, state, settings, log, strings, locale, now, showToast, remember, flashFor, resolveFocused,
}) {
  /** Per-session in-progress turn: start time and last assistant preview. */
  const turns = new Map()
  /** Last main-turn toast time per session, for throttling. */
  const lastTurnToastAt = new Map()
  /** Last subagent notice time per subagent session, for de-duplication. */
  const lastSubagentNoticeAt = new Map()
  /** Pending subagent aggregates keyed by parent conversation id. */
  const aggregates = new Map()

  const trimMap = (map) => {
    if (map.size <= 500) return
    const oldest = map.keys().next()
    if (oldest.done !== true) map.delete(oldest.value)
  }

  const showTurn = async ({ session, event, turn, kind, sessionId, subagent }) => {
    const turnNumber = event?.data?.turn
    const durationMs = typeof turn?.startedAt === 'number' ? Math.max(0, now() - turn.startedAt) : 0
    const meta = buildTurnMeta(locale, {
      title: readSessionTitle(ctx, session),
      turn: turnNumber,
      durationMs,
      workspace: workspaceName(session),
    })
    const preview = typeof turn?.preview === 'string' ? turn.preview : ''
    const body = preview === ''
      ? (meta === '' ? strings.turnFallback : meta)
      : (meta === '' ? preview : `${preview}\n${meta}`)
    const focusUrl = buildUrl('focus', { port: state.port, token: state.token, id: 'turn' })
    const tag = `turn${String(sessionId).slice(-24)}${turnNumber ?? ''}`
    let shown = false
    try {
      shown = (await showToast(turnXml({
        strings,
        title: turnTitle(kind, locale, subagent === true),
        body,
        focusUrl,
      }), tag)) === true
    } catch (error) {
      log.warn('turn toast failed', error)
    }
    if (shown) remember(tag)
    if (shown) flashFor('turn', 8_000)
    log.info(`turn toast session=${String(sessionId).slice(-8)} turn=${turnNumber ?? '-'} kind=${kind} shown=${shown}`)
  }

  const deliverTurn = async (session, event, turn, kind, sessionId, subagent, mode) => {
    try {
      if (mode === 'unfocused') {
        const focused = await resolveFocused()
        if (focused) {
          log.debug('turn toast skipped: window is focused')
          return
        }
      }
      if (state.disposed || state.port === 0 || state.protocolReady !== true) return
      lastTurnToastAt.set(sessionId, now())
      trimMap(lastTurnToastAt)
      await showTurn({ session, event, turn, kind, sessionId, subagent })
    } catch (error) {
      log.warn('turn notification failed', error)
    }
  }

  const scheduleAggregate = (key, agg) => {
    if (agg.timer !== undefined) clearTimeout(agg.timer)
    const timer = setTimeout(() => { void flushAggregate(key) }, SUBAGENT_DEBOUNCE_MS)
    if (typeof timer.unref === 'function') timer.unref()
    agg.timer = timer
  }

  const flushAggregate = async (key) => {
    const agg = aggregates.get(key)
    if (agg === undefined) return
    aggregates.delete(key)
    if (state.disposed) return
    try {
      const live = settings()
      if (live.subagents !== true) return
      const mode = live.turns === 'off' ? 'unfocused' : live.turns
      if (mode === 'unfocused') {
        const focused = await resolveFocused()
        if (focused) {
          log.debug('subagent toast skipped: window is focused')
          return
        }
      }
      if (state.port === 0 || state.protocolReady !== true) return
      const title = agg.count > 1
        ? subagentSummaryTitle(agg.count, locale)
        : turnTitle('completed', locale, true)
      const body = agg.count > 1
        ? (subagentSummaryBody(agg.titles, locale) || strings.turnFallback)
        : (agg.previews[0] || agg.titles[0] || strings.turnFallback)
      const focusUrl = buildUrl('focus', { port: state.port, token: state.token, id: 'subagent' })
      const tag = `subagent${String(key).slice(-20)}`
      let shown = false
      try {
        shown = (await showToast(turnXml({ strings, title, body, focusUrl }), tag)) === true
      } catch (error) {
        log.warn('subagent toast failed', error)
      }
      if (shown) remember(tag)
      if (shown) flashFor('turn', 8_000)
      log.info(`subagent toast parent=${String(key).slice(-8)} count=${agg.count} shown=${shown}`)
    } catch (error) {
      log.warn('subagent notification failed', error)
    }
  }

  /**
   * Record one subagent completion into its parent's aggregate. Only top-level
   * subagents count (a nested child's completion is represented by its
   * delegating parent), and one subagent session notices at most once per
   * cooldown.
   */
  const onSubagentTurnEnd = ({ session, turn, kind, sessionId }) => {
    if (kind === 'forked' || kind === 'interrupted') return
    if (state.port === 0 || state.protocolReady !== true) return
    const depth = subagentDepth(session)
    if (depth !== undefined && depth > 1) return
    const last = lastSubagentNoticeAt.get(sessionId) ?? 0
    if (now() - last < SUBAGENT_COOLDOWN_MS) {
      log.debug('subagent notice de-duplicated')
      return
    }
    lastSubagentNoticeAt.set(sessionId, now())
    trimMap(lastSubagentNoticeAt)

    const key = subagentParentKey(session)
    const agg = aggregates.get(key) ?? { key, count: 0, titles: [], previews: [], timer: undefined }
    agg.count += 1
    const title = readSessionTitle(ctx, session)
    if (title !== '') agg.titles.push(title)
    const preview = typeof turn?.preview === 'string' ? turn.preview : ''
    if (preview !== '') agg.previews.push(preview)
    aggregates.set(key, agg)
    scheduleAggregate(key, agg)
  }

  const handleSessionEvent = (session, event) => {
    try {
      if (state.disposed) return
      const sessionId = typeof session?.id === 'string' ? session.id : ''
      if (sessionId === '') return
      const type = event?.type
      if (type === 'turn/start') {
        turns.set(sessionId, { startedAt: now(), preview: '' })
        return
      }
      if (type === 'assistant/message') {
        const turn = turns.get(sessionId)
        if (turn === undefined) return
        const preview = assistantPreview(event?.message)
        if (preview !== '') turn.preview = preview
        return
      }
      if (type !== 'turn/end') return
      const turn = turns.get(sessionId)
      turns.delete(sessionId)
      const live = settings()

      if (isSubagentSession(session)) {
        // Subagent completion notices are opt-in and off by default.
        if (live.subagents !== true) return
        onSubagentTurnEnd({
          session, turn, sessionId,
          kind: event?.data?.reason?.kind ?? 'completed',
        })
        return
      }

      if (live.turns === 'off') return
      const kind = event?.data?.reason?.kind ?? 'completed'
      if (kind === 'forked' || kind === 'interrupted') return
      if (state.port === 0 || state.protocolReady !== true) return
      const last = lastTurnToastAt.get(sessionId) ?? 0
      if (now() - last < TURN_THROTTLE_MS) {
        log.debug('turn toast throttled')
        return
      }
      void deliverTurn(session, event, turn, kind, sessionId, false, live.turns)
    } catch (error) {
      log.warn('turn notification failed', error)
    }
  }

  const dispose = () => {
    for (const agg of aggregates.values()) {
      if (agg.timer !== undefined) clearTimeout(agg.timer)
    }
    aggregates.clear()
    turns.clear()
    lastTurnToastAt.clear()
    lastSubagentNoticeAt.clear()
  }

  return { handleSessionEvent, dispose }
}
