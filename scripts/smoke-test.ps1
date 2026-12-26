# Smoke test packaged app: start, wait, verify process & window, screenshot, stop
$exe = Join-Path $PSScriptRoot '..\release\win-unpacked\XMediaDownloader.exe'
$p = Start-Process -FilePath $exe -PassThru
Write-Output "started pid: $($p.Id)"
Start-Sleep -Seconds 9
$alive = Get-Process -Id $p.Id -ErrorAction SilentlyContinue
if (-not $alive) { Write-Output 'FAIL: process exited early'; exit 1 }
Write-Output 'process alive: yes'

# find main window of electron processes
$wins = Get-Process -Name XMediaDownloader -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle }
foreach ($w in $wins) { Write-Output ("window: [" + $w.MainWindowTitle + "]") }

# screenshot full screen
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$shot = Join-Path $env:TEMP 'xdl-packaged.png'
$bmp.Save($shot, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output "screenshot: $shot"

# stop all packaged processes
Get-Process -Name XMediaDownloader -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Write-Output 'stopped'
