# Screenshot of the LUCAS desktop window, to show it is the real app and not a browser tab.
#   powershell -NoProfile -File scripts/shot-window.ps1
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

# The window is frameless, so it may report no title: pick the biggest visible top-level
# window owned by an electron/LUCAS process instead.
$best = $null
$bestArea = 0
$bestRect = New-Object Win+RECT
foreach ($proc in Get-Process | Where-Object { $_.ProcessName -in @("electron", "LUCAS") -and $_.MainWindowHandle -ne 0 }) {
  $rect = New-Object Win+RECT
  [Win]::GetWindowRect($proc.MainWindowHandle, [ref]$rect) | Out-Null
  $width = $rect.Right - $rect.Left
  $height = $rect.Bottom - $rect.Top
  if ($width -lt 400 -or $height -lt 300) { continue }
  if (-not [Win]::IsWindowVisible($proc.MainWindowHandle)) { continue }
  $area = $width * $height
  if ($area -gt $bestArea) {
    $bestArea = $area
    $best = $proc
    $bestRect = $rect
  }
}

if (-not $best) { Write-Output "no LUCAS window"; exit 1 }
$width = $bestRect.Right - $bestRect.Left
$height = $bestRect.Bottom - $bestRect.Top
Write-Output "window: $($best.ProcessName) $($best.Id) ${width}x${height}"

[Win]::ShowWindow($best.MainWindowHandle, 9) | Out-Null
[Win]::SetForegroundWindow($best.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 800

$bmp = New-Object System.Drawing.Bitmap $width, $height
$graphics = [System.Drawing.Graphics]::FromImage($bmp)
$graphics.CopyFromScreen($bestRect.Left, $bestRect.Top, 0, 0, $bmp.Size)

$out = Join-Path (Get-Location) "test-results\demo\desktop-window.png"
New-Item -ItemType Directory -Force -Path (Split-Path $out) | Out-Null
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose()
$bmp.Dispose()
Write-Output "saved $out"
