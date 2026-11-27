/**
 * Rotating diagnostic log.
 *
 * Two hard rules:
 * - logging must never break the Host, so every filesystem call is guarded;
 * - the per-run approval token must never reach the file or the Host logger, so
 *   every line passes through `redact()` before it is written.
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

/** Rotate once the active file reaches this size; the old file becomes `.1`. */
export const MAX_LOG_BYTES = 256 * 1024
const MAX_LINE_CHARS = 2000
const REDACTED = '[redacted]'

/**
 * Remove secrets from one log line. The plugin must not log the loopback token
 * (or anything that looks like one), even when an error message happens to
 * contain a URL that carries it.
 */
export function redact(text) {
  let value = String(text ?? '')
  // Query parameters such as `?t=<token>&i=3` or `token=<token>`.
  value = value.replace(/([?&](?:t|token)=)[^&\s"'<>]+/gi, `$1${REDACTED}`)
  // Key/value pairs used by ad-hoc diagnostics.
  value = value.replace(/(\btoken\b\s*[=:]\s*)["']?[^\s"',;]+["']?/gi, `$1${REDACTED}`)
  // The approval token is 36 hex characters; longer hashes are secrets too.
  value = value.replace(/\b[0-9a-f]{32,}\b/gi, REDACTED)
  return value
}

function formatError(error) {
  if (error === undefined || error === null) return ''
  if (error instanceof Error) {
    const code = typeof error.code === 'string' ? ` (${error.code})` : ''
    return `${error.name}: ${error.message}${code}`
  }
  return String(error)
}

/**
 * @param options.file - absolute log path; empty or missing disables the file.
 * @param options.maxBytes - rotation threshold (tests use a small value).
 * @param options.debug - whether `debug()` lines are kept.
 * @param options.now - clock returning a Date (tests only).
 * @param options.sink - optional `(level, message, error)` bridge to ctx.logger.
 */
export function createLogger({ file, maxBytes = MAX_LOG_BYTES, debug = false, now = () => new Date(), sink } = {}) {
  const enabled = typeof file === 'string' && file !== ''
  const limit = typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : MAX_LOG_BYTES
  let prepared = false

  const rotate = () => {
    try {
      rmSync(`${file}.1`, { force: true })
      renameSync(file, `${file}.1`)
    } catch {
      // Rotation is best-effort: a locked file must not break a toast.
    }
  }

  const append = (line) => {
    if (!enabled) return
    try {
      if (!prepared) {
        mkdirSync(dirname(file), { recursive: true })
        prepared = true
      }
      // Rotate before the append would push the file past the limit, so the
      // active file never exceeds it (one very long line aside).
      if (existsSync(file) && statSync(file).size + Buffer.byteLength(line, 'utf8') + 1 > limit) rotate()
      appendFileSync(file, `${line}\n`, 'utf8')
    } catch {
      // Never let logging take the plugin down.
    }
  }

  const emit = (level, message, error) => {
    if (level === 'debug' && !debug) return
    const text = redact(message)
    const suffix = error === undefined ? '' : ` | ${redact(formatError(error))}`
    let line = `${now().toISOString()} ${level.toUpperCase()} ${text}${suffix}`
    if (line.length > MAX_LINE_CHARS) line = `${line.slice(0, MAX_LINE_CHARS - 1)}…`
    append(line)
    if (typeof sink === 'function') {
      try {
        // Hand the Host a redacted copy: its logger may keep the error object,
        // and a URL with the loopback token must not survive in any sink.
        const safeError = error === undefined ? undefined : new Error(redact(formatError(error)))
        sink(level, text, safeError)
      } catch {
        // The Host logger may be gone during shutdown.
      }
    }
    if (debug) {
      try {
        console.log(`[approval-toast] ${line}`)
      } catch {
        // ignore
      }
    }
  }

  return {
    file,
    debug: (message, error) => emit('debug', message, error),
    info: (message, error) => emit('info', message, error),
    warn: (message, error) => emit('warn', message, error),
    error: (message, error) => emit('error', message, error),
  }
}