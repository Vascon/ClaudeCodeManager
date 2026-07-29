# Claude Code Manager

[English](#english) · [Русский](#русский)

GUI for managing local [Claude Code](https://code.claude.com) sessions — tabs, chat, model/mode, slash-command picker, and **automatic resume after the 5-hour usage limit**.

Works **only through the installed Claude Code CLI**. No Anthropic API keys, no OAuth, no cloud calls from this app. No user chat data stored by the utility.

**Repository:** [github.com/Vascon/ClaudeCodeManager](https://github.com/Vascon/ClaudeCodeManager)

---

<a id="english"></a>

## English

### Features

- Lists sessions from Claude Code (`~/.claude/projects` + `claude agents --json`)
- Tabbed UI similar to the Claude app
- Prompts via `claude -p --resume … --input-format stream-json --output-format stream-json`
- Slash-command menu when typing `/`
- Model & permission mode restored per session from the transcript
- **5-hour auto-resume** (per tab, hourglass icon): pause on limit → wait until reset + ~1.5–2 min → continue same session
- Stop button / `Esc` to cancel the current turn

### Requirements

- [Claude Code](https://code.claude.com) installed and logged in
- Node.js 20+ (for development / packaging)
- OS: Windows 10/11, macOS 12+, or Linux (Ubuntu 22.04+ / Debian-based recommended)

### Testing status

**Only the Windows portable build has been tested** by the author so far.

Linux and macOS packages can be built (see scripts / GitHub Actions), but they have **not** been verified on real machines yet. If you try Claude Code Manager on **macOS** or **Linux**, please [open an issue](https://github.com/Vascon/ClaudeCodeManager/issues) and share what worked or what broke — that feedback is very welcome.

### Download (binaries)

Prebuilt files are produced under [`releases/`](./releases/) when you run the build scripts (or attach them to a [GitHub Release](https://github.com/Vascon/ClaudeCodeManager/releases)).

| Platform | Artifact | Notes |
|----------|----------|--------|
| Windows x64 | `ClaudeCodeManager-*-windows-x64-portable.exe` | Tested |
| Linux x64 | `ClaudeCodeManager-*-linux-x64.tar.gz` | Built; needs community testing |
| Linux AppImage | `ClaudeCodeManager-*-linux-*.AppImage` | Build on Linux / CI; needs testing |
| Ubuntu / Debian `.deb` | `ClaudeCodeManager-*-linux-*.deb` | Build on Linux / CI; needs testing |
| macOS | `ClaudeCodeManager-*-macos-*.dmg` / `.zip` | Build on Mac / CI; needs testing |

### Development

```bash
git clone https://github.com/Vascon/ClaudeCodeManager.git
cd ClaudeCodeManager
npm install
npm run icons
npm run dev
```

### Build

```bash
# Icons (CC logo → build/icon.ico + build/icon.png)
npm run icons

# Windows portable (PowerShell)
npm run pack:win
# or: ./scripts/build-windows.ps1

# Linux AppImage + .deb + .tar.gz
npm run pack:linux
# or: ./scripts/build-linux.sh

# macOS DMG + ZIP (macOS host only)
npm run pack:mac
# or: ./scripts/build-macos.sh
#     ./scripts/build-macos.sh arm64
#     ./scripts/build-macos.sh x64

# On Windows: portable EXE + attempt Linux cross-build
npm run pack:all
```

Artifacts are written to **`releases/`** (gitignored binaries — upload them to GitHub Releases).

### Privacy

- No chat history / credentials / settings written by this app
- Auto-resume flags are **in-memory only**
- Transcripts stay in Claude Code’s own files

### License

Open source under the **[MIT License](./LICENSE)**.

You may use, copy, modify, merge, publish, distribute, sublicense, and/or sell this software **for any purpose**, including commercial use, provided you keep the copyright and license notice. The software is provided “as is”, without warranty.

---

<a id="русский"></a>

## Русский

### Возможности

- Список сессий Claude Code (`~/.claude/projects` + `claude agents --json`)
- Вкладки и интерфейс в духе приложения Claude
- Промпты через локальный CLI (`stream-json`)
- Меню команд при вводе `/`
- Model и Mode подтягиваются из транскрипта конкретной сессии
- **Автовозобновление после 5-часового лимита** (иконка песочных часов на вкладке)
- Кнопка Stop / `Esc` — отмена текущего хода

### Требования

- Установленный и авторизованный [Claude Code](https://code.claude.com)
- Node.js 20+ (для разработки и сборки)
- Windows 10/11, macOS 12+ или Linux (удобнее всего Ubuntu 22.04+ / Debian)

### Статус тестирования

**Автором протестирована только Windows portable-сборка.**

Пакеты для Linux и macOS можно собрать (скрипты / GitHub Actions), но на реальных машинах они **ещё не проверялись**. Если вы запускаете Claude Code Manager на **macOS** или **Linux**, пожалуйста [напишите в Issues](https://github.com/Vascon/ClaudeCodeManager/issues), что сработало или где сломалось — буду рад обратной связи.

### Скачать (сборки)

Готовые файлы появляются в [`releases/`](./releases/) после скриптов сборки (их же удобно прикреплять к [GitHub Release](https://github.com/Vascon/ClaudeCodeManager/releases)).

| Платформа | Файл | Заметки |
|-----------|------|---------|
| Windows x64 | `ClaudeCodeManager-*-windows-x64-portable.exe` | Протестировано |
| Linux x64 | `ClaudeCodeManager-*-linux-x64.tar.gz` | Собрано; нужны тесты сообщества |
| Linux AppImage | `ClaudeCodeManager-*-linux-*.AppImage` | Сборка на Linux / CI; нужны тесты |
| Ubuntu / Debian `.deb` | `ClaudeCodeManager-*-linux-*.deb` | Сборка на Linux / CI; нужны тесты |
| macOS | `ClaudeCodeManager-*-macos-*.dmg` / `.zip` | Сборка на Mac / CI; нужны тесты |

### Разработка

```bash
git clone https://github.com/Vascon/ClaudeCodeManager.git
cd ClaudeCodeManager
npm install
npm run icons
npm run dev
```

### Сборка

```bash
npm run icons

# Windows portable
npm run pack:win

# Linux: AppImage + deb (Ubuntu) + tar.gz
npm run pack:linux

# macOS (только на Mac)
npm run pack:mac

# На Windows: EXE + попытка Linux cross-build
npm run pack:all
```

Артефакты — в **`releases/`** (бинарники в git не коммитятся; загружайте их в GitHub Releases).

### Приватность

- Утилита **не хранит** историю чатов, токены и настройки пользователя
- Флаги auto-resume только в оперативной памяти
- Транскрипты остаются у Claude Code

### Лицензия

Открытый исходный код, лицензия **[MIT](./LICENSE)**.

Можно свободно использовать, копировать, изменять, распространять и продавать этот код **в любых целях**, в том числе коммерческих, при сохранении текста лицензии и копирайта. Софт предоставляется «как есть», без гарантий.
