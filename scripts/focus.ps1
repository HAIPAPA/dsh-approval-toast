param(
  [string]$ProcessName = 'DeepSeek Harness'
)

$ErrorActionPreference = 'Stop'

try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DshOneShotForeground {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
}
'@
  $handle = [DshOneShotForeground]::GetForegroundWindow()
  if ($handle -eq [IntPtr]::Zero) { exit 1 }
  $processId = [uint32]0
  [void][DshOneShotForeground]::GetWindowThreadProcessId($handle, [ref]$processId)
  if ($processId -eq 0) { exit 1 }
  $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
  if ($null -ne $process -and $process.ProcessName -eq $ProcessName) { exit 0 }
  exit 1
} catch {
  exit 2
}