/**
 * Read-only helpers over a Session, shared by the notification builders.
 * Kept dependency-light so they can be unit-tested without the Host.
 */
import { clip } from './toast.js'

/** Session title service is optional: never let its absence affect a turn. */
export function readSessionTitle(ctx, session) {
  try {
    if (typeof ctx?.get !== 'function') return ''
    const service = ctx.get('sessionTitle')
    if (service === null || service === undefined) return ''
    const value = typeof service.get === 'function' ? service.get(session) : service
    if (typeof value === 'string') return value.trim()
    const title = value?.title
    return typeof title === 'string' ? title.trim() : ''
  } catch {
    return ''
  }
}

/** Last path segment of the session workspace, or the empty string. */
export function workspaceName(session) {
  const cwd = session?.header?.cwd
  if (typeof cwd !== 'string' || cwd === '') return ''
  const parts = cwd.split(/[\\/]/).filter((part) => part !== '')
  return parts.length === 0 ? '' : parts[parts.length - 1]
}

/** First text of one assistant message, used as the completion preview. */
export function assistantPreview(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const text = content
    .filter((block) => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
  return clip(text, 160)
}

/** Whether this session is a delegated subagent. */
export function isSubagentSession(session) {
  return session?.header?.origin === 'subagent'
}

/**
 * Session id of the delegating parent, used to aggregate subagent notices per
 * conversation. Falls back to `'root'` for older sessions without the field.
 */
export function subagentParentKey(session) {
  const parent = session?.header?.parentSession
  return typeof parent === 'string' && parent !== '' ? parent : 'root'
}

/**
 * Delegation depth written by the subagent manager (1 = delegated directly by
 * the root conversation). `undefined` for sessions that predate the field.
 */
export function subagentDepth(session) {
  const depth = session?.header?.delegationDepth
  return typeof depth === 'number' && Number.isFinite(depth) ? depth : undefined
}
