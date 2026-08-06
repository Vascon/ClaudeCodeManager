#!/usr/bin/env bash
# Build Linux packages: AppImage (portable), .deb (Ubuntu/Debian), .tar.gz
# Run on Linux (or Windows via electron-builder cross-build where supported).
# Output: releases/ClaudeCodeManager-*-linux-*

set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Generating icons..."
npm run icons

echo "==> Building app + CLI..."
npm run build

# electron-builder copies extraResources verbatim, including the mode bit.
chmod +x build/cli/claude-manager

echo "==> Packaging Linux (AppImage + deb + tar.gz, x64)..."
echo "Note: AppImage and .deb require a Linux host (or GitHub Actions)."
npx electron-builder --linux AppImage deb tar.gz --x64

# Remove intermediate unpacked dirs / builder yaml
find releases -maxdepth 1 -type d -name 'linux-unpacked' -exec rm -rf {} + 2>/dev/null || true
find releases -maxdepth 1 -type f \( -name 'builder-*.yml' -o -name '*.blockmap' \) -delete 2>/dev/null || true

echo ""
echo "Done. Artifacts in ./releases :"
ls -lh releases/ClaudeCodeManager-*-linux-* 2>/dev/null || ls -lh releases/
