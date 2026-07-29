# Releases

Built installers and portable binaries are written here by the packaging scripts.

This directory’s **binaries are gitignored**. For GitHub:

1. Run `npm run pack:win` / `pack:linux` / `pack:mac` (or CI).
2. Create a [GitHub Release](https://github.com/Vascon/ClaudeCodeManager/releases/new).
3. Upload the files from this folder (e.g. `ClaudeCodeManager-1.0.0-windows-x64-portable.exe`).

## Expected artifacts

| File pattern | Platform |
|--------------|----------|
| `ClaudeCodeManager-*-windows-*-portable.exe` | Windows portable |
| `ClaudeCodeManager-*-linux-*.AppImage` | Linux portable |
| `ClaudeCodeManager-*-linux-*.deb` | Ubuntu / Debian |
| `ClaudeCodeManager-*-linux-*.tar.gz` | Linux archive |
| `ClaudeCodeManager-*-macos-*.dmg` | macOS disk image |
| `ClaudeCodeManager-*-macos-*.zip` | macOS zip |

---

# Releases (RU)

Собранные бинарники попадают сюда. **В git они не коммитятся.**

1. Соберите через `npm run pack:win` / `pack:linux` / `pack:mac`.
2. Создайте GitHub Release.
3. Прикрепите файлы из этой папки.
