param(
  [Parameter(Mandatory = $true)][string]$Tag,
  [string]$Aumid = 'com.deepseek.dsh'
)

$ErrorActionPreference = 'SilentlyContinue'

try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.UI.Notifications.ToastNotificationManager]::History.Remove($Tag, $Aumid) | Out-Null
} catch {
}

exit 0