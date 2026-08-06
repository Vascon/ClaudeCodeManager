#!/usr/bin/env bash
# Build macOS packages: DMG + ZIP (universal by default)
# Must be run on macOS. Signing is optional (unsigned builds work locally).
# Output: releases/ClaudeCodeManager-*-macos-*

set -euo pipefail
cd "$(dirname "$0")/.."

ARCH_FLAG="--universal"
if [[ "${1:-}" == "arm64" ]]; then
  ARCH_FLAG="--arm64"
elif [[ "${1:-}" == "x64" ]]; then
  ARCH_FLAG="--x64"
fi

echo "==> Generating icons..."
npm run icons

echo "==> Building app + CLI..."
npm run build

# electron-builder copies extraResources verbatim, including the mode bit.
chmod +x build/cli/claude-manager

echo "==> Packaging macOS (dmg + zip) ${ARCH_FLAG}..."
# CSC_IDENTITY_AUTO_DISCOVERY=false skips code signing if no cert is present
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dmg zip ${ARCH_FLAG}

find releases -maxdepth 1 -type d -name 'mac*' -exec rm -rf {} + 2>/dev/null || true
find releases -maxdepth 1 -type f \( -name 'builder-*.yml' -o -name '*.blockmap' \) -delete 2>/dev/null || true

echo ""
echo "Done. Artifacts in ./releases :"
ls -lh releases/ClaudeCodeManager-*-macos-* 2>/dev/null || ls -lh releases/
