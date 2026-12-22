# Compatibility Matrix / Матрица совместимости

## English

Status date: 2026-12-22. The standalone candidate is not published.

| Area | Validated target | Evidence / limitation |
| --- | --- | --- |
| OpenCode host | 2.6.6 | Clean-profile server activation, real CLI TUI startup/reconciliation, and GUI manifest/source retrieval pass in CI on Ubuntu 24.04. |
| Current stable host | 2.6.6 | CI queries npm `latest` and fails closed if it differs from 2.6.6; revalidate before every release. |
| Plugin SDK | `@opencode/plugin@2.6.6` | Installed from npm in an isolated consumer directory on the Ubuntu, Windows and macOS CI runners. |
| GUI | Psychoscript contract 1.22 | Manifest and entry source are resolved by the 2.6.6 host; GUI typecheck passes. |
| Linux | Ubuntu 24.04 | Clean tarball install, runtime exports, server/TUI/GUI typechecks, clean-profile host activation, and real CLI TUI startup/reconciliation are covered by CI. |
| Windows | Windows Server 2025 runner | Clean tarball install, runtime exports, SDK host resolution, server/TUI/GUI typechecks, and real OpenCode 2.6.6 clean-profile server/GUI activation are covered by CI. Interactive TUI startup/reconciliation is not run on Windows; TUI module loading and command registration are covered by the cross-platform smoke test. |
| macOS | macOS 15 runner | Clean tarball install, runtime exports, SDK host resolution and server/TUI/GUI typechecks are covered by CI. Full clean-profile host activation and interactive TUI startup are not currently run on macOS. |
| Workspace development | OpenCode SDK 2.2.7 | Kept separate to preserve the root frozen lockfile; it is not the standalone release target. |

Clean-profile OpenCode 2.6.6 activation (server and GUI) runs on Ubuntu 24.04 and Windows Server 2025. Interactive TUI startup/reconciliation runs only on Ubuntu because the test uses a Linux pseudo-terminal. Windows also runs TUI module loading and command-registration smoke checks. macOS has clean package installation, runtime export, SDK resolution and typecheck coverage, but no live clean-profile host activation.

## Русский

Дата статуса: 2026-12-22. Standalone-кандидат пока не опубликован.

| Область | Проверенная цель | Подтверждение / ограничение |
| --- | --- | --- |
| Хост OpenCode | 2.6.6 | В CI на Ubuntu 24.04 проверены активация server в чистом профиле, запуск настоящего CLI TUI с reconciliation и получение GUI manifest/исходников. |
| Текущая стабильная версия | 2.6.6 | CI запрашивает npm `latest` и блокирует проверку, если версия отличается от 2.6.6; перед каждым релизом нужна повторная проверка. |
| Plugin SDK | `@opencode/plugin@2.6.6` | Устанавливается из npm в изолированное окружение на CI runners Ubuntu, Windows и macOS. |
| GUI | Psychoscript contract 1.22 | Хост 2.6.6 разрешает manifest и entry source; GUI typecheck проходит. |
| Linux | Ubuntu 24.04 | CI проверяет чистую установку tarball, runtime exports, server/TUI/GUI typecheck, активацию в чистом профиле и запуск настоящего CLI TUI с reconciliation. |
| Windows | Windows Server 2025 runner | CI проверяет чистую установку tarball, runtime exports, разрешение SDK host, server/TUI/GUI typecheck и реальную активацию server/GUI в чистом профиле OpenCode 2.6.6. Интерактивный запуск/reconciliation TUI в Windows не выполняется; загрузка TUI-модуля и регистрация команд проверяются общим smoke-тестом. |
| macOS | macOS 15 runner | CI проверяет чистую установку tarball, runtime exports, разрешение SDK host и server/TUI/GUI typecheck. Полная активация хоста в чистом профиле и интерактивный запуск TUI пока не выполняются в macOS. |
| Workspace-разработка | OpenCode SDK 2.2.7 | Оставлена отдельно ради root frozen lockfile; это не целевая версия standalone-релиза. |

Активация OpenCode 2.6.6 в чистом профиле (server и GUI) выполняется на Ubuntu 24.04 и Windows Server 2025. Интерактивный запуск/reconciliation TUI выполняется только на Ubuntu, поскольку тест использует Linux pseudo-terminal. В Windows дополнительно проверяются загрузка TUI-модуля и регистрация команд. На macOS выполняются чистая установка пакета, runtime exports, разрешение SDK и typecheck; живая активация хоста в чистом профиле там пока не выполняется.
