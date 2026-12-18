/**
 * Configuration model for the approval toast bridge — the single source of
 * truth for every configurable field.
 *
 * `SETTINGS` drives three derived artifacts so they can never drift:
 * - `DEFAULT_CONFIG` (activation-time defaults),
 * - `normalizeConfig()` (defensive coercion of whatever the Host passed),
 * - the Loader row `Config` schema in `./schema.js` (default + volatility).
 *
 * Fields are plain values at activation except the `.volatile()` switches,
 * which arrive as cosmokit `Volatile` references and are unwrapped by
 * `liveConfig()` on each decision.
 */

const MIN_TIMEOUT_MINUTES = 0.05
const MAX_TIMEOUT_MINUTES = 24 * 60

export const TURN_MODES = Object.freeze(['always', 'unfocused', 'off'])
export const LOCALES = Object.freeze(['auto', 'zh', 'en'])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Read a cosmokit `Volatile` reference, or return a plain value unchanged. */
export function unwrapVolatile(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    try {
      return value.get()
    } catch {
      return undefined
    }
  }
  return value
}

/** Accept real booleans plus the string/number forms YAML and env vars produce. */
export function normalizeBoolean(value, fallback) {
  if (typeof value === 'boolean') return value
  if (value === 1 || value === 0) return value === 1
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (text === 'true' || text === '1' || text === 'on' || text === 'yes') return true
    if (text === 'false' || text === '0' || text === 'off' || text === 'no') return false
  }
  return fallback
}

export function normalizeTurns(value) {
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (TURN_MODES.includes(text)) return text
  }
  return 'unfocused'
}

export function normalizeTimeoutMinutes(value) {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof number !== 'number' || !Number.isFinite(number) || number <= 0) return 10
  return Math.min(MAX_TIMEOUT_MINUTES, Math.max(MIN_TIMEOUT_MINUTES, number))
}

export function normalizeLocale(value) {
  if (typeof value !== 'string') return 'auto'
  const text = value.trim().toLowerCase()
  if (LOCALES.includes(text)) return text
  // Be forgiving about full tags such as `zh-CN` or `en-US` in a loader row.
  if (text.startsWith('zh')) return 'zh'
  if (text.startsWith('en')) return 'en'
  return 'auto'
}

/**
 * Every configurable field, its default, whether the settings page may edit it
 * live, and how a raw value is coerced. `schema.js` turns the same table into a
 * Schemastery object, so defaults live here only.
 *
 * Field documentation lives in README.md; keep both in sync.
 */
export const SETTINGS = Object.freeze({
  /** Take over approval requests while the window is in the background. */
  approval: Object.freeze({ type: 'boolean', default: true, volatile: true, normalize: (v) => normalizeBoolean(v, true) }),
  /** Post a notification when DSH asks the user a question in the background. */
  questions: Object.freeze({ type: 'boolean', default: true, volatile: true, normalize: (v) => normalizeBoolean(v, true) }),
  /** Post a notification when a background job settles. */
  jobs: Object.freeze({ type: 'boolean', default: true, volatile: true, normalize: (v) => normalizeBoolean(v, true) }),
  /** Turn-end notifications: always, only while unfocused, or never. */
  turns: Object.freeze({ type: 'string', default: 'unfocused', volatile: true, normalize: normalizeTurns }),
  /** Flash the taskbar button while a notification is unread in the background. */
  flash: Object.freeze({ type: 'boolean', default: true, volatile: true, normalize: (v) => normalizeBoolean(v, true) }),
  /** Post a completion notification when a subagent finishes a task. */
  subagents: Object.freeze({ type: 'boolean', default: false, volatile: true, normalize: (v) => normalizeBoolean(v, false) }),
  /** Show the summed plan progress on the taskbar button while in the background. */
  progress: Object.freeze({ type: 'boolean', default: true, volatile: true, normalize: (v) => normalizeBoolean(v, true) }),
  /** Hand an unanswered approval toast back to the in-app card after this long. */
  timeoutMinutes: Object.freeze({ type: 'number', default: 10, volatile: false, normalize: (v) => normalizeTimeoutMinutes(v) }),
  /** Toast copy language; `auto` follows the runtime locale. */
  locale: Object.freeze({ type: 'string', default: 'auto', volatile: false, normalize: (v) => normalizeLocale(v) }),
})

/** Activation-time defaults derived from {@link SETTINGS}. */
export const DEFAULT_CONFIG = Object.freeze(Object.fromEntries(
  Object.entries(SETTINGS).map(([key, field]) => [key, field.default]),
))

/**
 * Turn an arbitrary config object into the supported fields.
 * @param raw - the Host-provided config (may be undefined, null, or garbage).
 * @returns a fresh, fully populated config object.
 */
export function normalizeConfig(raw) {
  const source = isRecord(raw) ? raw : {}
  const config = {}
  for (const [key, field] of Object.entries(SETTINGS)) {
    config[key] = field.normalize(unwrapVolatile(source[key]))
  }
  return config
}

/**
 * Read the current configuration, including live volatile fields.
 * @param raw - the config object the Host handed to `apply()`.
 * @returns a fresh normalized snapshot; call again to observe later edits.
 */
export function liveConfig(raw) {
  return normalizeConfig(raw)
}
