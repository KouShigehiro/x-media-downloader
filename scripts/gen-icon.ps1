# Generate app icon (512x512 PNG): dark squircle + blue download arrow + media tray
Add-Type -AssemblyName System.Drawing

$size = 512
$bmp = New-Object System.Drawing.Bitmap($size, $size)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias

# transparent background
$g.Clear([System.Drawing.Color]::Transparent)

# rounded-square background path
$r = 108
$d = $r * 2
$bgPath = New-Object System.Drawing.Drawing2D.GraphicsPath
$bgPath.AddArc(0, 0, $d, $d, 180, 90)
$bgPath.AddArc($size - $d, 0, $d, $d, 270, 90)
$bgPath.AddArc($size - $d, $size - $d, $d, $d, 0, 90)
$bgPath.AddArc(0, $size - $d, $d, $d, 90, 90)
$bgPath.CloseFigure()

$bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
  (New-Object System.Drawing.Point(0, 0)),
  (New-Object System.Drawing.Point(0, $size)),
  [System.Drawing.Color]::FromArgb(255, 22, 22, 28),
  [System.Drawing.Color]::FromArgb(255, 5, 5, 8))
$g.FillPath($bgBrush, $bgPath)

# subtle border highlight
$pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(60, 255, 255, 255), 3)
$g.DrawPath($pen, $bgPath)

# download arrow (stem + head), blue gradient
$arrowBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
  (New-Object System.Drawing.Point(0, 100)),
  (New-Object System.Drawing.Point(0, 380)),
  [System.Drawing.Color]::FromArgb(255, 90, 190, 255),
  [System.Drawing.Color]::FromArgb(255, 10, 132, 255))

$stem = New-Object System.Drawing.RectangleF(226, 120, 60, 170)
$g.FillRectangle($arrowBrush, $stem)
$head = New-Object System.Drawing.Drawing2D.GraphicsPath
$head.AddPolygon(@(
  (New-Object System.Drawing.Point(168, 268)),
  (New-Object System.Drawing.Point(344, 268)),
  (New-Object System.Drawing.Point(256, 386))
))
$g.FillPath($arrowBrush, $head)

# media tray (base bar) as a round-capped thick line
$trayPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 240, 244, 250), 30)
$trayPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$trayPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$g.DrawLine($trayPen, 166, 440, 346, 440)

$g.Dispose()

$outDir = Join-Path $PSScriptRoot '..\build'
if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }
$out = Join-Path $outDir 'icon.png'
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output "saved: $out"
