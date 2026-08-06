# Releases

Built installers and portable binaries are written here by the packaging scripts.

This directory’s **binaries are gitignored**. Published downloads live on
[GitHub Releases](https://github.com/Vascon/ClaudeCodeManager/releases).

## How releases are published

1. Bump `version` in `package.json` and update README download links.
2. Tag `vX.Y.Z` and push the tag (`git push origin vX.Y.Z`).
3. CI builds Windows / Linux / macOS / CLI and publishes a GitHub Release with
   all artifacts attached.

Manual fallback: run `npm run pack:win` / `pack:linux` / `pack:mac` /
`dist:cli`, then upload files from this folder to a GitHub Release.

## Expected artifacts

| File pattern | Platform |
|--------------|----------|
| `ClaudeCodeManager-*-windows-*-portable.exe` | Windows portable |
| `ClaudeCodeManager-*-linux-*.AppImage` | Linux portable |
| `ClaudeCodeManager-*-linux-*.deb` | Ubuntu / Debian |
| `ClaudeCodeManager-*-linux-*.tar.gz` | Linux archive |
| `ClaudeCodeManager-*-macos-*.dmg` | macOS disk image |
| `ClaudeCodeManager-*-macos-*.zip` | macOS zip |
| `ClaudeCodeManager-CLI-*.tar.gz` | Standalone CLI (all platforms) |

## Published versions

- [v1.3.0](https://github.com/Vascon/ClaudeCodeManager/releases/tag/v1.3.0) (latest)
- [v1.2.1](https://github.com/Vascon/ClaudeCodeManager/releases/tag/v1.2.1)
- [v1.2.0](https://github.com/Vascon/ClaudeCodeManager/releases/tag/v1.2.0)
- [v1.1.0](https://github.com/Vascon/ClaudeCodeManager/releases/tag/v1.1.0)
- [v1.0.0](https://github.com/Vascon/ClaudeCodeManager/releases/tag/v1.0.0)

---

# Releases (RU)

Собранные бинарники попадают сюда. **В git они не коммитятся.** Готовые
загрузки — на [GitHub Releases](https://github.com/Vascon/ClaudeCodeManager/releases).

1. Поднимите `version` в `package.json`, обновите ссылки в README.
2. Поставьте тег `vX.Y.Z` и запушьте его.
3. CI соберёт Windows / Linux / macOS / CLI и опубликует GitHub Release.
