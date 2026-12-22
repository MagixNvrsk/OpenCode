# Compatibility Matrix / Матрица совместимости

## English

Status date: 2026-12-22. The standalone candidate is not published.

| Area | Validated target | Evidence / limitation |
| --- | --- | --- |
| OpenCode host | 2.6.6 | Clean-profile server activation, real CLI TUI startup/reconciliation, and GUI manifest/source retrieval passed in CI. |
| Current stable host | 2.6.6 | CI queries npm `latest` and fails closed if it differs from 2.6.6; revalidate before every release. |
| Plugin SDK | `@opencode/plugin@2.6.6` | Installed from npm in an isolated consumer directory. |
| GUI | Psychoscript contract 1.22 | Manifest and entry source are resolved by the 2.6.6 host; GUI typecheck passes. |
| Linux | Ubuntu 24.04 | Clean tarball install, runtime exports, server/TUI/GUI typechecks and host activation are covered by CI. |
| Windows | Windows Server 2025 runner | Clean tarball install, runtime exports and server/TUI/GUI typechecks are covered by CI; live TUI host activation is not currently run on Windows. Real interactive host activation is not currently run on Windows. |
| macOS | Not validated | No macOS CI job yet; do not advertise macOS as tested. |
| Workspace development | OpenCode SDK 2.2.7 | Kept separate to preserve the root frozen lockfile; it is not the standalone release target. |

The full clean-profile host activation currently runs on Ubuntu because it uses a pseudo-terminal. Windows has package installation and typecheck coverage but not the same live TUI host test.

## Русский

Дата статуса: 2026-12-22. Standalone-кандидат пока не опубликован.

| Область | Проверенная цель | Подтверждение / ограничение |
| --- | --- | --- |
| Хост OpenCode | 2.6.6 | В CI проверены активация server в чистом профиле, запуск настоящего CLI TUI с reconciliation и получение GUI manifest/исходников. |
| Текущая стабильная версия | 2.6.6 | CI запрашивает npm `latest` и блокирует проверку, если версия отличается от 2.6.6; перед каждым релизом нужна повторная проверка. |
| Plugin SDK | `@opencode/plugin@2.6.6` | Устанавливается из npm в изолированное consumer-окружение. |
| GUI | Psychoscript contract 1.22 | Хост 2.6.6 разрешает manifest и entry source; GUI typecheck проходит. |
| Linux | Ubuntu 24.04 | CI проверяет чистую установку tarball, runtime exports, server/TUI/GUI typecheck и активацию в хосте. |
| Windows | Windows Server 2025 runner | CI проверяет чистую установку tarball, runtime exports и server/TUI/GUI typecheck. Полная интерактивная активация хоста в Windows пока не запускается. |
| macOS | Не проверялась | Задания macOS в CI пока нет; не заявлять macOS как протестированную платформу. |
| Workspace-разработка | OpenCode SDK 2.2.7 | Оставлена отдельно ради root frozen lockfile; это не целевая версия standalone-релиза. |

Полная проверка активации в чистом профиле пока выполняется на Ubuntu, поскольку использует pseudo-terminal. Для Windows есть проверка установки пакета и типов, но нет аналогичного live TUI host-теста.
