param(
  [Parameter(Mandatory = $true)][string]$Uri
)

$ErrorActionPreference = 'SilentlyContinue'

# Toast buttons activate this scheme; the URL carries the loopback port, the
# per-run secret, the request id, and the decision kind.

# ---------------------------------------------------------------------------
# Window activation
#
# The body click must bring DeepSeek Harness forward, but NOT by matching the
# window title: the title changes with the session, so the old
# `AppActivate('DeepSeek Harness')` silently did nothing exactly when it was
# needed. The window is resolved through the owning PROCESS instead — the same
# identity the plugin's koffi foreground probe uses (the executable name).
#
# 1. AppActivate by PID: fast, no compilation, restores a minimized window.
# 2. Raw Win32 fallback (EnumWindows + ShowWindow + SetForegroundWindow) for
#    the rare process whose windows VisualBasic cannot activate.
# ---------------------------------------------------------------------------

$script:HarnessProcessName = 'DeepSeek Harness'

function Activate-HarnessWindow {
  # `Microsoft.VisualBasic.Interaction` is not loaded in a fresh powershell.exe.
  if (-not ('Microsoft.VisualBasic.Interaction' -as [type])) {
    Add-Type -AssemblyName Microsoft.VisualBasic -ErrorAction SilentlyContinue
  }

  # 1) Activate by process id. A process without a top-level window simply
  #    returns false, so every candidate is tried without pre-filtering.
  $processes = @(Get-Process -Name $script:HarnessProcessName -ErrorAction SilentlyContinue)
  foreach ($process in $processes) {
    try {
      if ([Microsoft.VisualBasic.Interaction]::AppActivate([int]$process.Id)) { return $true }
    } catch {
    }
  }

  # 2) Win32 fallback: find a visible top-level window owned by the process and
  #    restore/raise it directly.
  try {
    if (-not ('DshApprovalWindow' -as [type])) {
      Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class DshApprovalWindow
{
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hWnd, int command);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);

    public static IntPtr Find(string processName)
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
        {
            if (!IsWindowVisible(hWnd)) return true;
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (pid == 0) return true;
            try
            {
                Process owner = Process.GetProcessById((int)pid);
                if (string.Equals(owner.ProcessName, processName, StringComparison.OrdinalIgnoreCase))
                {
                    found = hWnd;
                    return false;
                }
            }
            catch (ArgumentException)
            {
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static bool Activate(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero) return false;
        if (IsIconic(hWnd)) ShowWindow(hWnd, 9); // SW_RESTORE
        ShowWindow(hWnd, 5);                     // SW_SHOW
        return SetForegroundWindow(hWnd);
    }
}
'@ -ErrorAction Stop
    }
    $hWnd = [DshApprovalWindow]::Find($script:HarnessProcessName)
    if ($hWnd -ne [IntPtr]::Zero) {
      return [DshApprovalWindow]::Activate($hWnd)
    }
  } catch {
  }

  return $false
}

try {
  $target = [System.Uri]$Uri
  $kind = $target.Host
  $query = @{}
  foreach ($pair in $target.Query.TrimStart('?').Split('&')) {
    if ([string]::IsNullOrEmpty($pair)) { continue }
    $parts = $pair.Split('=', 2)
    if ($parts.Count -eq 2) {
      $query[$parts[0]] = [System.Uri]::UnescapeDataString($parts[1])
    }
  }

  $port = $query['p']
  $token = $query['t']
  $id = $query['i']
  if ([string]::IsNullOrEmpty($port) -or [string]::IsNullOrEmpty($token)) { exit 0 }

  if ($kind -eq 'focus') {
    Activate-HarnessWindow | Out-Null
  }

  $url = "http://127.0.0.1:$port/$kind`?t=$token&i=$id"
  Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 5 | Out-Null
} catch {
}

exit 0