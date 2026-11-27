/**
 * The Loader row schema for the approval toast bridge.
 *
 * The schema is generated from `SETTINGS` in `./config.js`, so defaults and the
 * volatile set live in exactly one place. The volatile switches are committed
 * by the Loader in place (`loader/volatile-update`), which is why `index.js`
 * re-reads them through `liveConfig()` on every decision.
 *
 * Schemastery MUST come from DSH (`@deepseek-ai/schemastery`), not the public
 * package: only DSH's build wraps a `.volatile()` field in a cosmokit
 * `Volatile` reference while parsing, and the Loader's live-commit path walks
 * those references. `.volatile()` returns a copy, so the marked schemas are
 * collected into the object rather than called for their side effect.
 *
 * A plugin linked from outside the profile (for example
 * `%LOCALAPPDATA%\dsh-plugins`) cannot resolve the bare `@deepseek-ai/*`
 * specifier. The module is therefore required from the running DSH
 * installation's own `node_modules` (Electron reads inside `app.asar`), with the
 * bare specifier kept as a fallback for a plugin installed inside the profile.
 * If neither path works the row simply has no schema, so the plugin keeps
 * working without a configuration page.
 */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { SETTINGS } from './config.js'

/** How far up from the executable we look for the installation layout. */
const MAX_ANCESTOR_LEVELS = 8

/** `node_modules` directories that may hold DSH's bundled Schemastery. */
function nodeModulesCandidates() {
  const bases = []
  const push = (path) => {
    if (typeof path === 'string' && path !== '' && !bases.includes(path)) bases.push(path)
  }
  const resources = typeof process.resourcesPath === 'string' ? process.resourcesPath : ''
  if (resources !== '') {
    push(join(resources, 'app.asar', 'dsh', 'node_modules'))
    push(join(resources, 'app.asar.unpacked', 'dsh', 'node_modules'))
  }
  let dir = typeof process.execPath === 'string' ? dirname(process.execPath) : ''
  for (let level = 0; level < MAX_ANCESTOR_LEVELS && dir !== ''; level += 1) {
    push(join(dir, 'resources', 'app.asar', 'dsh', 'node_modules'))
    push(join(dir, 'app.asar', 'dsh', 'node_modules'))
    push(join(dir, 'resources', 'app.asar.unpacked', 'dsh', 'node_modules'))
    push(join(dir, 'app.asar.unpacked', 'dsh', 'node_modules'))
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  let install = typeof process.env.DSH_INSTALL_DIR === 'string' ? process.env.DSH_INSTALL_DIR : ''
  for (let level = 0; level < MAX_ANCESTOR_LEVELS && install !== ''; level += 1) {
    push(join(install, 'resources', 'app.asar', 'dsh', 'node_modules'))
    push(join(install, 'app.asar', 'dsh', 'node_modules'))
    push(join(install, 'resources', 'app.asar.unpacked', 'dsh', 'node_modules'))
    push(join(install, 'app.asar.unpacked', 'dsh', 'node_modules'))
    const parent = dirname(install)
    if (parent === install) break
    install = parent
  }
  return bases
}

/** Require Schemastery from one candidate base, or undefined. */
function requireFrom(base) {
  try {
    const req = createRequire(join(base, 'index.cjs'))
    const mod = req('@deepseek-ai/schemastery')
    const value = mod?.default ?? mod
    return typeof value?.object === 'function' ? value : undefined
  } catch {
    return undefined
  }
}

/** Load Schemastery from the installation, falling back to the bare specifier. */
function loadSchemastery() {
  for (const base of nodeModulesCandidates()) {
    const found = requireFrom(base)
    if (found !== undefined) return found
  }
  try {
    const mod = createRequire(import.meta.url)('@deepseek-ai/schemastery')
    const value = mod?.default ?? mod
    return typeof value?.object === 'function' ? value : undefined
  } catch {
    return undefined
  }
}

const z = loadSchemastery()

/** Base Schemastery type for one field descriptor. */
function baseSchema(type) {
  if (type === 'boolean') return z.boolean()
  if (type === 'number') return z.number()
  return z.string()
}

/** Build the field schema: default plus `.volatile()` when the settings page edits it live. */
function fieldSchema(field) {
  let schema = baseSchema(field.type).default(field.default)
  if (field.volatile === true) schema = schema.volatile()
  return schema
}

/** Loader row schema: live notification switches plus ordinary settings. */
export const Config = z === undefined
  ? undefined
  : z.object(Object.fromEntries(
    Object.entries(SETTINGS).map(([key, field]) => [key, fieldSchema(field)]),
  ))
