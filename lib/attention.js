/**
 * Taskbar attention flash.
 *
 * `FlashWindowEx(FLASHW_TRAY | FLASHW_TIMERNOFG)` is the Windows-native "this
 * app wants your attention" signal: the taskbar button pulses until the user
 * activates the window. Nothing is repainted, no icon is swapped and no COM
 * interface is involved, so the effect disappears cleanly as soon as the window
 * is focused or the flash is stopped.
 *
 * The plugin runs in a child process of the desktop shell, so the window cannot
 * be reached through `process.pid`: it is located by enumerating visible
 * top-level `Chrome_WidgetWin_1` windows and matching the owning executable.
 *
 * Everything here is cosmetic: every failure degrades to "no flash" and is
 * logged once, never thrown at the caller.
 */
import { loadKoffi } from './foreground.js'

/** Bit flags from winuser.h. */
const FLASHW_STOP = 0
const FLASHW_TRAY = 0x00000002
const FLASHW_TIMERNOFG = 0x0000000c

/** Electron's top-level window class, stable across Chromium releases. */
const MAIN_WINDOW_CLASS = 'Chrome_WidgetWin_1'
const DEFAULT_TARGET = 'deepseek harness.exe'

/** FLASHWINFO: UINT cbSize; HWND hwnd; DWORD dwFlags; UINT uCount; DWORD dwTimeout. */
const FLASHWINFO = {
  cbSize: 'uint32',
  hwnd: 'void*',
  dwFlags: 'uint32',
  uCount: 'uint32',
  dwTimeout: 'uint32',
}

/**
 * Register the struct once per process. A second plugin load (HMR) would
 * otherwise throw on the duplicate type name, so fall back to a unique alias
 * whose layout - and therefore `sizeof` - is identical.
 */
function defineFlashInfo(koffi) {
  try {
    return koffi.struct('FLASHWINFO', FLASHWINFO)
  } catch {
    return koffi.struct(`DSH_FLASHWINFO_${process.pid}_${Date.now() % 100000}`, FLASHWINFO)
  }
}

function normalizeTarget(processName) {
  const value = String(processName ?? '').trim().toLowerCase()
  if (value === '') return DEFAULT_TARGET
  return value.endsWith('.exe') ? value : `${value}.exe`
}

/**
 * Bind the Win32 entry points through koffi.
 * @returns a small facade, or null when koffi/Syscalls are unavailable.
 */
export function createNativeAttention({ log, processName = 'DeepSeek Harness', env, execPath, resourcesPath } = {}) {
  const loaded = loadKoffi({ log, env, execPath, resourcesPath })
  if (loaded === null) {
    log?.info?.('attention: koffi unavailable; the taskbar will not flash')
    return null
  }
  const target = normalizeTarget(processName)
  try {
    const user32 = loaded.koffi.load('user32.dll')
    const kernel32 = loaded.koffi.load('kernel32.dll')
    const info = defineFlashInfo(loaded.koffi)
    const infoSize = loaded.koffi.sizeof(info)

    const EnumWindows = user32.func('bool EnumWindows(void *lpEnumFunc, intptr lParam)')
    const IsWindowVisible = user32.func('bool IsWindowVisible(void *hWnd)')
    const IsWindow = user32.func('bool IsWindow(void *hWnd)')
    const GetWindowTextLengthW = user32.func('int GetWindowTextLengthW(void *hWnd)')
    const GetClassNameW = user32.func('int GetClassNameW(void *hWnd, _Out_ uint16 *lpString, int nMaxCount)')
    const GetWindowThreadProcessId = user32.func('uint32 GetWindowThreadProcessId(void *hWnd, _Out_ uint32 *lpdwProcessId)')
    const FlashWindowEx = user32.func('bool FlashWindowEx(FLASHWINFO *pwfi)')

    const OpenProcess = kernel32.func('void *OpenProcess(uint32 dwDesiredAccess, bool bInheritHandle, uint32 dwProcessId)')
    const QueryFullProcessImageNameW = kernel32.func('bool QueryFullProcessImageNameW(void *hProcess, uint32 dwFlags, _Out_ uint16 *lpExeName, _Inout_ uint32 *lpdwSize)')
    const CloseHandle = kernel32.func('bool CloseHandle(void *hObject)')

    const classBuffer = new Uint16Array(64)
    const pidBuffer = new Uint32Array(1)
    const nameBuffer = new Uint16Array(32768)
    const sizeBuffer = new Uint32Array(1)

    const imageOf = (pid) => {
      const handle = OpenProcess(0x1000, false, pid) // PROCESS_QUERY_LIMITED_INFORMATION
      if (!handle) return ''
      try {
        sizeBuffer[0] = nameBuffer.length
        if (QueryFullProcessImageNameW(handle, 0, nameBuffer, sizeBuffer) !== true) return ''
        const length = sizeBuffer[0]
        if (!Number.isInteger(length) || length <= 1) return ''
        const full = Buffer.from(nameBuffer.buffer, 0, Math.min(length, nameBuffer.length) * 2)
          .toString('utf16le')
          .replace(/\0+$/, '')
        const base = full.slice(Math.max(full.lastIndexOf('\\'), full.lastIndexOf('/')) + 1).toLowerCase()
        return base
      } finally {
        try {
          CloseHandle(handle)
        } catch {
          // ignore
        }
      }
    }

    /** The visible top-level window owned by the Harness executable, or null. */
    const findWindow = () => {
      let found = null
      const Proc = loaded.koffi.proto('bool DshAttentionEnumProc(void *hwnd, intptr lParam)')
      const callback = loaded.koffi.register((hwnd) => {
        if (!IsWindowVisible(hwnd)) return true
        const classLength = GetClassNameW(hwnd, classBuffer, classBuffer.length)
        if (classLength !== MAIN_WINDOW_CLASS.length) return true
        const className = Buffer.from(classBuffer.buffer, 0, classLength * 2).toString('utf16le')
        if (className !== MAIN_WINDOW_CLASS) return true
        if (GetWindowTextLengthW(hwnd) <= 0) return true
        GetWindowThreadProcessId(hwnd, pidBuffer)
        if (pidBuffer[0] === 0) return true
        if (imageOf(pidBuffer[0]) !== target) return true
        found = hwnd
        return false
      }, loaded.koffi.pointer(Proc))
      try {
        EnumWindows(callback, 0)
      } finally {
        try {
          loaded.koffi.unregister(callback)
        } catch {
          // ignore
        }
      }
      return found
    }

    const buffer = Buffer.alloc(infoSize)
    const flash = (hwnd, { untilFocused = true, count = 0 } = {}) => {
      const flags = FLASHW_TRAY | (untilFocused ? FLASHW_TIMERNOFG : 0)
      loaded.koffi.encode(buffer, info, {
        cbSize: infoSize,
        hwnd,
        dwFlags: flags,
        uCount: count,
        dwTimeout: 0,
      })
      return FlashWindowEx(buffer) === true
    }

    const stop = (hwnd) => {
      loaded.koffi.encode(buffer, info, { cbSize: infoSize, hwnd, dwFlags: FLASHW_STOP, uCount: 0, dwTimeout: 0 })
      return FlashWindowEx(buffer) === true
    }

    log?.info?.(`attention: koffi FlashWindowEx ready (FW sizeof=${infoSize})`)
    return { findWindow, isWindow: (hwnd) => IsWindow(hwnd) === true, flash, stop }
  } catch (error) {
    log?.warn?.('attention: koffi Win32 bindings failed; the taskbar will not flash', error)
    return null
  }
}

/**
 * Flash policy:
 * - approvals and questions keep pulsing until the request is answered, the
 *   window is focused or the caller's `durationMs` elapses;
 * - job/turn completions flash for a few seconds with a bounded count so a
 *   notification the user never sees cannot pulse all evening.
 *
 * @param {object} options
 * @param {object|null} [options.native] - injected Win32 facade (tests).
 * @param {boolean} [options.enabled=true] - `flash: false` disables everything.
 */
export function createAttention({ log, processName = 'DeepSeek Harness', native = undefined, enabled = true } = {}) {
  let impl = native === undefined ? createNativeAttention({ log, processName }) : native
  if (impl === null || enabled !== true) {
    return {
      start: () => false,
      stop: () => false,
      dispose: () => {},
      get available() {
        return false
      },
    }
  }

  let hwnd = null
  let timer = undefined
  let active = false
  /** Log the working native path once, so the log proves the feature is live. */
  let announced = false

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const resolveWindow = () => {
    if (hwnd !== null && impl.isWindow(hwnd)) return hwnd
    hwnd = null
    try {
      hwnd = impl.findWindow()
    } catch (error) {
      log?.debug?.('attention: window lookup failed', error)
      hwnd = null
    }
    if (hwnd === null) log?.debug?.('attention: Harness window not found; skipping the flash')
    return hwnd
  }

  const start = ({ kind = 'job', durationMs = 8000 } = {}) => {
    const target = resolveWindow()
    if (target === null) return false
    const untilFocused = kind === 'approval' || kind === 'question'
    let flashed = false
    try {
      flashed = impl.flash(target, { untilFocused, count: untilFocused ? 0 : 6 })
    } catch (error) {
      log?.debug?.('attention: FlashWindowEx failed', error)
      return false
    }
    // `FlashWindowEx` returns the window's *previous* state, which is FALSE for
    // a background window: a false return is normal and does not mean failure.
    void flashed
    active = true
    if (!announced) {
      announced = true
      log?.info?.(`attention: taskbar flash active kind=${kind} hwnd=${String(target)}`)
    }
    clearTimer()
    if (durationMs > 0) {
      timer = setTimeout(() => stop('timeout'), durationMs)
      if (typeof timer.unref === 'function') timer.unref()
    }
    log?.debug?.(`attention: flash start kind=${kind} untilFocused=${untilFocused}`)
    return true
  }

  const stop = (reason = 'manual') => {
    clearTimer()
    if (!active) return false
    active = false
    if (hwnd !== null && impl.isWindow(hwnd)) {
      try {
        impl.stop(hwnd)
      } catch (error) {
        log?.debug?.('attention: FlashWindowEx stop failed', error)
      }
    }
    log?.debug?.(`attention: flash stop reason=${reason}`)
    return true
  }

  return {
    start,
    stop,
    dispose: () => {
      stop('dispose')
      hwnd = null
    },
    get available() {
      return true
    },
  }
}