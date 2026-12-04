param(
  [Parameter(Mandatory = $true)]
  [string]$Path,

  [string]$Id,
  [string]$Name,
  [string]$Subtitle = 'Wuthering Waves',
  [double]$Height = 1.75,
  [string]$Animation,
  [string]$Rotation,
  [switch]$Clean
)

# Copia un export de FModel a assets/chars/<id>/ y lo registra en
# data/characters.local.json. Uso:
#   .\tools\import-character.ps1 -Path "C:\...\Exports\...\Zhezhi" -Id zhezhi `
#       -Name "Zhezhi" -Subtitle "Glacio · Rectifier" -Height 1.72 -Animation Idle

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$assetsRoot = Join-Path $root 'assets\chars'
$manifestPath = Join-Path $root 'data\characters.local.json'
if (-not (Test-Path -LiteralPath $manifestPath)) {
  Copy-Item -LiteralPath (Join-Path $root 'data\characters.json') -Destination $manifestPath
}

if (-not (Test-Path -LiteralPath $Path)) {
  Write-Host "No existe: $Path" -ForegroundColor Red
  exit 1
}

$source = (Resolve-Path -LiteralPath $Path).Path
if (Test-Path -LiteralPath $source -PathType Leaf) {
  $source = Split-Path -Parent $source
}

if (-not $Id) {
  $Id = (Split-Path -Leaf $source).ToLowerInvariant() -replace '[^a-z0-9]+', '-'
  $Id = $Id.Trim('-')
}
if (-not $Name) {
  $Name = (Split-Path -Leaf $source)
}

# Archivo principal: el .glb menos profundo; si no hay GLB, el .gltf menos profundo.
$models = Get-ChildItem -LiteralPath $source -Recurse -File -ErrorAction SilentlyContinue |
  Where-Object { $_.Extension -ieq '.glb' -or $_.Extension -ieq '.gltf' }

if (-not $models) {
  Write-Host "No hay .glb ni .gltf en $source" -ForegroundColor Red
  Write-Host "Exporta el modelo desde FModel y vuelve a intentarlo." -ForegroundColor DarkGray
  exit 1
}

$depth = { param($file) ($file.FullName.Substring($source.Length) -split '[\\/]' | Where-Object { $_ }).Count }

$glb = $models | Where-Object { $_.Extension -ieq '.glb' } |
  Sort-Object { & $depth $_ } | Select-Object -First 1

$main = if ($glb) {
  $glb
} else {
  $models | Sort-Object { & $depth $_ } | Select-Object -First 1
}

$dest = Join-Path $assetsRoot $Id

if ($Clean -and (Test-Path -LiteralPath $dest)) {
  Write-Host "Limpiando $dest" -ForegroundColor DarkYellow
  Remove-Item -LiteralPath $dest -Recurse -Force
}

New-Item -ItemType Directory -Force -Path $dest | Out-Null

Write-Host "Copiando $source -> $dest" -ForegroundColor DarkCyan
Get-ChildItem -LiteralPath $source -Force | Copy-Item -Destination $dest -Recurse -Force

# Fuera lo que no sirve en el navegador (y pesa).
Get-ChildItem -LiteralPath $dest -Recurse -File |
  Where-Object { $_.Extension -match '^\.(uasset|uexp|ubulk|pak|sig)$' } |
  Remove-Item -Force -ErrorAction SilentlyContinue

$mainRel = $main.FullName.Substring($source.Length).TrimStart('\', '/') -replace '\\', '/'
$fileRel = "assets/chars/$Id/$mainRel"

if (-not (Test-Path -LiteralPath (Join-Path $root $fileRel))) {
  Write-Host "Aviso: no encuentro $fileRel después de copiar." -ForegroundColor Yellow
}

# Manifiesto
$json = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $json.characters) {
  $json | Add-Member -NotePropertyName characters -NotePropertyValue @() -Force
}

$entry = [ordered]@{
  id       = $Id
  name     = $Name
  subtitle = $Subtitle
  file     = $fileRel
  height   = $Height
  credit   = 'Modelo extraído de Wuthering Waves · Kuro Games'
}
if ($Animation) { $entry.animation = $Animation }
if ($Rotation) {
  $parts = $Rotation -split '[,\s]+' | Where-Object { $_ -ne '' } | ForEach-Object { [double]$_ }
  if ($parts.Count -eq 3) { $entry.rotation = @($parts) } else {
    Write-Host "Rotation ignorada: usa tres números, p. ej. 0,90,0" -ForegroundColor Yellow
  }
}

$existing = $json.characters | Where-Object { $_.id -eq $Id } | Select-Object -First 1
if ($existing) {
  foreach ($key in $entry.Keys) {
    $existing | Add-Member -NotePropertyName $key -NotePropertyValue $entry[$key] -Force
  }
  Write-Host "Entrada '$Id' actualizada en el manifiesto." -ForegroundColor DarkCyan
} else {
  $json.characters = @($json.characters) + [pscustomobject]$entry
  Write-Host "Entrada '$Id' añadida al manifiesto." -ForegroundColor DarkCyan
}

$out = $json | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText($manifestPath, $out, (New-Object System.Text.UTF8Encoding($false)))

Write-Host ""
Write-Host "Listo: $Name ($Id)" -ForegroundColor Green
Write-Host "  modelo : $fileRel"
Write-Host "  destino: $dest"
Write-Host ""
Write-Host "Abre http://localhost:5180/?id=$Id (o recarga con Ctrl+F5)." -ForegroundColor Cyan
Write-Host "Si el modelo sale girado, añade `"rotation`": [0, 90, 0] en data/characters.local.json." -ForegroundColor DarkGray
