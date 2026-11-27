param(
  [Parameter(Mandatory = $true)][int]$Port,
  [string]$ProcessName = 'DeepSeek Harness',
  [int]$IntervalMs = 700,
  [int]$HeartbeatMs = 5000
)

# Fallback foreground watcher. The plugin normally reads the foreground window
# through koffi in-process; this script is only started when that is impossible.
#
# The loopback token arrives through the environment instead of the command
# line, so it never shows up in process listings.
$ErrorActionPreference = 'SilentlyContinue'
$logPath = Join-Path $env:TEMP 'dsh-approval-toast.log'
$token = $env:DSH_APPROVAL_TOAST_TOKEN
if ([string]::IsNullOrEmpty($token)) { exit 0 }

function Write-WatchLog([string]$message) {
  try {
    Add-Content -LiteralPath $logPath -Value ("{0} watch: {1}" -f (Get-Date).ToString('HH:mm:ss.fff'), $message)
  } catch {
  }
}

try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DshForegroundState {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
}
'@
} catch {
  Write-WatchLog ("Add-Type failed: " + $_.Exception.Message)
  exit 0
}

Write-WatchLog ("started for port $Port")
$last = -1
$lastSent = [datetime]::MinValue
$failures = 0

while ($true) {
  $focused = $last
  $handle = [DshForegroundState]::GetForegroundWindow()
  if ($handle -ne [IntPtr]::Zero) {
    $processId = [uint32]0
    [void][DshForegroundState]::GetWindowThreadProcessId($handle, [ref]$processId)
    if ($processId -ne 0) {
      $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
      if ($null -ne $process) {
        $focused = if ($process.ProcessName -eq $ProcessName) { 1 } else { 0 }
      }
    }
  }

  $now = Get-Date
  $due = ($focused -ne $last) -or (($now - $lastSent).TotalMilliseconds -ge $HeartbeatMs)
  if ($due -and $focused -ne -1) {
    try {
      $url = "http://127.0.0.1:$Port/state`?t=$token&f=$focused"
      Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 3 | Out-Null
      $last = $focused
      $lastSent = $now
      $failures = 0
    } catch {
      $failures++
      # Never log the exception text: the failing request URL carries the
      # loopback token, and the token must never reach a log file.
      Write-WatchLog ("state post failed (" + $failures + ")")
      if ($failures -ge 5) { exit 0 }
      Start-Sleep -Seconds 1
      continue
    }
  }

  Start-Sleep -Milliseconds $IntervalMs
}