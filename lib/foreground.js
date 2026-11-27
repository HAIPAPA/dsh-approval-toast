/**
 * Foreground-window detection.
 *
 * Primary strategy: call Win32 directly through koffi (the N-API FFI shipped
 * with the DeepSeek Harness runtime). A poll costs ~0.05-0.1 ms, so a Node timer
 * every 600 ms is enough and no long-lived PowerShell process is needed.
 *
 * Fallbacks, in order:
 * 1. `focus-state.ps1` (one long-lived process reporting transitions over the
 *    loopback endpoint) when koffi cannot be loaded, or after three consecutive
 *    native query failures;
 * 2. `focus.ps1` (one-shot probe) when no watcher reading is fresh;
 * 3. "assume focused" in `index.js`, which hands the request to the in-app card
 *    instead of swallowing it.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { FOCUS_SCRIPT, FOCUS_STATE_SCRIPT, POWERSHELL } from './paths.js'
import { runPowerShellFile } from './ps.js'

const require = createRequire(import.meta.url)

/** How far up from the executable we look for the unpacked runtime. */
const MAX_ANCESTOR_LEVELS = 8
/** Compared against the executable basename, which includes the extension. */
const DEFAULT_TARGET = 'deepseek harness.exe'

function addCandidate(found, path) {
  if (typeof path !== 'string' || path === '') return
  if (found.includes(path)) return
  try {
    if (existsSync(path)) found.push(path)
  } catch {
    // ignore unreadable candidates
  }
}

/**
 * Possible koffi locations, in priority order:
 * 1. `<process.resourcesPath>/app.asar.unpacked/dsh/node_modules/koffi`;
 * 2. `<dir>/resources/app.asar.unpacked/...` and `<dir>/app.asar.unpacked/...`
 *    for each of the first 8 ancestors of the executable;
 * 3. the same layouts under `DSH_INSTALL_DIR` (non-Electron processes);
 * 4. the bare `koffi` specifier, resolved from this module.
 */
export function koffiCandidates({ env = process.env, execPath = process.execPath, resourcesPath = process.resourcesPath } = {}) {
  const found = []
  if (typeof resourcesPath === 'string' && resourcesPath !== '') {
    addCandidate(found, join(resourcesPath, 'app.asar.unpacked', 'dsh', 'node_modules', 'koffi'))
  }
  let dir = typeof execPath === 'string' && execPath !== '' ? dirname(execPath) : ''
  for (let level = 0; level < MAX_ANCESTOR_LEVELS && dir !== ''; level += 1) {
    addCandidate(found, join(dir, 'resources', 'app.asar.unpacked', 'dsh', 'node_modules', 'koffi'))
    addCandidate(found, join(dir, 'app.asar.unpacked', 'dsh', 'node_modules', 'koffi'))
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  let installDir = typeof env.DSH_INSTALL_DIR === 'string' ? env.DSH_INSTALL_DIR : ''
  for (let level = 0; level < MAX_ANCESTOR_LEVELS && installDir !== ''; level += 1) {
    addCandidate(found, join(installDir, 'app.asar.unpacked', 'dsh', 'node_modules', 'koffi'))
    addCandidate(found, join(installDir, 'resources', 'app.asar.unpacked', 'dsh', 'node_modules', 'koffi'))
    const parent = dirname(installDir)
    if (parent === installDir) break
    installDir = parent
  }
  return found
}

function normalizeTarget(processName) {
  const value = String(processName ?? '').trim().toLowerCase()
  if (value === '') return DEFAULT_TARGET
  return value.endsWith('.exe') ? value : `${value}.exe`
}

/** Load koffi from the first candidate that resolves; null when none does. */
export function loadKoffi({ log, env, execPath, resourcesPath }) {
  for (const candidate of koffiCandidates({ env, execPath, resourcesPath })) {
    try {
      return { koffi: require(candidate), source: candidate }
    } catch (error) {
      log?.debug?.(`foreground: koffi load failed at ${candidate}`, error)
    }
  }
  try {
    return { koffi: require('koffi'), source: 'koffi' }
  } catch (error) {
    log?.debug?.('foreground: bare koffi specifier is not resolvable', error)
    return null
  }
}

/**
 * Build a synchronous probe when koffi is usable.
 * @returns `() => ({ ok: true, focused: boolean } | { ok: false })`, or null when
 *          the native path is unavailable.
 *
 * `ok: false` means "could not determine" (OpenProcess denied, query failed);
 * callers must keep the previous state instead of treating it as unfocused.
 */
export function createFocusProbe({ log, processName = 'DeepSeek Harness', env, execPath, resourcesPath } = {}) {
  const loaded = loadKoffi({ log, env, execPath, resourcesPath })
  if (loaded === null) {
    log?.info?.('foreground: koffi unavailable; falling back to the PowerShell watcher')
    return null
  }
  const target = normalizeTarget(processName)
  try {
    const user32 = loaded.koffi.load('user32.dll')
    const kernel32 = loaded.koffi.load('kernel32.dll')
    // Pointers come back as BigInt in koffi 3; `!hwnd` covers both 0 and 0n.
    const GetForegroundWindow = user32.func('void *GetForegroundWindow()')
    const GetWindowThreadProcessId = user32.func('uint32 GetWindowThreadProcessId(void *hWnd, _Out_ uint32 *lpdwProcessId)')
    const OpenProcess = kernel32.func('void *OpenProcess(uint32 dwDesiredAccess, bool bInheritHandle, uint32 dwProcessId)')
    const QueryFullProcessImageNameW = kernel32.func('bool QueryFullProcessImageNameW(void *hProcess, uint32 dwFlags, _Out_ uint16 *lpExeName, _Inout_ uint32 *lpdwSize)')
    const CloseHandle = kernel32.func('bool CloseHandle(void *hObject)')

    const pidBuffer = new Uint32Array(1)
    const nameBuffer = new Uint16Array(32768)
    const sizeBuffer = new Uint32Array(1)

    const probe = () => {
      const hwnd = GetForegroundWindow()
      if (!hwnd) return { ok: true, focused: false }
      pidBuffer[0] = 0
      GetWindowThreadProcessId(hwnd, pidBuffer)
      const pid = pidBuffer[0]
      if (pid === 0) return { ok: false }
      const handle = OpenProcess(0x1000, false, pid) // PROCESS_QUERY_LIMITED_INFORMATION
      if (!handle) return { ok: false }
      try {
        sizeBuffer[0] = nameBuffer.length
        const queried = QueryFullProcessImageNameW(handle, 0, nameBuffer, sizeBuffer)
        if (queried !== true) return { ok: false }
        const length = sizeBuffer[0]
        if (!Number.isInteger(length) || length <= 1) return { ok: false }
        const bytes = Math.min(length * 2, nameBuffer.length * 2)
        const full = Buffer.from(nameBuffer.buffer, 0, bytes).toString('utf16le').replace(/\0+$/, '')
        const base = full.slice(Math.max(full.lastIndexOf('\\'), full.lastIndexOf('/')) + 1).toLowerCase()
        if (base === '') return { ok: false }
        return { ok: true, focused: base === target }
      } finally {
        try {
          CloseHandle(handle)
        } catch {
          // ignore
        }
      }
    }
    log?.info?.(`foreground: koffi loaded from ${loaded.source}`)
    return probe
  } catch (error) {
    log?.warn?.('foreground: koffi Win32 bindings failed', error)
    return null
  }
}

/**
 * One-shot fallback probe through `focus.ps1`.
 * @returns true/false when the script answered, null when it could not tell.
 */
export async function probeFocusOnce({ log, processName = 'DeepSeek Harness' } = {}) {
  const result = await runPowerShellFile(FOCUS_SCRIPT, ['-ProcessName', processName], 8_000)
  if (result.ok) return true
  if (result.code === 1) return false
  log?.debug?.('foreground: one-shot probe was inconclusive', result.error)
  return null
}

/**
 * Start the long-lived PowerShell watcher used when koffi is unavailable.
 * The token travels in the environment, never on the command line, so process
 * listings cannot recover it.
 * @returns the child process, or null when it could not be spawned.
 */
export function startFocusStateWatcher({ log, port, token, processName = 'DeepSeek Harness' } = {}) {
  if (typeof port !== 'number' || port <= 0) return null
  try {
    return spawn(POWERSHELL, [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      FOCUS_STATE_SCRIPT,
      '-Port', String(port),
      '-ProcessName', processName,
    ], {
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env, DSH_APPROVAL_TOAST_TOKEN: String(token ?? '') },
    })
  } catch (error) {
    log?.warn?.('foreground: PowerShell watcher could not start', error)
    return null
  }
}