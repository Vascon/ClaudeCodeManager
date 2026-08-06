# Claude Code Manager

[English](#english) · [Русский](#русский)

GUI **and CLI** for managing local [Claude Code](https://code.claude.com) sessions — tabs, chat, model/mode, slash-command picker, **plan usage limits**, and **automatic resume after the 5-hour usage limit**.

The `claude-manager` command runs in the current directory just like `claude`, and shares its
settings, session handling and auto-resume logic with the desktop app — see **[docs/CLI.md](docs/CLI.md)**.

Works **only through the installed Claude Code CLI** for chat. Plan usage is read with the same Claude Code login (no separate API keys). No user chat data is stored by this utility.

**Repository:** [github.com/Vascon/ClaudeCodeManager](https://github.com/Vascon/ClaudeCodeManager) · **Releases:** [All versions](https://github.com/Vascon/ClaudeCodeManager/releases)

![Claude Code Manager screenshot](assets/screenshot.png)

## Download

**Latest: [v1.3.0](https://github.com/Vascon/ClaudeCodeManager/releases/tag/v1.3.0)** · [All releases](https://github.com/Vascon/ClaudeCodeManager/releases)

| Platform | Download | Status |
|----------|----------|--------|
| **Windows x64** (portable) | [ClaudeCodeManager-1.3.0-windows-x64-portable.exe](https://github.com/Vascon/ClaudeCodeManager/releases/download/v1.3.0/ClaudeCodeManager-1.3.0-windows-x64-portable.exe) | Tested |
| **Linux x64** (`.tar.gz`) | [ClaudeCodeManager-1.3.0-linux-x64.tar.gz](https://github.com/Vascon/ClaudeCodeManager/releases/download/v1.3.0/ClaudeCodeManager-1.3.0-linux-x64.tar.gz) | Needs community testing |
| **Linux x64** (AppImage) | [ClaudeCodeManager-1.3.0-linux-x86_64.AppImage](https://github.com/Vascon/ClaudeCodeManager/releases/download/v1.3.0/ClaudeCodeManager-1.3.0-linux-x86_64.AppImage) | Needs community testing |
| **Linux x64** (`.deb`) | [ClaudeCodeManager-1.3.0-linux-amd64.deb](https://github.com/Vascon/ClaudeCodeManager/releases/download/v1.3.0/ClaudeCodeManager-1.3.0-linux-amd64.deb) | Needs community testing |
| **macOS** (universal DMG) | [ClaudeCodeManager-1.3.0-macos-universal.dmg](https://github.com/Vascon/ClaudeCodeManager/releases/download/v1.3.0/ClaudeCodeManager-1.3.0-macos-universal.dmg) | Needs community testing |
| **macOS** (universal ZIP) | [ClaudeCodeManager-1.3.0-macos-universal.zip](https://github.com/Vascon/ClaudeCodeManager/releases/download/v1.3.0/ClaudeCodeManager-1.3.0-macos-universal.zip) | Needs community testing |
| **CLI** (standalone, all platforms) | [ClaudeCodeManager-CLI-1.3.0.tar.gz](https://github.com/Vascon/ClaudeCodeManager/releases/download/v1.3.0/ClaudeCodeManager-CLI-1.3.0.tar.gz) | Needs community testing |

### All releases

- **[v1.3.0](https://github.com/Vascon/ClaudeCodeManager/releases/tag/v1.3.0)** — CLI (`claude-manager`) + cost controls (latest)
- [v1.2.1](https://github.com/Vascon/ClaudeCodeManager/releases/tag/v1.2.1) — Claude Code CLI OAuth login restore
- [v1.2.0](https://github.com/Vascon/ClaudeCodeManager/releases/tag/v1.2.0) — model picker, AskUserQuestion, auto-resume fixes
- [v1.1.0](https://github.com/Vascon/ClaudeCodeManager/releases/tag/v1.1.0) — plan usage limits in the sidebar
- [v1.0.0](https://github.com/Vascon/ClaudeCodeManager/releases/tag/v1.0.0) — initial release

Requires installed & logged-in [Claude Code](https://code.claude.com).

---

<a id="english"></a>

## English

### Features

- Lists sessions from Claude Code (`~/.claude/projects` + `claude agents --json`)
- Tabbed UI similar to the Claude app
- Prompts via `claude -p --resume … --input-format stream-json --output-format stream-json`
- Slash-command menu when typing `/`
- Model picker (primary + more models) and Fast mode
- Interactive AskUserQuestion / permission prompts in the UI
- Right-click to delete a session from Recents
- Model & permission mode restored per session from the transcript
- **Plan usage limits** in the sidebar (5h / weekly), same data as Claude Code `/usage`
- **5-hour auto-resume** (per tab, hourglass icon): pause on limit → wait until reset + ~1.5–2 min → continue same session
- Fast startup with skeleton loading while sessions/usage load
- Stop button / `Esc` to cancel the current turn
- Unit tests (`npm test`) run in CI before packaging

### CLI

`claude-manager` is the same manager without the window. It starts in the directory you run it
from, streams the same tool rows and prompts, and uses **one implementation** of session
handling, limit detection and auto-resume — settings changed in the GUI apply to it immediately.

```bash
cd ~/projects/my-app
claude-manager                 # new session here, auto-resume on
claude-manager -c              # continue the newest session in this directory
claude-manager -p "run the tests and fix what breaks"
claude-manager usage           # 5-hour / weekly plan limits
```

Install and full reference: **[docs/CLI.md](docs/CLI.md)** (Windows, Linux, macOS).

### Requirements

- [Claude Code](https://code.claude.com) installed and logged in
- Node.js 22.12+ (for development / packaging)
- OS: Windows 10/11, macOS 12+, or Linux (Ubuntu 22.04+ / Debian-based recommended)

### Testing status

**Only the Windows portable build has been tested** by the author so far.

Linux and macOS packages can be built (see scripts / GitHub Actions), but they have **not** been verified on real machines yet. If you try Claude Code Manager on **macOS** or **Linux**, please [open an issue](https://github.com/Vascon/ClaudeCodeManager/issues) and share what worked or what broke — that feedback is very welcome.

### Development

```bash
git clone https://github.com/Vascon/ClaudeCodeManager.git
cd ClaudeCodeManager
npm install
npm run icons
npm test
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

# Standalone CLI archive (one build, runs on all three platforms)
npm run dist:cli
```

`npm run build` builds the GUI **and** the CLI; every desktop package ships the CLI in its
resources directory.

Artifacts are written to **`releases/`** locally; published downloads are on [GitHub Releases](https://github.com/Vascon/ClaudeCodeManager/releases).

### Privacy

- No chat history or credentials written by this app
- Auto-resume flags are **in-memory only**
- Transcripts stay in Claude Code’s own files
- Plan usage is fetched with the existing Claude Code OAuth login (same source as `/usage`)
- The only file written is `manager-settings.json` (cost-control options, plus handoff notes
  when *handoff-resume* is enabled) — shared by the GUI and the CLI; paths in [docs/CLI.md](docs/CLI.md)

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
- Выбор модели (основные + more models) и Fast mode
- Интерактивные AskUserQuestion / permission-запросы в UI
- Удаление сессии правым кликом в Recents
- Model и Mode подтягиваются из транскрипта конкретной сессии
- **Лимиты плана** в сайдбаре (5h / weekly), как в Claude Code `/usage`
- **Автовозобновление после 5-часового лимита** (иконка песочных часов на вкладке)
- Быстрый старт со skeleton-загрузкой, пока подтягиваются сессии и usage
- Кнопка Stop / `Esc` — отмена текущего хода
- Юнит-тесты (`npm test`) в CI перед сборкой пакетов

### CLI

`claude-manager` — тот же менеджер, только без окна. Запускается в текущей директории,
показывает те же карточки инструментов и запросы, и использует **одну реализацию** работы
с сессиями, определения лимита и автовозобновления — настройки, изменённые в GUI,
действуют в нём сразу.

```bash
cd ~/projects/my-app
claude-manager                 # новая сессия здесь, автовозобновление включено
claude-manager -c              # продолжить последнюю сессию в этой директории
claude-manager -p "прогони тесты и почини что упало"
claude-manager usage           # лимиты плана: 5 часов / неделя
```

Установка и полное описание: **[docs/CLI.md](docs/CLI.md)** (Windows, Linux, macOS).

### Требования

- Установленный и авторизованный [Claude Code](https://code.claude.com)
- Node.js 22.12+ (для разработки и сборки)
- Windows 10/11, macOS 12+ или Linux (удобнее всего Ubuntu 22.04+ / Debian)

### Статус тестирования

**Автором протестирована только Windows portable-сборка.**

Пакеты для Linux и macOS можно собрать (скрипты / GitHub Actions), но на реальных машинах они **ещё не проверялись**. Если вы запускаете Claude Code Manager на **macOS** или **Linux**, пожалуйста [напишите в Issues](https://github.com/Vascon/ClaudeCodeManager/issues), что сработало или где сломалось — буду рад обратной связи.

### Разработка

```bash
git clone https://github.com/Vascon/ClaudeCodeManager.git
cd ClaudeCodeManager
npm install
npm run icons
npm test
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

# Отдельный архив CLI (одна сборка, работает на всех трёх платформах)
npm run dist:cli
```

`npm run build` собирает и GUI, и CLI; в каждый десктопный пакет CLI кладётся в ресурсы.

Артефакты локально — в **`releases/`**; готовые загрузки — на [GitHub Releases](https://github.com/Vascon/ClaudeCodeManager/releases).

### Приватность

- Утилита **не хранит** историю чатов и токены
- Флаги auto-resume только в оперативной памяти
- Транскрипты остаются у Claude Code
- Лимиты плана читаются через уже существующий логин Claude Code (тот же источник, что `/usage`)
- Единственный записываемый файл — `manager-settings.json` (настройки экономии и передаточные
  заметки, если включён *handoff-resume*); общий для GUI и CLI, пути — в [docs/CLI.md](docs/CLI.md)

### Лицензия

Открытый исходный код, лицензия **[MIT](./LICENSE)**.

Можно свободно использовать, копировать, изменять, распространять и продавать этот код **в любых целях**, в том числе коммерческих, при сохранении текста лицензии и копирайта. Софт предоставляется «как есть», без гарантий.
