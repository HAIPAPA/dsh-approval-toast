/**
 * Windows taskbar progress on the DeepSeek Harness window.
 *
 * `ITaskbarList3.SetProgressValue/SetProgressState` draws the familiar green
 * progress bar *inside the taskbar button*, which is what "progress under the
 * DSH icon" means. It stays visible while the app is in the background, so a
 * plan running behind other windows is readable at a glance.
 *
 * The plugin runs in a child process of the desktop shell, so the window is not
 * reachable through `process.pid`: it is located by enumerating the visible
 * top-level `Chrome_WidgetWin_1` windows and matching the owning executable —
 * the same strategy as the taskbar flash in `attention.js`.
 *
 * COM notes (measured on the running build):
 * - `CoCreateInstance(CLSID_TaskbarList, IID_ITaskbarList3)` answers
 *   `E_NOINTERFACE` here even though `IID_ITaskbarList4` succeeds. ITaskbarList4
 *   is a strict superset, so the interface is requested as v4 and the two
 *   progress slots (vtable entries 9 and 10) are called directly.
 * - The vtable is read once and each slot is invoked through `koffi.call`, the
 *   only COM-capable path koffi exposes.
 * - koffi rejects a duplicate type name, so every prototype is declared exactly
 *   once per process and the names carry an API revision (`…2…`). The facade is
 *   cached on `globalThis`, which also survives an HMR reload.
 *
 * Everything is cosmetic: any failure degrades to "no progress bar" and is
 * logged, never thrown at the caller.
 */
import { loadKoffi } from './foreground.js'

/** TBPFLAG values from shobjidl_core.h. */
const TBPF_NOPROGRESS = 0
const TBPF_NORMAL = 2

/** Electron's top-level window class, stable across Chromium releases. */
const MAIN_WINDOW_CLASS = 'Chrome_WidgetWin_1'
const DEFAULT_TARGET = 'deepseek harness.exe'

/** Bump when the binding below changes, so a reloaded module rebuilds cleanly. */
const API_REVISION = 2

const TYPE_PREFIX = `DSH_TASKBAR${API_REVISION}`
const PROC_ENUM = `${TYPE_PREFIX}_ENUM_PROC`
const PROC_HRINIT = `${TYPE_PREFIX}_HRINIT`
const PROC_SET_VALUE = `${TYPE_PREFIX}_SET_VALUE`
const PROC_SET_STATE = `${TYPE_PREFIX}_SET_STATE`
const CACHE_KEY = Symbol.for(`dsh-approval-toast.taskbar-native.v${API_REVISION}`)

/**
 * Interface identifiers. GUID struct layout is the Win32 one: three scalars in
 * little-endian, then eight bytes.
 */
const CLSID_TASKBAR_LIST = Object.freeze({
  Data1: 0x56fdf344, Data2: 0xfd6d, Data3: 0x11d0,
  Data4: Object.freeze([0x95, 0x8a, 0x00, 0x60, 0x97, 0xc9, 0xa0, 0x90]),
})
const IID_ITASKBAR_LIST4 = Object.freeze({
  Data1: 0xc43dc798, Data2: 0x95d1, Data3: 0x4bea,
  Data4: Object.freeze([0x90, 0x30, 0xbb, 0x99, 0xe2, 0x98, 0x3a, 0x1a]),
})

/** ITaskbarList4 vtable: IUnknown(3) + v1(5) + v2(1) + v3(12) + v4(1). */
const VTBL_SLOTS = 23

function normalizeTarget(processName) {
  const value = String(processName ?? '').trim().toLowerCase()
  if (value === '') return DEFAULT_TARGET
  return value.endsWith('.exe') ? value : `${value}.exe`
}

function defineStruct(koffi, name, shape) {
  try {
    return koffi.struct(name, shape)
  } catch {
    return koffi.struct(`${name}_${process.pid}_${Math.floor(Math.random() * 1e6)}`, shape)
  }
}

/**
 * Bind Win32 + COM once per process.
 * @returns a small facade, or null when koffi or COM is unavailable.
 */
export function createNativeTaskbar({ log, processName = 'DeepSeek Harness' } = {}) {
  if (globalThis[CACHE_KEY] !== undefined) return globalThis[CACHE_KEY]

  const loaded = loadKoffi({ log })
  if (loaded === null) {
    log?.info?.('taskbar: koffi unavailable; plan progress will not be shown')
    return null
  }
  const koffi = loaded.koffi
  const target = normalizeTarget(processName)
  try {
    const user32 = koffi.load('user32.dll')
    const kernel32 = koffi.load('kernel32.dll')
    const ole32 = koffi.load('ole32.dll')

    const GUID = defineStruct(koffi, `${TYPE_PREFIX}_GUID`, {
      Data1: 'uint32', Data2: 'uint16', Data3: 'uint16', Data4: koffi.array('uint8', 8),
    })
    const shape = {}
    for (let index = 0; index < VTBL_SLOTS; index += 1) shape[`f${index}`] = 'void*'
    const VTBL = defineStruct(koffi, `${TYPE_PREFIX}_VTBL`, shape)

    const EnumWindows = user32.func('bool EnumWindows(void *lpEnumFunc, intptr lParam)')
    const IsWindowVisible = user32.func('bool IsWindowVisible(void *hWnd)')
    const IsWindow = user32.func('bool IsWindow(void *hWnd)')
    const GetWindowTextLengthW = user32.func('int GetWindowTextLengthW(void *hWnd)')
    const GetClassNameW = user32.func('int GetClassNameW(void *hWnd, _Out_ uint16 *lpString, int nMaxCount)')
    const GetWindowThreadProcessId = user32.func('uint32 GetWindowThreadProcessId(void *hWnd, _Out_ uint32 *lpdwProcessId)')

    const OpenProcess = kernel32.func('void *OpenProcess(uint32 dwDesiredAccess, bool bInheritHandle, uint32 dwProcessId)')
    const QueryFullProcessImageNameW = kernel32.func('bool QueryFullProcessImageNameW(void *hProcess, uint32 dwFlags, _Out_ uint16 *lpExeName, _Inout_ uint32 *lpdwSize)')
    const CloseHandle = kernel32.func('bool CloseHandle(void *hObject)')

    const CoInitializeEx = ole32.func('int CoInitializeEx(void *pvReserved, uint32 dwCoInit)')
    const CoCreateInstance = ole32.func(`int CoCreateInstance(_In_ ${TYPE_PREFIX}_GUID *rclsid, void *pUnkOuter, uint32 dwClsContext, _In_ ${TYPE_PREFIX}_GUID *riid, _Out_ void **ppv)`)

    // Prototypes: declared exactly once per process (koffi rejects duplicates).
    const EnumProc = koffi.proto(`bool ${PROC_ENUM}(void *hwnd, intptr lParam)`)
    const HrInitP = koffi.proto(`int ${PROC_HRINIT}(void *self)`)
    const SetValueP = koffi.proto(`int ${PROC_SET_VALUE}(void *self, void *hwnd, uint64 completed, uint64 total)`)
    const SetStateP = koffi.proto(`int ${PROC_SET_STATE}(void *self, void *hwnd, int state)`)
    const EnumProcPtr = koffi.pointer(EnumProc)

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
        return full.slice(Math.max(full.lastIndexOf('\\'), full.lastIndexOf('/')) + 1).toLowerCase()
      } finally {
        try { CloseHandle(handle) } catch { /* ignore */ }
      }
    }

    /** The visible top-level window owned by the Harness executable, or null. */
    const findWindow = () => {
      let found = null
      const stats = { visible: 0, chrome: 0, titled: 0, image: 0 }
      const callback = koffi.register((hwnd) => {
        if (!IsWindowVisible(hwnd)) return true
        stats.visible += 1
        const classLength = GetClassNameW(hwnd, classBuffer, classBuffer.length)
        if (classLength !== MAIN_WINDOW_CLASS.length) return true
        if (Buffer.from(classBuffer.buffer, 0, classLength * 2).toString('utf16le') !== MAIN_WINDOW_CLASS) return true
        stats.chrome += 1
        if (GetWindowTextLengthW(hwnd) <= 0) return true
        stats.titled += 1
        GetWindowThreadProcessId(hwnd, pidBuffer)
        if (pidBuffer[0] === 0) return true
        if (imageOf(pidBuffer[0]) !== target) return true
        stats.image += 1
        found = hwnd
        return false
      }, EnumProcPtr)
      try {
        EnumWindows(callback, 0)
      } finally {
        try { koffi.unregister(callback) } catch { /* ignore */ }
      }
      log?.debug?.(`taskbar: window scan visible=${stats.visible} chrome=${stats.chrome} titled=${stats.titled} image=${stats.image}`)
      return found
    }

    /** Lazily created ITaskbarList4 + its resolved vtable. */
    let taskbar = null
    let table = null
    const ensure = () => {
      if (taskbar !== null) return true
      try {
        CoInitializeEx(null, 0x2) // COINIT_APARTMENTTHREADED; RPC_E_CHANGED_MODE is fine
        const out = [null]
        const hr = CoCreateInstance(CLSID_TASKBAR_LIST, null, 1, IID_ITASKBAR_LIST4, out)
        if (hr !== 0 || !out[0]) {
          log?.warn?.(`taskbar: CoCreateInstance failed hr=0x${(hr >>> 0).toString(16)}`)
          return false
        }
        void GUID
        const vtable = koffi.decode(out[0], 'void*')
        table = koffi.decode(vtable, VTBL)
        const initHr = koffi.call(table.f3, HrInitP, out[0])
        if (initHr !== 0) {
          log?.warn?.(`taskbar: HrInit failed hr=0x${(initHr >>> 0).toString(16)}`)
          return false
        }
        taskbar = out[0]
        return true
      } catch (error) {
        log?.warn?.('taskbar: COM setup failed', error)
        return false
      }
    }

    /** Show `completed`/`total` on the window's taskbar button. */
    const setProgress = (hwnd, completed, total) => {
      if (!ensure()) return false
      try {
        const stateHr = koffi.call(table.f10, SetStateP, taskbar, hwnd, TBPF_NORMAL)
        const valueHr = koffi.call(table.f9, SetValueP, taskbar, hwnd, BigInt(completed), BigInt(total))
        if (stateHr !== 0 || valueHr !== 0) {
          log?.warn?.(`taskbar: SetProgress failed state=0x${(stateHr >>> 0).toString(16)} value=0x${(valueHr >>> 0).toString(16)}`)
        }
        return stateHr === 0 && valueHr === 0
      } catch (error) {
        log?.warn?.('taskbar: SetProgressValue threw', error)
        return false
      }
    }

    /** Remove the progress bar from the window's taskbar button. */
    const clear = (hwnd) => {
      if (!ensure()) return false
      try {
        const hr = koffi.call(table.f10, SetStateP, taskbar, hwnd, TBPF_NOPROGRESS)
        return hr === 0
      } catch (error) {
        log?.debug?.('taskbar: SetProgressState(NOPROGRESS) threw', error)
        return false
      }
    }

    const facade = { findWindow, isWindow: (hwnd) => IsWindow(hwnd) === true, setProgress, clear }
    globalThis[CACHE_KEY] = facade
    log?.info?.('taskbar: koffi ITaskbarList4 ready (plan progress enabled)')
    return facade
  } catch (error) {
    log?.warn?.('taskbar: koffi Win32 bindings failed; plan progress is disabled', error)
    return null
  }
}

/**
 * Progress policy: keep one bar on the taskbar button, deduplicated, and hide it
 * as soon as there is nothing to show.
 *
 * @param {object} options
 * @param {object|null} [options.native] - injected Win32+COM facade (tests).
 * @param {boolean} [options.enabled=true] - false disables the feature entirely.
 */
export function createTaskbarProgress({ log, processName = 'DeepSeek Harness', native = undefined, enabled = true } = {}) {
  const impl = native === undefined ? createNativeTaskbar({ log, processName }) : native
  if (impl === null || enabled !== true) {
    return {
      show: () => false,
      hide: () => false,
      dispose: () => {},
      get available() { return false },
    }
  }

  let hwnd = null
  let shown = false
  let lastKey = ''

  const resolveWindow = () => {
    if (hwnd !== null && impl.isWindow(hwnd)) return hwnd
    hwnd = null
    try {
      hwnd = impl.findWindow()
    } catch (error) {
      log?.warn?.('taskbar: window scan threw', error)
      hwnd = null
    }
    if (hwnd === null) log?.debug?.('taskbar: Harness window not found')
    return hwnd
  }

  const show = (completed, total) => {
    if (!Number.isFinite(completed) || !Number.isFinite(total) || total <= 0) return false
    const target = resolveWindow()
    if (target === null) {
      log?.warn?.('taskbar: Harness window not found; cannot draw progress')
      return false
    }
    const key = `${completed}/${total}`
    if (shown && key === lastKey) return true
    const ok = impl.setProgress(target, completed, total) === true
    if (ok) {
      if (!shown) log?.info?.(`taskbar: progress shown ${completed}/${total}`)
      shown = true
      lastKey = key
    }
    return ok
  }

  const hide = () => {
    const target = resolveWindow()
    shown = false
    lastKey = ''
    if (target === null) return false
    return impl.clear(target) === true
  }

  return {
    show,
    hide,
    dispose: () => {
      hide()
      hwnd = null
    },
    get available() { return true },
  }
}
