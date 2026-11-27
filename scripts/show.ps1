param(
  [Parameter(Mandatory = $true)][string]$XmlPath,
  [Parameter(Mandatory = $true)][string]$Tag,
  [string]$Aumid = 'com.deepseek.dsh'
)

$ErrorActionPreference = 'Stop'

try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

  $xmlText = Get-Content -LiteralPath $XmlPath -Raw -Encoding UTF8
  $document = New-Object Windows.Data.Xml.Dom.XmlDocument
  $document.LoadXml($xmlText)

  $toast = New-Object Windows.UI.Notifications.ToastNotification $document
  $toast.Tag = $Tag

  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($Aumid)
  $notifier.Show($toast)
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}

exit 0