# `claude-manager` — CLI

[English](#english) · [Русский](#русский)

The terminal front-end for Claude Code Manager. It runs in the directory you launch it
from — exactly like `claude` — and adds the manager's 5-hour **auto-resume** on top.

Both front-ends drive the **same code**: session handling, limit detection, pause timing,
auto-resume and the cost-control options all live in `src/main/claude` + `src/shared` and are
imported by the Electron main process and by the CLI alike. Cost-control settings live in one
file, so a toggle flipped in the GUI applies to the next CLI turn and vice versa.

---

<a id="english"></a>

## English

### Requirements

- [Claude Code](https://code.claude.com) installed and logged in
- One of:
  - **Node.js 22.12+** — for the npm / standalone install, or
  - **Claude Code Manager desktop app** — the CLI then runs on the Electron runtime the app
    already ships, so Node is not needed

### Install

#### Option A — from the repository (all platforms)

```bash
git clone https://github.com/Vascon/ClaudeCodeManager.git
cd ClaudeCodeManager
npm install
npm run build:cli
node ./out/cli/claude-manager.cjs install
```

`install` writes a small launcher and prints the one `PATH` line you still need to add:

| Platform | Launcher written to |
|----------|--------------------|
| Windows | `%LOCALAPPDATA%\Programs\claude-manager\claude-manager.cmd` (+ `.ps1`) |
| Linux / macOS | `~/.local/bin/claude-manager` |

Set `CLAUDE_MANAGER_BIN_DIR` to install somewhere else.

Alternatively, skip `install` and let npm link it for you:

```bash
npm link
```

#### Option B — standalone archive

Download `ClaudeCodeManager-CLI-<version>.tar.gz` from
[Releases](https://github.com/Vascon/ClaudeCodeManager/releases), unpack it, then:

```bash
sh ./claude-manager install      # Linux / macOS
```

```powershell
.\claude-manager.cmd install     # Windows
```

#### Option C — from the installed desktop app

The desktop packages ship the CLI in their resources directory, so no Node is required.
Run the bundled launcher once with `install`:

**Windows** (unpacked / installed build — the *portable* `.exe` extracts to a temporary
folder each run, so use Option A or B with it):

```powershell
& "$env:LOCALAPPDATA\Programs\Claude Code Manager\resources\cli\claude-manager.cmd" install
```

**Linux** (`.deb` / `.tar.gz`):

```bash
sh "/opt/Claude Code Manager/resources/cli/claude-manager" install
```

**macOS**:

```bash
sh "/Applications/Claude Code Manager.app/Contents/Resources/cli/claude-manager" install
```

### Put it on PATH

`install` prints the exact command for your shell. For reference:

**Windows (PowerShell, once):**

```powershell
[Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','User') + ";$env:LOCALAPPDATA\Programs\claude-manager", 'User')
```

Then open a new terminal.

**Linux / macOS (once):**

```bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc   # or ~/.zshrc
source ~/.bashrc
```

Many distributions already have `~/.local/bin` on `PATH` — `install` tells you if it does.

### Verify

```bash
claude-manager doctor
```

It reports the Claude Code executable, the login, the sessions found for the current
directory, the shared settings file and the runtime in use.

### Use

```bash
cd ~/projects/my-app
claude-manager
```

That starts a new session **in the current directory**, with auto-resume on.

| Command | What it does |
|---------|--------------|
| `claude-manager` | New session here |
| `claude-manager "fix the flaky test"` | New session, first prompt sent immediately |
| `claude-manager -c` | Resume the newest session in this directory |
| `claude-manager -r` | Pick a session to resume from a list |
| `claude-manager -r <id>` | Resume a specific session |
| `claude-manager -p "prompt"` | Run one prompt, print the reply, exit |
| `claude-manager sessions` | List sessions and exit |
| `claude-manager usage` | Plan usage limits (5-hour / weekly) |
| `claude-manager doctor` | Check the setup |
| `claude-manager uninstall` | Remove the launcher |

Options:

| Flag | Meaning |
|------|---------|
| `-m, --model <name>` | `opus` · `sonnet` · `haiku` · `fable` · `default` · a full model id |
| `--permission-mode <m>` | `acceptEdits` (default) · `auto` · `plan` · `manual` · `dontAsk` · `bypassPermissions` |
| `--auto-resume [on\|off]` | 5-hour auto-resume, on by default |
| `--no-auto-resume` | Pause on the limit and wait for you |
| `--fast` | Fast mode |
| `-C, --cwd <dir>` | Run in another directory |
| `--verbose` | Show tool inputs, tool results and runner logs |

### In the session

Type a prompt and press Enter. Tool calls, permission requests and AskUserQuestion cards
are rendered inline; arrow keys and Enter answer them, Esc cancels.

- **`/`** on an empty line — opens the command palette. Keep typing to narrow it, ↑/↓ to
  move, Enter or Tab to insert the command, Esc (or backspace past the `/`) to close.
  It lists the manager's own commands, Claude Code's, and the project's skills from
  `.claude/skills` and `.claude/commands`. A `/` anywhere else is just a character, so
  paths like `cd /tmp` still type normally.
- **↑ / ↓** at the prompt — previous prompts
- **← / →, Home/End, Ctrl+A/E/U/K, Delete** — the usual line editing
- **Esc** — stop the current turn (usage already sent to the API still counts)
- **Ctrl+C twice** — quit

Manager commands:

| Command | |
|---------|--|
| `/model [name]` | Change model (no argument opens the picker) |
| `/mode [name]` | Change permission mode |
| `/fast [on\|off]` | Toggle fast mode |
| `/auto-resume [on\|off]` | Toggle auto-resume for this session |
| `/settings` | Cost control — shared with the desktop app |
| `/usage` | Plan usage limits |
| `/status` | Session, model, limit and login status |
| `/sessions` · `/resume [id]` · `/new` | Switch, resume or start a session |
| `/delete` | Delete the current session transcript (asks first) |
| `/login` | Sign in to Claude Code, in this terminal |
| `/verbose` · `/clear` · `/help` · `/exit` | |

Anything else starting with `/` goes to Claude Code itself — `/compact`, `/init`, `/review`,
project skills, and so on.

### Auto-resume

When Claude reports the 5-hour limit, the session enters `paused_limit`. The reset time is
taken from the OAuth usage API when available, falling back to the time parsed from Claude's
own message, then to a 5-hour window; a 90–120 s buffer is added on top. With auto-resume on,
the session continues itself at that point — **leave the terminal open**, the timer lives in
this process.

The cost-control options under `/settings` shape what that resume costs:

- **auto-compact** — send `/compact` before the limit lands, while the prompt cache is warm
- **handoff-resume** — capture a handoff note first, then resume into a *fresh* session
  instead of re-reading the whole transcript
- **skip-when-complete** — do not resume when the transcript shows the task already finished
- **threshold** — how far into the 5-hour window preparation runs (default 85%)

These are stored once and read by both front-ends:

| Platform | Settings file |
|----------|---------------|
| Windows | `%APPDATA%\claude-code-manager\manager-settings.json` |
| Linux | `~/.config/claude-code-manager/manager-settings.json` |
| macOS | `~/Library/Application Support/claude-code-manager/manager-settings.json` |

### Non-interactive use

With `-p`, or when stdin is a pipe, there is no terminal to ask in. AskUserQuestion falls back
to the first option, and **tool permission requests are denied** rather than silently allowed —
choose `--permission-mode` up front if a run needs to approve things unattended.

### Environment variables

| Variable | Effect |
|----------|--------|
| `CLAUDE_CODE_PATH` | Path to the `claude` executable, when it is not in a standard location |
| `CLAUDE_MANAGER_BIN_DIR` | Where `install` writes the launcher |
| `CLAUDE_MANAGER_DATA_DIR` | Override the shared settings directory (portable installs) |
| | *(the model, permission mode and fast-mode you last chose are stored there too, so the next run starts with them)* |
| `NO_COLOR` / `FORCE_COLOR` | Disable / force ANSI colour |

### Troubleshooting

**`Claude Code CLI not found`** — install Claude Code, or set `CLAUDE_CODE_PATH`. On macOS and
Linux the CLI also checks `~/.claude/local`, `~/.local/bin`, `/usr/local/bin`, `/opt/homebrew/bin`
and `PATH`.

**`claude-manager: command not found` after `install`** — the launcher directory is not on
`PATH` yet. Re-run `install`; it prints the exact line for your shell.

**Permission denied on Linux/macOS** — `chmod +x ~/.local/bin/claude-manager`.

**Sessions are missing** — they are read from `~/.claude/projects`; `claude-manager sessions`
lists everything found. Sessions started elsewhere show up under "all projects".

---

<a id="русский"></a>

## Русский

Консольная версия Claude Code Manager. Запускается в текущей директории — так же, как
`claude` — и добавляет сверху автовозобновление после 5-часового лимита.

Оба интерфейса используют **один и тот же код**: работа с сессиями, определение лимита,
расчёт паузы, автовозобновление и настройки экономии живут в `src/main/claude` и `src/shared`,
и импортируются как Electron-приложением, так и CLI. Настройки лежат в одном файле, поэтому
переключатель, изменённый в GUI, действует на следующем ходу в CLI, и наоборот.

### Требования

- Установленный и авторизованный [Claude Code](https://code.claude.com)
- Одно из:
  - **Node.js 22.12+** — для установки из репозитория или из архива, либо
  - **десктопное приложение Claude Code Manager** — тогда CLI работает на Electron-рантайме,
    который уже входит в приложение, и Node не нужен

### Установка

#### Вариант A — из репозитория (все платформы)

```bash
git clone https://github.com/Vascon/ClaudeCodeManager.git
cd ClaudeCodeManager
npm install
npm run build:cli
node ./out/cli/claude-manager.cjs install
```

`install` создаёт лаунчер и печатает одну строку для добавления в `PATH`:

| Платформа | Куда пишется лаунчер |
|-----------|---------------------|
| Windows | `%LOCALAPPDATA%\Programs\claude-manager\claude-manager.cmd` (и `.ps1`) |
| Linux / macOS | `~/.local/bin/claude-manager` |

Другое расположение задаётся переменной `CLAUDE_MANAGER_BIN_DIR`.

Либо просто:

```bash
npm link
```

#### Вариант B — отдельный архив

Скачайте `ClaudeCodeManager-CLI-<версия>.tar.gz` из
[Releases](https://github.com/Vascon/ClaudeCodeManager/releases), распакуйте и выполните:

```bash
sh ./claude-manager install      # Linux / macOS
```

```powershell
.\claude-manager.cmd install     # Windows
```

#### Вариант C — из установленного десктопного приложения

В пакетах приложения CLI лежит в ресурсах, Node при этом не требуется. Достаточно один раз
запустить встроенный лаунчер с `install`:

**Windows** (распакованная / установленная сборка; *portable* `.exe` каждый запуск
распаковывается во временную папку, поэтому для него используйте вариант A или B):

```powershell
& "$env:LOCALAPPDATA\Programs\Claude Code Manager\resources\cli\claude-manager.cmd" install
```

**Linux** (`.deb` / `.tar.gz`):

```bash
sh "/opt/Claude Code Manager/resources/cli/claude-manager" install
```

**macOS**:

```bash
sh "/Applications/Claude Code Manager.app/Contents/Resources/cli/claude-manager" install
```

### Добавление в PATH

`install` печатает готовую команду. Для справки:

**Windows (PowerShell, один раз):**

```powershell
[Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','User') + ";$env:LOCALAPPDATA\Programs\claude-manager", 'User')
```

Затем откройте новый терминал.

**Linux / macOS (один раз):**

```bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc   # или ~/.zshrc
source ~/.bashrc
```

Во многих дистрибутивах `~/.local/bin` уже в `PATH` — `install` об этом сообщит.

### Проверка

```bash
claude-manager doctor
```

Покажет путь к Claude Code, состояние логина, число сессий для текущей директории,
файл общих настроек и используемый рантайм.

### Использование

```bash
cd ~/projects/my-app
claude-manager
```

Запускается новая сессия **в текущей директории**, автовозобновление включено.

| Команда | Что делает |
|---------|-----------|
| `claude-manager` | Новая сессия здесь |
| `claude-manager "почини падающий тест"` | Новая сессия, первый промпт сразу |
| `claude-manager -c` | Продолжить последнюю сессию в этой директории |
| `claude-manager -r` | Выбрать сессию из списка |
| `claude-manager -r <id>` | Возобновить конкретную сессию |
| `claude-manager -p "промпт"` | Один промпт, вывод ответа, выход |
| `claude-manager sessions` | Список сессий |
| `claude-manager usage` | Лимиты плана (5 часов / неделя) |
| `claude-manager doctor` | Проверка окружения |
| `claude-manager uninstall` | Удалить лаунчер |

Опции:

| Флаг | Значение |
|------|----------|
| `-m, --model <имя>` | `opus` · `sonnet` · `haiku` · `fable` · `default` · полный id модели |
| `--permission-mode <m>` | `acceptEdits` (по умолчанию) · `auto` · `plan` · `manual` · `dontAsk` · `bypassPermissions` |
| `--auto-resume [on\|off]` | Автовозобновление после 5-часового лимита, по умолчанию включено |
| `--no-auto-resume` | Вставать на паузу и ждать вас |
| `--fast` | Fast mode |
| `-C, --cwd <dir>` | Работать в другой директории |
| `--verbose` | Показывать входные данные инструментов, их вывод и логи |

### Внутри сессии

Введите промпт и нажмите Enter. Вызовы инструментов, запросы разрешений и карточки
AskUserQuestion выводятся прямо в терминале; стрелки и Enter отвечают на них, Esc отменяет.

- **`/`** в пустой строке — открывает палитру команд. Продолжайте печатать, чтобы сузить
  список, ↑/↓ — навигация, Enter или Tab — вставить команду, Esc (или backspace до конца)
  — закрыть. В списке команды самого менеджера, команды Claude Code и скиллы проекта из
  `.claude/skills` и `.claude/commands`. В середине строки `/` — обычный символ, так что
  пути вида `cd /tmp` печатаются как обычно.
- **↑ / ↓** в строке ввода — предыдущие промпты
- **← / →, Home/End, Ctrl+A/E/U/K, Delete** — обычное редактирование строки
- **Esc** — остановить текущий ход (уже отправленные в API токены всё равно засчитаны)
- **Ctrl+C дважды** — выход

Команды менеджера:

| Команда | |
|---------|--|
| `/model [имя]` | Сменить модель (без аргумента — выбор из списка) |
| `/mode [имя]` | Сменить режим разрешений |
| `/fast [on\|off]` | Fast mode |
| `/auto-resume [on\|off]` | Автовозобновление для этой сессии |
| `/settings` | Настройки экономии — общие с десктопным приложением |
| `/usage` | Лимиты плана |
| `/status` | Сессия, модель, лимит, логин |
| `/sessions` · `/resume [id]` · `/new` | Переключить, возобновить или создать сессию |
| `/delete` | Удалить транскрипт текущей сессии (с подтверждением) |
| `/login` | Войти в Claude Code прямо в этом терминале |
| `/verbose` · `/clear` · `/help` · `/exit` | |

Всё остальное, что начинается с `/`, уходит в сам Claude Code — `/compact`, `/init`,
`/review`, скиллы проекта и так далее.

### Автовозобновление

Когда Claude сообщает о 5-часовом лимите, сессия переходит в `paused_limit`. Время сброса
берётся из OAuth-API usage, если оно доступно, иначе разбирается из сообщения Claude,
иначе используется окно в 5 часов; сверху добавляется буфер 90–120 с. При включённом
автовозобновлении сессия продолжится сама — **не закрывайте терминал**, таймер живёт
в этом процессе.

Настройки в `/settings` определяют, во сколько обойдётся возобновление:

- **auto-compact** — отправить `/compact` до наступления лимита, пока кэш промпта тёплый
- **handoff-resume** — сначала записать передаточную заметку и возобновиться в *новой*
  сессии, не перечитывая весь транскрипт
- **skip-when-complete** — не возобновлять, если из транскрипта видно, что задача завершена
- **threshold** — на каком проценте 5-часового окна выполнять подготовку (по умолчанию 85%)

Хранятся в одном файле и читаются обоими интерфейсами:

| Платформа | Файл настроек |
|-----------|---------------|
| Windows | `%APPDATA%\claude-code-manager\manager-settings.json` |
| Linux | `~/.config/claude-code-manager/manager-settings.json` |
| macOS | `~/Library/Application Support/claude-code-manager/manager-settings.json` |

### Неинтерактивный режим

С `-p` или при подаче stdin через пайп спрашивать некого. AskUserQuestion берёт первый
вариант, а **запросы разрешений отклоняются**, а не разрешаются молча — если запуск должен
что-то одобрять без участия человека, задайте `--permission-mode` заранее.

### Переменные окружения

| Переменная | Действие |
|------------|----------|
| `CLAUDE_CODE_PATH` | Путь к исполняемому файлу `claude`, если он в нестандартном месте |
| `CLAUDE_MANAGER_BIN_DIR` | Куда `install` пишет лаунчер |
| `CLAUDE_MANAGER_DATA_DIR` | Переопределить каталог общих настроек (portable-установки) |
| | *(там же хранятся последние выбранные модель, режим разрешений и fast mode — следующий запуск стартует с ними)* |
| `NO_COLOR` / `FORCE_COLOR` | Отключить / принудительно включить цвет |

### Решение проблем

**`Claude Code CLI not found`** — установите Claude Code или задайте `CLAUDE_CODE_PATH`.
На macOS и Linux также проверяются `~/.claude/local`, `~/.local/bin`, `/usr/local/bin`,
`/opt/homebrew/bin` и `PATH`.

**`claude-manager: command not found` после `install`** — каталог лаунчера ещё не в `PATH`.
Запустите `install` повторно, он напечатает нужную строку для вашей оболочки.

**Permission denied на Linux/macOS** — `chmod +x ~/.local/bin/claude-manager`.

**Не видно сессий** — они читаются из `~/.claude/projects`; `claude-manager sessions`
покажет всё, что найдено. Сессии из других директорий выводятся в разделе «all projects».
