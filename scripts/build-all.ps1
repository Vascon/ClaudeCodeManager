# Build everything possible on this host (Windows).
# - Always: Windows portable EXE
# - Tries: Linux AppImage / deb / tar.gz (cross-build)
# - Skips: macOS (requires a Mac)

$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)

New-Item -ItemType Directory -Force -Path ".\releases" | Out-Null

Write-Host "======== Windows portable ========" -ForegroundColor Cyan
& "$PSScriptRoot\build-windows.ps1"
if ($LASTEXITCODE -ne 0) { throw "Windows build failed" }

Write-Host ""
Write-Host "======== Linux packages (cross-build) ========" -ForegroundColor Cyan
# AppImage needs symlinks — usually fails on Windows. Build deb + tar.gz here;
# AppImage is produced by scripts/build-linux.sh on Linux / GitHub Actions.
try {
  npm run icons
  if ($LASTEXITCODE -ne 0) { throw "icons failed" }
  npm run build
  if ($LASTEXITCODE -ne 0) { throw "build failed" }
  npx electron-builder --linux deb tar.gz --x64
  if ($LASTEXITCODE -ne 0) { throw "electron-builder linux failed" }
  Get-ChildItem ".\releases" -ErrorAction SilentlyContinue | Where-Object {
    $_.PSIsContainer -or $_.Name -match 'builder-.*\.ya?ml$|\.blockmap$|^__appImage'
  } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host "Linux deb + tar.gz OK (AppImage: build on Linux/CI)" -ForegroundColor Green
} catch {
  Write-Host "Linux cross-build failed (use Ubuntu CI for full set). Skipping." -ForegroundColor Yellow
  Write-Host $_
}

Write-Host ""
Write-Host "======== macOS ========" -ForegroundColor Cyan
Write-Host "Skipped on Windows. Run scripts/build-macos.sh on a Mac." -ForegroundColor Yellow

Write-Host ""
Write-Host "Artifacts in .\releases :" -ForegroundColor Green
Get-ChildItem ".\releases" -File | Format-Table Name, @{N='MB';E={[math]::Round($_.Length/1MB,1)}} -AutoSize
