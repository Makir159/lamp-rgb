# Скачивает портативный OpenRGB нужной версии в vendor/OpenRGB.
# Запуск: npm run setup   (или: powershell -ExecutionPolicy Bypass -File scripts/setup-openrgb.ps1)

$ErrorActionPreference = 'Stop'

$url = 'https://github.com/CalcProgrammer1/OpenRGB/releases/download/release_1.1/OpenRGB_1.1_Windows_64_8e16de2.zip'
$root = Split-Path -Parent $PSScriptRoot
$vendor = Join-Path $root 'vendor'
$zip = Join-Path $vendor 'openrgb.zip'
$target = Join-Path $vendor 'OpenRGB'
$exe = Join-Path $target 'OpenRGB Windows 64-bit\OpenRGB.exe'

if (Test-Path $exe) {
    Write-Host "OpenRGB уже на месте: $exe"
    exit 0
}

New-Item -ItemType Directory -Force -Path $vendor | Out-Null

if (-not (Test-Path $zip)) {
    Write-Host 'Скачиваю OpenRGB 1.1 (Windows 64-bit, ~21 МБ)...'
    Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
}

Write-Host 'Распаковываю...'
if (Test-Path $target) { Remove-Item $target -Recurse -Force }
Expand-Archive -Path $zip -DestinationPath $target -Force

if (-not (Test-Path $exe)) {
    throw "Не нашёл OpenRGB.exe после распаковки: $exe"
}

Write-Host "Готово: $exe"
