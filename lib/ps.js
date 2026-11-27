/**
 * Windows PowerShell helpers.
 *
 * All scripts run as hidden, non-interactive processes. The `-File` form is used
 * for bundled scripts; `runPowerShellCapture` is only for tiny inline commands
 * (the AUMID lookup) whose output we need back.
 */
import { spawn } from 'node:child_process'
import { POWERSHELL } from './paths.js'

const FILE_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File']
const COMMAND_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']

/** Kill a child without ever throwing from cleanup paths. */
function kill(child) {
  try {
    child.kill()
  } catch {
    // already gone
  }
}

function exitResult(code) {
  if (code === 0) return { ok: true, code }
  return { ok: false, code, error: new Error(`powershell exited with ${code}`) }
}

/**
 * Run one bundled script and report only its exit status.
 * @returns `{ ok, code, error? }`, never rejects.
 */
export function runPowerShellFile(script, args = [], timeoutMs = 20_000) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(POWERSHELL, [...FILE_ARGS, script, ...args], {
        windowsHide: true,
        stdio: 'ignore',
      })
    } catch (error) {
      resolve({ ok: false, error })
      return
    }
    let done = false
    let timer
    const finish = (result) => {
      if (done) return
      done = true
      if (timer !== undefined) clearTimeout(timer)
      resolve(result)
    }
    timer = setTimeout(() => {
      kill(child)
      finish({ ok: false, error: new Error(`powershell timed out after ${timeoutMs}ms`) })
    }, timeoutMs)
    child.once('error', (error) => finish({ ok: false, error }))
    child.once('exit', (code) => finish(exitResult(code)))
  })
}

/**
 * Run one inline PowerShell command and capture its standard output.
 * Output is capped so a runaway command cannot exhaust memory.
 * @returns `{ ok, code, stdout, error? }`, never rejects.
 */
export function runPowerShellCapture(command, timeoutMs = 8_000, maxOutputBytes = 256 * 1024) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(POWERSHELL, [...COMMAND_ARGS, command], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolve({ ok: false, stdout: '', error })
      return
    }
    let stdout = ''
    let stderr = ''
    let done = false
    let timer
    const finish = (result) => {
      if (done) return
      done = true
      if (timer !== undefined) clearTimeout(timer)
      resolve(result)
    }
    timer = setTimeout(() => {
      kill(child)
      finish({ ok: false, stdout, error: new Error(`powershell timed out after ${timeoutMs}ms`) })
    }, timeoutMs)
    if (child.stdout !== null && child.stdout !== undefined) {
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        if (stdout.length < maxOutputBytes) stdout += chunk
      })
    }
    if (child.stderr !== null && child.stderr !== undefined) {
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => {
        if (stderr.length < 8192) stderr += chunk
      })
    }
    child.once('error', (error) => finish({ ok: false, stdout, error }))
    child.once('exit', (code) => {
      if (code === 0) {
        finish({ ok: true, code, stdout })
        return
      }
      const detail = stderr.trim() === '' ? '' : `: ${stderr.trim()}`
      finish({ ok: false, code, stdout, error: new Error(`powershell exited with ${code}${detail}`) })
    })
  })
}