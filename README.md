# Approval toasts

Windows notification bridge for DeepSeek Harness: actionable approval prompts,
question prompts, background-job completion notices, and finished-turn notices
— all delivered through the Windows toast platform, with the taskbar button
flashing while a notification is waiting for you.

## Features

### Approval requests

When an approval request arrives while the DeepSeek Harness window is **not** in
the foreground, the plugin answers it from a Windows toast:

- **允许一次 / Allow once** — grants the request once (`allowed-once`)
- **拒绝 / Deny** — rejects it (`rejected`)

The in-app card is not shown in that case, so there is no stale prompt left to
click. Clicking the toast body brings the window forward; switching to the app on
your own does the same: the foreground watcher clears our notifications from
Action Center and hands the request back to the normal in-app approval card.
The same hand-back happens after `timeoutMinutes` without an answer, when the
approval request is aborted, and whenever the toast cannot be shown (shell
missing, Focus Assist, registration failure). The card is always the fallback, so
a request can never be lost.

When the window is already focused, the plugin stays out of the way and the
ordinary in-app card answers the request.

### Questions from DSH

When the model asks you something with `ask_user_question` while the window is
**not** in the foreground, the plugin posts an informational toast («需要你回答»
/ «Question for you»). The title names the asking session when the Host exposes
its title, and the body carries the first question, its option labels and how
many further questions share the batch.

The plugin is only an observer here: it never claims the question. The ordinary
in-app question card remains the answer path, and the request is handed to the
next answerer immediately, so the notification adds no delay. The toast is
removed as soon as the question is answered, times out or is aborted, and
switching to the window clears it from Action Center. The switch is `questions`
(on by default); with the window focused, nothing is posted.

The same path covers the plan-review and approval presentations that travel on
the `user-questions/request` waterfall. Separate `approval/request` prompts
(permission approvals) keep their own actionable toast above.

### Background jobs

Every job settlement that no caller was waiting on (`awaited: false`) posts a
completion toast titled «后台任务完成» / «Background job finished», with the job
label, status (已完成 / 失败 / 已取消), duration and terminal detail. It has no
action buttons; clicking it brings the window forward.

### Finished turns

When an agent turn ends — the model has written its final answer — the plugin
posts a completion toast («任务已完成» / «Turn completed», or the matching
aborted / blocked / failed / output-limit title). The body carries the session
title (when the Host exposes the `sessionTitle` service), the turn number, the
elapsed time, the workspace folder, and the first part of the final answer.

- `turn/start` remembers the start time, `assistant/message` remembers the last
  answer preview, `turn/end` posts the toast.
- Sessions whose `header.origin` is `subagent` are skipped unless the `subagents`
  switch is on (see below), as are turn ends whose reason kind is `forked` or
  `interrupted`.
- One session gets at most one turn toast per three seconds.

### Subagent completions (off by default)

When `subagents` is on, delegated subagent completions are **aggregated per
parent conversation**: completions arriving within a short debounce window
produce a single toast (single: «子智能体已完成» / «Subagent completed»;
several: «N 个子智能体已完成» / «N subagents completed», listing up to three
titles). Only top-level subagents (delegation depth 1) are counted — a nested
child is represented by its delegating parent — and one subagent session notices
at most once per cooldown, so a fan-out or a multi-turn child cannot flood the
notification center.

It is **off by default**; enable it from the plugin's configuration page (or set
`subagents: true` in the row config). While turn notices are set to `off`, a
subagent notice still respects the «only while unfocused» rule so it never
interrupts an active window.

### Taskbar flash

While a notification is waiting for you, the DeepSeek Harness taskbar button
flashes the way Windows itself asks for attention: `FlashWindowEx` with
`FLASHW_TRAY | FLASHW_TIMERNOFG`. No icon is replaced and no COM interface is
involved, so the effect stops cleanly the moment it is no longer relevant.

- **Approvals** keep flashing until the request is answered (toast button, in-app
  card or the `timeoutMinutes` deadline) or the window returns to the foreground.
- **Questions** pulse until the window is focused or a bounded 60-second window
  elapses; the answer path itself stays in the app.
- **Job and turn completions** flash a bounded burst of six pulses, and stop
  after eight seconds even if the window is never activated.
- The flash follows the toast: if a toast is posted, the taskbar pulses — even
  when the window is focused, because a full-screen browser, a game or a second
  monitor can hide the toast while the taskbar button stays visible from
  anywhere. `flash: false` turns the pulse off entirely.

The window is located by enumerating visible top-level `Chrome_WidgetWin_1`
windows and matching the owning executable; the plugin host runs in a child
process, so `process.pid` would not find it. If koffi is unavailable, the flash is
skipped and everything else still works.

Windows must have «Show flashing on taskbar apps» enabled (Settings →
Personalization → Taskbar → Taskbar behaviors); with it disabled the toast is
still delivered but the taskbar stays calm.

### Plan progress on the taskbar

When a conversation writes a plan list with `todo_write`, the taskbar button
shows that plan's progress as the standard green Windows progress bar — visible
while the app is in the background. The bar hides again as soon as the window is
focused, when the switch is off, or when nothing is left to do.

- **Several conversations add up.** Every session holding a plan contributes its
  own counts, so two plans at 2/5 and 4/7 read as 6/12 overall.
- **Behind the scenes.** The list is the `todos` session projection owned by
  `@deepseek-ai/dsh-tool-todo`: `todo/write` replaces it and the next
  `turn/start` clears it. Live changes arrive on `session/event`; sessions that
  already had a plan when the plugin loaded are seeded from
  `sessionProjections.snapshot()`.
- **Only unfinished work is drawn.** A fully completed plan hides the bar
  instead of leaving a full green bar behind forever.
- **Implementation.** `lib/plans.js` aggregates the counts and `lib/taskbar.js`
  drives `ITaskbarList3.SetProgressValue/SetProgressState`. This build answers
  `E_NOINTERFACE` for `IID_ITaskbarList3`, so the interface is requested as
  `ITaskbarList4` (a strict superset) and the progress slots are called through
  the COM vtable. If koffi or COM is unavailable, the bar is skipped and
  notifications are unaffected.
- `progress: false` turns it off; it is on by default.

## Configuration

The Host passes the loader row's `config` object to `apply(ctx, config)`. Every
field is optional; unknown or malformed values fall back to the default instead
of failing activation.

| Field | Values | Default | Meaning |
|---|---|---|---|
| `approval` | `true` / `false` | `true` | Take over approvals while the window is in the background. |
| `questions` | `true` / `false` | `true` | Post a toast when DSH asks the user a question while the window is in the background. |
| `jobs` | `true` / `false` | `true` | Post a toast when a background job settles unawaited. |
| `turns` | `always` / `unfocused` / `off` | `unfocused` | Turn-end notices: always, only while the window is unfocused, or never. |
| `flash` | `true` / `false` | `true` | Flash the taskbar button while a notification is waiting for you. |
| `subagents` | `true` / `false` | `false` | Post a completion notice when a delegated subagent finishes a turn. |
| `progress` | `true` / `false` | `true` | Draw summed plan progress on the taskbar button while the window is in the background. |
| `timeoutMinutes` | number > 0 | `10` | Hand an unanswered approval toast back to the in-app card after this long. |
| `locale` | `auto` / `zh` / `en` | `auto` | Toast copy language. |

```yaml
- insert:
    - id: approval-toast
      name: 'dsh-approval-toast'
      config:
        approval: true
        questions: true
        jobs: true
        turns: unfocused
        flash: true
        subagents: false
        progress: true
        timeoutMinutes: 10
        locale: auto
```

The seven switches (`approval`, `questions`, `jobs`, `turns`, `flash`,
`subagents`, `progress`) are also editable in the Web GUI, in either of two
places:

- **Settings → 审批通知** — a dedicated settings section; or
- **Plugins → dsh-approval-toast** — the switches render inline on the bundle's
  own configuration page.

Those writes go to the active profile's `cordis.patch.yml` and apply live, with
no restart. `timeoutMinutes` and `locale` are ordinary fields edited in the patch
file only; changing them remounts the plugin.

A profile-level override replaces the complete `config` object; because every
field is normalized individually, a partial object such as `{ turns: off }` is
enough to change one behavior.

`locale: auto` reads `Intl.DateTimeFormat().resolvedOptions().locale` and falls
back to English when the runtime cannot report a usable locale. `zh-*` tags select
Chinese, everything else selects English.

## Foreground detection

The plugin must know whether the app window owns the foreground before it decides
to take over an approval. The Host runs in the desktop's **Node-mode process**
(`@deepseek-ai/dsh-desktop-host`), not the Electron main process, so
`BrowserWindow.isFocused()` is not reachable from here; the Win32 probe below is
the closest stable equivalent and already costs about 0.1 ms per poll. It tries,
in order:

1. **koffi (primary).** The N-API FFI shipped with the DeepSeek Harness runtime is
   loaded from
   `<process.resourcesPath>\app.asar.unpacked\dsh\node_modules\koffi`, then from
   the unpacked runtime next to the executable, then from `DSH_INSTALL_DIR`, and
   finally with a bare `require('koffi')`. `GetForegroundWindow`,
   `GetWindowThreadProcessId`, `OpenProcess` and `QueryFullProcessImageNameW`
   are called through `user32.dll` / `kernel32.dll`; the process handle is closed
   in a `finally`. One probe costs about 0.1 ms, so a Node timer polls every
   600 ms and no long-lived PowerShell process is needed.
2. **PowerShell watcher.** If koffi cannot be loaded, or three consecutive native
   queries fail to determine the state, `scripts/focus-state.ps1` starts once and
   reports focus changes to the loopback `/state` endpoint. Its loopback token is
   passed through the environment, never on the command line.
3. **One-shot probe.** If the watcher is unavailable or its last reading is older
   than 15 seconds, `scripts/focus.ps1` is asked once.
4. **Assume focused.** If every mechanism fails, the window is treated as
   focused: the request goes to the in-app card instead of being swallowed.

## How it works

| Piece | Role |
|---|---|
| `index.js` | Orchestrator: config snapshot, shared state, toaster, attention flash, controllers, lifecycle and cleanup. |
| `client.js` | Browser half: registers the plugin's configuration page on the Web Plugins page, with one switch per live preference. |
| `lib/loopback.js` | Token-guarded `127.0.0.1` HTTP endpoint the toast buttons and the fallback watcher call. |
| `lib/approval.js` | Approval takeover: claim a request, post the toast, return the decision, or fall back to the in-app card. |
| `lib/jobs.js` | Background-job settlement notices and the `ctx.jobs` subscription. |
| `lib/turns.js` | Main-turn notices (throttled per session) and aggregated subagent notices (debounced, de-duplicated, top-level only). |
| `lib/focus-monitor.js` | Foreground detection: koffi polling plus the PowerShell watcher and one-shot fallbacks. |
| `lib/session-info.js` | Session title, workspace name, assistant preview and subagent header helpers. |
| `lib/schema.js` | The Loader row `Config`, generated from the `SETTINGS` table. |
| `lib/config.js` | `SETTINGS` (single source of defaults/volatility), normalization, and live volatile reads. |
| `lib/strings.js` | Chinese/English copy tables, locale resolution, duration and turn/subagent metadata formatting. |
| `lib/log.js` | Rotating log (256 KiB, then `.1`) and secret redaction. |
| `lib/aumid.js` | `Get-StartApps` discovery of the DeepSeek Harness AppUserModelID, with the `com.deepseek.dsh` constant as fallback. |
| `lib/foreground.js` | koffi probe, PowerShell watcher and one-shot probe. |
| `lib/attention.js` | Taskbar flash policy and the `FlashWindowEx` koffi bindings, plus the window lookup used to find the shell's main window. |
| `lib/toast.js` | Toast XML builders and the WinRT delivery client (`show.ps1` / `dismiss.ps1`). |
| `lib/scheme.js` | Per-user `dsh-approval:` protocol registration and `launcher.exe` handling. |
| `lib/ps.js` | Hidden, non-interactive PowerShell runners with timeouts. |
| `lib/paths.js` | Package, script and system paths. |
| `scripts/focus-state.ps1` | Long-lived fallback watcher that reports foreground changes over the loopback endpoint. |
| `scripts/focus.ps1` | One-shot foreground probe used when no fresh reading exists. |
| `scripts/show.ps1` | Posts a toast through the WinRT `ToastNotificationManager` with the discovered AUMID. |
| `scripts/dismiss.ps1` | Removes a toast from Action Center once it is settled or the app returns to the foreground. |
| `scripts/decide.ps1` | Protocol handler that brings the app forward for body clicks and forwards the decision to the loopback endpoint. |
| `scripts/launcher.exe` | Precompiled `winexe` that starts `decide.ps1` with `CreateNoWindow`, so clicking a toast never flashes a console. `launcher.cs` is compiled with `csc.exe` only when the binary is missing. VBScript is not used. |

The loopback endpoint listens on `127.0.0.1:0` only and requires a random
per-run token embedded in the toast URLs, so another process cannot forge
decisions. Routes:

| Route | Purpose |
|---|---|
| `/allow` | Toast button: grant once. |
| `/deny` | Toast button: reject. |
| `/focus` | Toast body: bring the app forward / dismiss. |
| `/state` | Fallback watcher: foreground state (`f=1` focused, `f=0` not). |

Up to ten recent toast tags are remembered; when the window returns to the
foreground they are dismissed through `dismiss.ps1`, together with any pending
approval toast.

The AppUserModelID is discovered once at startup with `Get-StartApps` (entries
whose name matches DeepSeek / Harness, preferring the exact
`DeepSeek Harness` shortcut). If discovery fails or finds nothing, the constant
`com.deepseek.dsh` is used. Both the discovery result and the fallback are
written to the log, and every notification uses the current value.

## Logging and debugging

The diagnostic log is `%TEMP%\dsh-approval-toast.log`. It rotates at 256 KiB:
the previous file becomes `dsh-approval-toast.log.1`, so at most two files exist.

- The per-run loopback token is **never** written to the log. Every line passes
  through a redaction step that removes `?t=...` / `token=...` values and long
  hex strings.
- Set `DSH_APPROVAL_TOAST_DEBUG=1` before starting DeepSeek Harness to include
  `DEBUG` lines (approval ids, foreground transitions, toast outcomes) and mirror
  them to the console.
- Failures never throw: a failed toast, an unavailable PowerShell, an
  unloadable koffi or a missing service is logged and falls back to the in-app
  card.

## Tests

```powershell
E:\DSH\resources\runtime\primary-runtime\dependencies\node\bin\node.exe --test test/
```

The suite uses `node:test` and runs without desktop interaction: toast delivery,
scheme registration, AUMID discovery, foreground detection and the taskbar flash
are replaced with recorders, so it can assert the generated toast XML, the
approval decision matrix, turn content/throttling, the flash policy (start, stop,
timeout, unknown window, failing `FlashWindowEx`) and log rotation/redaction.
`test/index.js` aggregates the individual suites because Node 24 resolves the
`test/` directory argument to that single entry file.

## Requirements and limits

- Windows 10 or 11 and Windows PowerShell 5.1 (for the WinRT toast projection).
- The DeepSeek Harness runtime provides `koffi`; when it cannot be loaded the
  PowerShell watcher is used instead.
- Per-user registration under `HKCU\Software\Classes\dsh-approval`; no
  administrator rights are needed.
- The approval seam only supports one-shot grants, so there is no
  «allow always» button.
- Focus Assist or notification settings can suppress toasts; the in-app card
  remains the authoritative answerer.
- The taskbar flash is cosmetic: with koffi unavailable, or with Windows'
  «Show flashing on taskbar apps» switched off, notifications are still delivered
  — only the pulsing is missing.
- Editing `index.js` while the app runs can make the HMR layer re-apply the plugin
  with an empty context (`plugin context is missing` in the log). Toggle the
  bundle in Plugin Manager — or restart DeepSeek Harness — to reload it properly.
- Whether the window counts as focused is read from the foreground window, so a
  request that arrives while you are in another app is answered from the toast
  even if the harness window is visible on another monitor.

## Uninstall and cleanup

1. Remove the plugin row / bundle from the profile (Plugin Manager, or the
   profile's `cordis.patch.yml` entry) and restart DeepSeek Harness so the
   loopback server and watcher stop.
2. Delete the per-user protocol key:
   `HKCU\Software\Classes\dsh-approval` (including
   `HKCU\Software\Classes\dsh-approval\shell\open\command`). This is the only
   registry state the plugin creates.
3. Delete the plugin directory, for example
   `%LOCALAPPDATA%\dsh-plugins\dsh-approval-toast`.
4. Optionally delete `%TEMP%\dsh-approval-toast.log` and
   `%TEMP%\dsh-approval-toast.log.1`.

No services, scheduled tasks, or machine-wide settings are installed.