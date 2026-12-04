param(
  [Parameter(Mandatory = $true)]
  [string]$Model,

  [string]$AnimDir,
  [string[]]$Anims,
  [string]$Out,
  [string]$MaterialsFrom,
  [string]$Blender,
  [double]$Scale = 0.01,
  [double]$Fps = 30,
  [int]$TextureSize = 0,
  [switch]$NoMorph,

  # Si se indica -Id, además copia el resultado a assets/chars/<id>/ y lo registra.
  [string]$Id,
  [string]$Name,
  [string]$Subtitle = 'Wuthering Waves',
  [double]$Height = 1.75,
  [string]$Animation,
  [string]$Rotation
)

# Convierte .uemodel + .ueanim de FModel en un GLB con animaciones usando Blender
# headless (addon UEFormat ya instalado). Con .uemodel, los materiales se texturizan
# solos a partir de los MI_*.json + PNG de la carpeta del modelo.
#
#   .\tools\convert-character.ps1 -Model "C:\...\SKM_Zhezhi.uemodel" `
#       -AnimDir "C:\...\Animaciones" -Id zhezhi -Name "Zhezhi" -Height 1.72 `
#       -TextureSize 1024

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$script = Join-Path $root 'tools\ueformat-to-glb.py'

if (-not (Test-Path -LiteralPath $Model)) {
  Write-Host "No existe el modelo: $Model" -ForegroundColor Red
  exit 1
}
if (-not (Test-Path -LiteralPath $script)) {
  Write-Host "Falta $script" -ForegroundColor Red
  exit 1
}

if (-not $Blender) {
  $toolRoot = 'C:\Users\Blue\Documents\Herramientas'
  $found = Get-ChildItem -LiteralPath $toolRoot -Directory -Filter 'blender-*-windows-x64' -ErrorAction SilentlyContinue |
    Sort-Object Name -Descending | Select-Object -First 1
  if ($found -and (Test-Path -LiteralPath (Join-Path $found.FullName 'blender.exe'))) {
    $Blender = Join-Path $found.FullName 'blender.exe'
  }
}
if (-not $Blender -or -not (Test-Path -LiteralPath $Blender)) {
  Write-Host "No encuentro blender.exe. Pásalo con -Blender ""C:\ruta\blender.exe""." -ForegroundColor Red
  exit 1
}

$modelPath = (Resolve-Path -LiteralPath $Model).Path
if (-not $Out) {
  if ($Id) {
    # GLB temporal aislado: al registrar solo se copia el modelo, no las texturas sueltas.
    $Out = Join-Path $env:TEMP (Join-Path 'wuwa-convert' (Join-Path $Id ($Id + '.glb')))
  } else {
    $Out = Join-Path (Split-Path -Parent $modelPath) (([System.IO.Path]::GetFileNameWithoutExtension($modelPath)) + '.glb')
  }
}
$outPath = [System.IO.Path]::GetFullPath($Out)

$blenderArgs = @('--background', '--python', $script, '--', '--model', $modelPath, '--out', $outPath,
  '--scale', $Scale, '--fps', $Fps)
if ($TextureSize -gt 0) { $blenderArgs += @('--texture-size', $TextureSize) }
if ($AnimDir) { $blenderArgs += @('--anim-dir', (Resolve-Path -LiteralPath $AnimDir).Path) }
if ($MaterialsFrom) { $blenderArgs += @('--materials-from', (Resolve-Path -LiteralPath $MaterialsFrom).Path) }
foreach ($anim in ($Anims -split ',')) {
  $clean = $anim.Trim().Trim('"')
  if ($clean) { $blenderArgs += @('--anim', $clean) }
}
if ($NoMorph) { $blenderArgs += '--no-morph' }

Write-Host "Blender: $Blender" -ForegroundColor DarkGray
Write-Host "Modelo : $modelPath" -ForegroundColor DarkGray
Write-Host "Salida : $outPath" -ForegroundColor DarkGray
if ($TextureSize -gt 0) { Write-Host "Texturas: $TextureSize px" -ForegroundColor DarkGray }

& $Blender @blenderArgs
if ($LASTEXITCODE -ne 0) {
  Write-Host "Blender terminó con código $LASTEXITCODE. Revisa los mensajes de arriba." -ForegroundColor Red
  exit $LASTEXITCODE
}
if (-not (Test-Path -LiteralPath $outPath)) {
  Write-Host "No se generó $outPath" -ForegroundColor Red
  exit 1
}

$sizeMb = (Get-Item -LiteralPath $outPath).Length / 1MB
Write-Host ""
Write-Host ("GLB listo: {0} ({1:N1} MB)" -f $outPath, $sizeMb) -ForegroundColor Green

if ($Id) {
  $import = Join-Path $root 'tools\import-character.ps1'
  $copyArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $import,
    '-Path', (Split-Path -Parent $outPath), '-Id', $Id, '-Height', $Height, '-Subtitle', $Subtitle)
  if ($Name) { $copyArgs += @('-Name', $Name) }
  if ($Animation) { $copyArgs += @('-Animation', $Animation) }
  if ($Rotation) { $copyArgs += @('-Rotation', $Rotation) }
  & powershell @copyArgs
} else {
  Write-Host "Para verlo ya: arrastra el .glb a http://localhost:5180" -ForegroundColor Cyan
  Write-Host "Para dejarlo fijo: repite con -Id <nombre> -Name `"<Nombre>`"" -ForegroundColor DarkGray
}
