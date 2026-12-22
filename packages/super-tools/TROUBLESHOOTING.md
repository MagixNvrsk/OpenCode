# Troubleshooting / Устранение неполадок

## English

The standalone npm package is not public yet. These steps apply after an approved release.

### Plugin is not listed or does not load

1. Confirm the installed OpenCode host is the validated 2.6.6 release.
2. Run `opencode plugin list` and `opencode plugin check`.
3. Confirm the configured package entry is `opencode-super-tools@<VERSION>` in the active OpenCode config.
4. Check startup logs for package installation, SDK resolution, or plugin setup errors.
5. If the package was disabled, remove `-super-tools` from the applicable `plugins` array and restart OpenCode.

### Desktop GUI is missing

- Confirm the host supports GUI contract 1.22 (validated on OpenCode 2.6.6).
- In Desktop, select the app's own server and inspect Settings → Extensions → Plugins.
- Reload the plugin after correcting the manifest or loading error. The Desktop plugin switch controls its GUI surface; disabling the whole plugin uses the `-super-tools` config entry.

### TUI commands are missing

- Confirm the Super Tools server plugin is loaded by the same OpenCode server to which the TUI is connected.
- Check the startup logs for TUI export resolution errors.
- Confirm `Ctrl+Shift+T` is not intercepted by another keymap. The approvals shortcut is `Ctrl+Alt+Shift+A`; `Ctrl+Shift+A` is deliberately left untouched.

### A team appears stalled

- Use `team.inspect` for a read-only snapshot of task states, session liveness, heartbeats, stop reasons and Worktree inventory.
- Use `team.diagnose` to identify unassigned work, impossible dependencies and deadlocks.
- An old heartbeat alone does not prove a session is dead; check actual session liveness before retrying work.

### Human approval is pending

A Reviewer-approved task configured with `requireHumanApproval: true` remains in `awaiting_approval` until a human explicitly approves or rejects it. Open **Review approvals** in the GUI/TUI.

### Worktree cleanup is blocked

Cleanup is refused while a team or task is active or awaiting review/approval. Stop the team first. Dirty Worktrees are preserved unless `force: true` is explicitly requested; inspect changes before forcing removal.

## Русский

Standalone npm-пакет пока не опубликован. Эти инструкции предназначены для использования после одобренного релиза.

### Плагин не отображается или не загружается

1. Убедитесь, что используется проверенная версия хоста OpenCode 2.6.6.
2. Выполните `opencode plugin list` и `opencode plugin check`.
3. Проверьте, что в активной конфигурации OpenCode указан пакет `opencode-super-tools@<VERSION>`.
4. Посмотрите startup logs: ошибки установки пакета, разрешения SDK и запуска плагина.
5. Если пакет был отключён, удалите `-super-tools` из соответствующего массива `plugins` и перезапустите OpenCode.

### Не отображается Desktop GUI

- Убедитесь, что хост поддерживает GUI contract 1.22 (проверено на OpenCode 2.6.6).
- В Desktop выберите собственный сервер приложения и откройте Settings → Extensions → Plugins.
- После исправления manifest или ошибки загрузки перезагрузите плагин. Переключатель Desktop управляет GUI-поверхностью; для отключения всего плагина используется запись `-super-tools` в конфигурации.

### Не отображаются команды TUI

- Убедитесь, что серверный Super Tools загружен тем же сервером OpenCode, к которому подключён TUI.
- Проверьте startup logs на ошибки разрешения TUI export.
- Убедитесь, что `Ctrl+Shift+T` не перехватывается другой keymap. Сочетание подтверждений — `Ctrl+Alt+Shift+A`; `Ctrl+Shift+A` намеренно не перехватывается.

### Команда выглядит зависшей

- Используйте `team.inspect` для read-only снимка состояний задач, активности сессий, heartbeat, причин остановки и списка Worktree.
- Используйте `team.diagnose`, чтобы найти неназначенные задачи, невыполнимые зависимости и deadlock.
- Устаревший heartbeat сам по себе не доказывает, что сессия завершилась; перед повторным запуском проверьте фактическое состояние сессии.

### Ожидается подтверждение человека

Задача, одобренная Reviewer и созданная с `requireHumanApproval: true`, остаётся в состоянии `awaiting_approval`, пока человек явно не подтвердит или не отклонит её. Откройте **Review approvals** в GUI/TUI.

### Очистка Worktree заблокирована

Очистка запрещена, пока команда или задача выполняется либо ожидает ревью/подтверждения. Сначала остановите команду. Изменённые Worktree сохраняются, если явно не указан `force: true`; перед принудительным удалением проверьте изменения.
