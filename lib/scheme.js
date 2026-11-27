/**
 * `dsh-approval:` URL scheme registration.
 *
 * Toast buttons activate the scheme, so Windows starts the registered command;
 * `launcher.exe` (a tiny winexe) then runs `decide.ps1` with CreateNoWindow, so
 * activation never flashes a console. The launcher is precompiled and only built
 * with the desktop C# compiler when the binary is missing.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { CSC, DECIDE_SCRIPT, LAUNCHER, LAUNCHER_SOURCE, POWERSHELL } from './paths.js'

export const SCHEME = 'dsh-approval'

/** Rewrite `scripts/launcher.exe` from source when it is missing. */
export function ensureLauncher({ log } = {}) {
  try {
    if (existsSync(LAUNCHER)) return true
    if (!existsSync(CSC) || !existsSync(LAUNCHER_SOURCE)) {
      log?.warn?.('launcher.exe is missing and csc.exe is unavailable')
      return false
    }
    const result = spawnSync(CSC, ['/nologo', '/target:winexe', `/out:${LAUNCHER}`, LAUNCHER_SOURCE], {
      windowsHide: true,
      stdio: 'ignore',
    })
    const ok = result.status === 0 && existsSync(LAUNCHER)
    if (!ok) log?.warn?.('launcher.exe could not be compiled')
    return ok
  } catch (error) {
    log?.warn?.('launcher.exe could not be compiled', error)
    return false
  }
}

/**
 * Write the per-user protocol registration.
 * @returns whether every registry write succeeded.
 */
export function registerScheme({ log, launcher } = {}) {
  const usableLauncher = launcher === undefined ? ensureLauncher({ log }) : launcher === true
  const base = `HKCU\\Software\\Classes\\${SCHEME}`
  const command = usableLauncher
    ? `"${LAUNCHER}" "%1"`
    : `"${POWERSHELL}" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${DECIDE_SCRIPT}" "%1"`
  const writes = [
    ['add', base, '/ve', '/t', 'REG_SZ', '/d', `URL:${SCHEME}`, '/f'],
    ['add', base, '/v', 'URL Protocol', '/t', 'REG_SZ', '/d', '', '/f'],
    ['add', `${base}\\shell\\open\\command`, '/ve', '/t', 'REG_SZ', '/d', command, '/f'],
  ]
  let ok = true
  for (const args of writes) {
    try {
      const result = spawnSync('reg.exe', args, { windowsHide: true, stdio: 'ignore' })
      if (result.status !== 0) ok = false
    } catch {
      ok = false
    }
  }
  log?.[ok ? 'info' : 'warn']?.(`url scheme ${SCHEME} ${ok ? 'registered' : 'registration failed'} launcher=${usableLauncher}`)
  return ok
}