/**
 * AppUserModelID discovery.
 *
 * Toast notifications are only delivered for a registered AUMID. The installer
 * shortcut registers one, but its exact id depends on the build, so the plugin
 * asks the Start menu (`Get-StartApps`) once per run and keeps the constant
 * `com.deepseek.dsh` as the fallback. Discovery is asynchronous and never
 * blocks approvals.
 */
import { runPowerShellCapture } from './ps.js'

/** Fallback id of the installed DeepSeek Harness shortcut. */
export const FALLBACK_AUMID = 'com.deepseek.dsh'

/** `Name|AppID` per line, so parsing is independent of the table layout. */
export const START_APPS_COMMAND = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-StartApps | ForEach-Object { "$($_.Name)|$($_.AppID)" }'

function scoreName(name) {
  if (/uninstall/i.test(name)) return 0
  const deepseek = /deepseek/i.test(name)
  const harness = /harness/i.test(name)
  if (deepseek && harness) return 3
  if (deepseek) return 2
  if (harness) return 1
  return 0
}

/**
 * Pick the best DeepSeek/Harness entry out of `Get-StartApps` output.
 * @returns the AppID, or null when nothing matches.
 */
export function parseStartApps(output) {
  let best = null
  let bestScore = 0
  for (const rawLine of String(output ?? '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    const split = line.lastIndexOf('|')
    if (split <= 0) continue
    const name = line.slice(0, split).trim()
    const appId = line.slice(split + 1).trim()
    if (name === '') continue
    // AppIDs are opaque but always a single token; reject anything that could
    // break the PowerShell argument it is passed as later.
    if (!/^[A-Za-z0-9._~!-]{1,256}$/.test(appId)) continue
    const score = scoreName(name)
    if (score > bestScore) {
      best = appId
      bestScore = score
    }
  }
  return best
}

/**
 * Query the Start menu for the DeepSeek Harness AUMID.
 * @param options.run - injectable command runner (tests only).
 * @returns the AppID or null; never throws.
 */
export async function discoverAumid({ log, run = runPowerShellCapture } = {}) {
  try {
    const result = await run(START_APPS_COMMAND, 8_000)
    if (result?.ok !== true) {
      log?.debug?.('Get-StartApps failed', result?.error)
      return null
    }
    const appId = parseStartApps(result.stdout)
    if (appId === null) log?.debug?.('no DeepSeek/Harness entry in Get-StartApps')
    return appId
  } catch (error) {
    log?.warn?.('AUMID discovery failed', error)
    return null
  }
}