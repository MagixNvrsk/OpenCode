# OpenCode Super Tools — Standalone Release Roadmap

[English](#english) | [Русский](#русский)

<a id="english"></a>
## English

**Goal:** ship Super Tools as a separately installable, versioned OpenCode plugin. A user on a clean supported OpenCode installation must be able to install one package and use the complete supported feature set without cloning this repository, installing Bun, or registering private workspace modules manually.

**Release principle:** preserve the existing orchestration behavior and safety properties. Do not publish a reduced server-only package as the final product. GUI and TUI integration must be delivered where the host exposes supported extension points; any host limitation must be documented and tested rather than hidden.

### Phase 0 — Compatibility and architecture audit
- [x] Confirm the current server entry point uses Plugin.define and OpenCode's plugin context.
- [x] Identify the current workspace-only package boundary: @opencode/super-tools is private and depends on @opencode/plugin via workspace:*.
- [x] Identify the GUI integration as a separately registered built-in GUI plugin in packages/gui-plugins; its complete command-driven workflow is implemented in packages/gui-plugins/src/super-tools/renderer.tsx and its English/Russian catalogs are in the adjacent i18n directory.
- [x] Confirm a TUI plugin entry point already exists at packages/super-tools/src/tui.ts.
- [x] Replace the server/TUI package's direct workspace:* SDK dependency with the published @opencode/plugin 2.2.7 dependency; keep the package private until the full artifact is independently installable.
- [x] Confirm current public docs describe a package-level ./tui entry and an experimental ./gui-experimental manifest entry.
- [ ] Map every transitive runtime import to a published package, a bundled module, or an explicitly supported host API.
- [ ] Verify the minimum OpenCode host version and public plugin API contract against a clean stable installation.
- [x] Identify a release compatibility boundary: the current feature branch targets OpenCode 2.2.7, while the current public Psychoscript GUI contract is 1.22 and the current published SDK is 2.6.6. The 2.2.7 host cannot be assumed to load that GUI format; standalone full-feature releases must target and test a host that supports contract 1.22 (currently 2.6.6), or provide a separately validated compatible implementation.
- [ ] Complete the GUI workflow migration; initial Psychoscript foundation is now present in packages/super-tools/gui (team list, lifecycle actions, team creation, summary and diagnostics). Remaining work: participant/task forms, assignment, approvals, Coordinator report refresh, cancel confirmation, and parity tests. Preserve the full legacy renderer.tsx workflow (team creation, participants, tasks, assignment, lifecycle, diagnostics, approvals, Coordinator report and task results) to the current Psychoscript GUI plugin format (plugin.toml + entry module); carry over both i18n catalogs. Legacy Electron/@opencode/plugin/gui bundles are not a valid external GUI deliverable.
- [ ] Verify server, TUI, and GUI loading together from one npm package on a clean stable installation.

**Exit criteria:** dependency and extension-point matrix is reviewed; no private workspace import is assumed to exist for external users.

### Phase 1 — Standalone package boundary
- [ ] Adopt the requested public package name `opencode-super-tools` after checking npm name availability; define package versioning, license, repository metadata, and the minimum supported OpenCode host version (target: 2.6.6 / GUI contract 1.22, pending clean-install validation).
- [ ] Remove private: true only when the package is independently buildable and installable.
- [x] Replace the direct workspace:* SDK dependency with published @opencode/plugin 2.2.7; [ ] upgrade and validate the SDK against the selected minimum host (2.6.6 target) and resolve all transitive runtime dependencies and workspace-only imports.
- [ ] Keep server orchestration, storage, recovery, permissions, and worktree behavior intact.
- [ ] Provide stable package exports and a plugin entry point that the host can load directly.
- [ ] Add package build, pack, and clean-install smoke tests.

**Exit criteria:** npm pack produces a self-contained installable artifact; installation and activation work in a clean OpenCode profile without this monorepo.

### Phase 2 — Complete user-facing integrations
- [ ] Migrate team management from the built-in legacy GUI plugin to the supported external GUI plugin format (./gui-experimental, plugin.toml, Psychoscript entry module); validate its experimental contract against the selected host version.
- [ ] Deliver TUI commands and shortcuts through a supported external TUI extension mechanism; preserve shortcut conflict behavior.
- [ ] Keep GUI/TUI features aligned with the same server RPC contract.
- [ ] Include English and Russian UI strings and documentation.
- [ ] Verify all core workflows: create team, assign tasks, start parallel work, review/revise, human approval, Coordinator follow-ups, pause/resume/cancel, diagnostics, and Worktree isolation/cleanup.

**Exit criteria:** a clean-install user can access every advertised integration; unsupported host capabilities are not presented as available.

### Phase 3 — Release engineering and quality gates
- [ ] Add CI for package build, typecheck, unit tests, package contents, and clean-install integration tests on Linux and Windows.
- [ ] Test against the minimum supported and current stable OpenCode versions.
- [ ] Add release automation for versioning, changelog, npm provenance where available, and npm publication.
- [ ] Ensure secrets are only used by protected release workflows; pull-request CI must never publish.
- [ ] Add release notes and a rollback/yank procedure.

**Exit criteria:** a tagged release can be reproduced by CI, published safely, and installed from npm on a clean environment.

### Phase 4 — Public beta and stable release
- [ ] Publish a versioned beta only after all previous exit criteria pass.
- [ ] Validate installation instructions on Windows, macOS, and Linux.
- [ ] Collect compatibility feedback and fix critical issues before stable.
- [ ] Publish stable 1.0.0 only after complete-feature acceptance and clean-install verification.
- [ ] Maintain a compatibility matrix and bilingual troubleshooting guide.

**Exit criteria:** public stable release with tested install, upgrade, disable, and uninstall paths.

### Non-goals and safeguards
- Do not merge PR #1 or change main as part of this work without separate approval.
- Do not remove existing tests or weaken Reviewer permission restrictions, session ownership checks, recovery guarantees, or durable audit behavior to simplify packaging.
- Do not claim standalone GUI/TUI support until it is proven on an unmodified stable OpenCode installation.
- Keep the in-repository development workflow working throughout extraction.

---

<a id="русский"></a>
## Русский

**Цель:** выпустить Super Tools как отдельный устанавливаемый плагин OpenCode с собственной версией. Пользователь на чистой поддерживаемой установке OpenCode должен устанавливать один пакет и получать полный заявленный набор возможностей — без клонирования репозитория, установки Bun и ручной регистрации внутренних workspace-модулей.

**Принцип релиза:** сохранить существующее поведение оркестрации и все гарантии безопасности. Не выпускать урезанный серверный пакет как конечный продукт. GUI и TUI должны поставляться там, где хост предоставляет поддерживаемые точки расширения; ограничения платформы нужно явно документировать и проверять.

### Этап 0 — Аудит совместимости и архитектуры
- [x] Подтверждено, что серверная точка входа использует Plugin.define и контекст плагина OpenCode.
- [x] Зафиксирована текущая зависимость от workspace: @opencode/super-tools закрыт для публикации (private) и зависит от @opencode/plugin через workspace:*.
- [x] GUI-интеграция сейчас регистрируется отдельно как встроенный GUI-плагин в packages/gui-plugins; полный сценарий управления командами реализован в packages/gui-plugins/src/super-tools/renderer.tsx, английский и русский каталоги находятся рядом в i18n.
- [x] Подтверждено, что точка входа TUI уже существует в packages/super-tools/src/tui.ts.
- [x] Прямая workspace-зависимость серверного/TUI-пакета заменена на опубликованный @opencode/plugin 2.2.7; сам пакет пока остаётся private до полной независимой упаковки.
- [x] В актуальной публичной документации подтверждены отдельная точка входа ./tui и экспериментальная точка ./gui-experimental с манифестом.
- [ ] Составить карту всех транзитивных runtime-импортов: опубликованный пакет, включённый в сборку модуль или явно поддерживаемый API хоста.
- [ ] Проверить минимальную версию OpenCode и публичный контракт API плагинов на чистой стабильной установке.
- [x] Выявлена граница совместимости релиза: текущая feature-ветка основана на OpenCode 2.2.7, а актуальный публичный Psychoscript GUI-контракт — 1.22, текущий опубликованный SDK — 2.6.6. Нельзя считать, что хост 2.2.7 загрузит GUI нового формата; самостоятельный полный релиз должен целиться в хост с поддержкой контракта 1.22 (сейчас 2.6.6) либо иметь отдельно проверенную совместимую реализацию.
- [ ] Перенести существующий сценарий из renderer.tsx (создание команд, участники, задачи, назначение, жизненный цикл, диагностика, подтверждения, отчёт Coordinator и результаты задач) на актуальный формат Psychoscript GUI-плагина (plugin.toml + entry module); сохранить оба i18n-каталога. Старые Electron/@opencode/plugin/gui bundles не подходят для внешнего GUI-релиза.
- [ ] Проверить совместную загрузку server, TUI и GUI из одного npm-пакета на чистой стабильной установке.

**Критерий завершения:** проверена матрица зависимостей и точек расширения; внешняя установка не предполагает наличие приватных workspace-пакетов.

### Этап 1 — Выделение самостоятельного пакета
- [ ] Использовать запрошенное публичное имя `opencode-super-tools` после проверки доступности имени в npm; определить версионирование, лицензию, метаданные репозитория и минимальную версию OpenCode (цель: 2.6.6 / GUI-контракт 1.22, до проверки чистой установки).
- [ ] Убирать private: true только после того, как пакет собирается и устанавливается независимо.
- [x] Заменить прямую workspace-зависимость SDK на опубликованный @opencode/plugin 2.2.7; [ ] обновить и проверить SDK относительно выбранной минимальной версии хоста (цель 2.6.6), а также разрешить все транзитивные runtime-зависимости и оставшиеся workspace-only импорты.
- [ ] Сохранить серверную оркестрацию, хранение состояния, восстановление, ограничения прав и работу с Worktree.
- [ ] Подготовить стабильные exports и точку входа, которую хост может загружать напрямую.
- [ ] Добавить сборку, упаковку и smoke-тест установки в чистое окружение.

**Критерий завершения:** npm pack создаёт самодостаточный устанавливаемый артефакт; установка и активация работают в чистом профиле OpenCode без монорепозитория.

### Этап 2 — Полноценные пользовательские интеграции
- [ ] Перенести управление командами из встроенного legacy GUI в поддерживаемый формат внешнего GUI-плагина (./gui-experimental, plugin.toml, Psychoscript entry module); проверить экспериментальный контракт на выбранной версии хоста.
- [ ] Реализовать команды и сочетания клавиш TUI через поддерживаемый механизм внешних TUI-расширений; сохранить защиту от конфликтов горячих клавиш.
- [ ] Синхронизировать GUI/TUI с единым серверным RPC-контрактом.
- [ ] Включить русские и английские строки интерфейса и документацию.
- [ ] Проверить основные сценарии: создание команды, назначение задач, параллельный запуск, ревью и доработка, подтверждение человеком, задачи Coordinator, пауза/возобновление/отмена, диагностика, изоляция и очистка Worktree.

**Критерий завершения:** пользователь чистой установки получает доступ ко всем заявленным интеграциям; неподдерживаемые возможности не выдаются за работающие.

### Этап 3 — Выпуск и контроль качества
- [ ] Добавить CI для сборки пакета, typecheck, unit-тестов, состава npm-архива и интеграционных тестов установки на Linux и Windows.
- [ ] Проверять минимальную поддерживаемую и актуальную стабильную версии OpenCode.
- [ ] Автоматизировать релизы: версии, changelog, npm provenance при доступности и публикацию в npm.
- [ ] Защитить секреты публикации; CI pull request никогда не должен публиковать пакет.
- [ ] Подготовить release notes и процедуру отката/снятия проблемной версии.

**Критерий завершения:** CI воспроизводимо собирает релиз по тегу, безопасно публикует его, а пакет устанавливается в чистом окружении.

### Этап 4 — Публичная бета и стабильный релиз
- [ ] Публиковать версионированную beta только после выполнения критериев предыдущих этапов.
- [ ] Проверить инструкции установки на Windows, macOS и Linux.
- [ ] Собрать отзывы о совместимости и устранить критические проблемы до stable.
- [ ] Выпускать 1.0.0 только после приёмки полного набора функций и проверки чистой установки.
- [ ] Поддерживать матрицу совместимости и двуязычное руководство по устранению неполадок.

**Критерии завершения:** публичный стабильный релиз с проверенными сценариями установки, обновления, отключения и удаления.

### Ограничения и гарантии
- Не сливать PR #1 и не менять main в рамках этой работы без отдельного разрешения.
- Не удалять тесты и не ослаблять ограничения прав Reviewer, проверки владельца сессии, гарантии восстановления и долговечный аудит ради упрощения упаковки.
- Не заявлять о самостоятельной поддержке GUI/TUI, пока она не проверена на неизменённой стабильной версии OpenCode.
- Сохранять работоспособность разработки внутри текущего репозитория на протяжении выделения пакета.
