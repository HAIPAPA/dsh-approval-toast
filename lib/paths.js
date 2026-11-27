/**
 * Absolute paths for everything the plugin runs. Keeping them in one module
 * means a packaged layout only needs to know the package root.
 */
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** `lib/` directory. */
export const HERE = dirname(fileURLToPath(import.meta.url))
/** Package root (contains `index.js`, `scripts/`, `locale/`). */
export const ROOT = dirname(HERE)
export const SCRIPTS = join(ROOT, 'scripts')

export const SHOW_SCRIPT = join(SCRIPTS, 'show.ps1')
export const DISMISS_SCRIPT = join(SCRIPTS, 'dismiss.ps1')
export const DECIDE_SCRIPT = join(SCRIPTS, 'decide.ps1')
export const FOCUS_SCRIPT = join(SCRIPTS, 'focus.ps1')
export const FOCUS_STATE_SCRIPT = join(SCRIPTS, 'focus-state.ps1')

export const LAUNCHER = join(SCRIPTS, 'launcher.exe')
export const LAUNCHER_SOURCE = join(SCRIPTS, 'launcher.cs')

export const SYSTEM_ROOT = process.env.SystemRoot ?? 'C:\\Windows'
/** Windows PowerShell 5.1: the WinRT toast projection needs it. */
export const POWERSHELL = join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
/** Desktop C# compiler used only when `launcher.exe` is missing. */
export const CSC = join(SYSTEM_ROOT, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')

/** Rotating diagnostic log lives in the temp directory. */
export function defaultLogPath() {
  return join(tmpdir(), 'dsh-approval-toast.log')
}