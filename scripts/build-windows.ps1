# Build portable Windows x64 EXE
# Output: releases/ClaudeCodeManager-*-windows-*-portable.exe

$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)

Write-Host "==> Generating icons..." -ForegroundColor Cyan
npm run icons
if ($LASTEXITCODE -ne 0) { throw "icon generation failed" }

Write-Host "==> Building app..." -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) { throw "electron-vite build failed" }

Write-Host "==> Packaging Windows portable EXE..." -ForegroundColor Cyan
npx electron-builder --win portable --x64
if ($LASTEXITCODE -ne 0) { throw "electron-builder failed" }

# Keep only portable artifacts (remove unpacked / yaml helpers)
Get-ChildItem ".\releases" -ErrorAction SilentlyContinue | Where-Object {
  $_.PSIsContainer -or $_.Name -match 'builder-.*\.ya?ml$|\.blockmap$'
} | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

$exe = Get-ChildItem ".\releases" -Filter "*portable.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $exe) { throw "Portable EXE not found in releases\" }

Write-Host ""
Write-Host "Done." -ForegroundColor Green
Write-Host ("Portable EXE: " + $exe.FullName)
Write-Host ("Size: {0:N1} MB" -f ($exe.Length / 1MB))
