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
- [x] Keep the workspace manifest on its local @opencode/plugin 2.2.7 dependency to preserve the frozen root lockfile; the separate standalone manifest pins published @opencode/plugin 2.6.6 and is verified by clean npm installation and host activation.
- [x] Confirm current public docs describe a package-level ./tui entry and an experimental ./gui-experimental manifest entry.
- [x] Map the standalone runtime boundary: clean tarball install resolves only published dependencies; server, TUI, RPC and GUI entrypoints resolve from the installed package; server/TUI runtime imports and GUI source typecheck without workspace aliases.
- [x] Verify the minimum host and public plugin API contract against an unmodified OpenCode 2.6.6 CLI in a clean profile; server activation, real TUI startup/reconciliation, and GUI manifest/source retrieval pass.
- [x] Identify a release compatibility boundary: the current feature branch targets OpenCode 2.2.7, while the current public Psychoscript GUI contract is 1.22 and the current published SDK is 2.6.6. The 2.2.7 host cannot be assumed to load that GUI format; standalone full-feature releases must target and test a host that supports contract 1.22 (currently 2.6.6), or provide a separately validated compatible implementation.
- [x] Complete the GUI workflow migration to the external Psychoscript format (plugin.toml + init.ts): team creation/listing, participants, task creation/assignment, lifecycle, cancel confirmation, diagnostics, approvals, Coordinator report and task results are present; English and Russian catalogs are carried over. The 2.6.6 host returns the manifest and GUI source through its plugin API. Legacy Electron/@opencode/plugin/gui bundles are not used as the standalone GUI deliverable.
- [x] Verify all package parts from one installed tarball: the 2.6.6 host activates the server part and exposes GUI files; its plugin inventory reports server/TUI/RPC/GUI capabilities; the SDK resolver finds every export, the TUI setup smoke test registers both commands, and a real OpenCode CLI TUI connects to the clean server and completes plugin reconciliation.

**Exit criteria:** dependency and extension-point matrix is reviewed; no private workspace import is assumed to exist for external users. The standalone target is OpenCode 2.6.6; the in-repository workspace remains on 2.2.7 because its frozen root lockfile is intentionally unchanged.

### Phase 1 — Standalone package boundary
- [x] Preliminary npm registry lookup returned E404/no public package record for the requested name `opencode-super-tools`; the standalone manifest now adopts it. CI repeats the check and fails if a public package record appears. Recheck immediately before any publication.
- [x] The tarball is independently buildable, installable and host-activated; keep private: true until explicit release authorization and protected publication workflow review.
- [x] Keep the workspace dependency compatible with the root lockfile and upgrade the standalone manifest to published @opencode/plugin 2.6.6; clean install, runtime imports, package exports and host activation are verified.
- [x] Preserve server orchestration, storage, recovery, permissions and Worktree behavior; existing regression/unit suites and core integration remain in CI.
- [x] Provide stable server, TUI, RPC and GUI exports; the 2.6.6 host resolves all parts, activates server/GUI, and the real CLI TUI completes plugin reconciliation.
- [x] Add package build, archive-content verification, clean npm install, server/TUI/RPC runtime checks, server/TUI/GUI typechecks and clean-profile host activation.

**Exit criteria:** npm pack produces a self-contained installable artifact; installation and activation work in a clean OpenCode profile without this monorepo.

### Phase 2 — Complete user-facing integrations
- [x] Migrate team management to the supported external GUI format (./gui-experimental, plugin.toml, Psychoscript entry module); contract 1.22 is validated against OpenCode 2.6.6.
- [x] Deliver TUI commands and shortcuts through the package's supported ./tui export; clean install resolves the TUI part, setup tests verify command registration/shortcut safety, and a real CLI TUI loads it from the active server plugin list.
- [x] Keep GUI and TUI on the same exported server RPC contract; installed-package runtime and type checks pass.
- [x] Include English and Russian GUI strings and user documentation.
- [x] Verify all core workflows against focused regression tests: team/task creation and assignment (`manager.test.ts`); parallel scheduling, dependency gating and Worktree isolation/cleanup (`participant-runtime.test.ts`); Developer → Reviewer → Coordinator, rejection/revision, bounded retry, cancellation, pause/resume and restart recovery (`lifecycle.test.ts`); explicit human approval and Coordinator follow-ups (`manager.test.ts`); deadlock/assignment diagnostics (`diagnostics.test.ts`); GUI/RPC snapshot exposure (`rpc.test.ts`).

**Exit criteria:** a clean-install user can access every advertised integration; unsupported host capabilities are not presented as available.

### Phase 3 — Release engineering and quality gates
- [x] Add CI for package build, typecheck, unit tests, package contents and clean-install integration tests on Ubuntu, Windows and macOS; clean-profile OpenCode 2.6.6 server/GUI activation runs on Ubuntu and Windows, while interactive TUI reconciliation runs on Ubuntu.
- [x] Test against the minimum supported and current stable OpenCode versions: both currently resolve to 2.6.6; CI asserts npm latest remains 2.6.6 and tests clean-profile activation on that host. If latest moves, CI fails closed until the compatibility matrix is updated.
- [x] Add manual-only release automation: `release:prepare` updates the standalone version and dated changelog; the release workflow builds and uploads a reproducible tarball, and a separate explicitly requested publish job uses npm Trusted Publishing with provenance. Publication remains blocked while `private: true`.
- [x] Keep pull-request CI read-only and non-publishing. The release workflow has no npm token; publication requires `publish=true`, a matching version tag, `private: false`, and the `npm-release` protected environment plus npm Trusted Publishing configuration.
- [x] Add `CHANGELOG.md` and `RELEASE.md` with gated release steps, artifact retention, and npm deprecation/patch-release rollback guidance; link them from the bilingual READMEs.

**Exit criteria:** a tagged release can be reproduced by CI, published safely, and installed from npm on a clean environment.

### Phase 4 — Public beta and stable release
- [ ] Publish a versioned beta only after all previous exit criteria pass.
- [ ] Validate installation instructions on Windows, macOS, and Linux after a public beta is available.
- [x] Document the future public package add/list/check/disable/remove commands in both READMEs; execution is intentionally deferred until publication is authorized.
- [ ] Collect compatibility feedback and fix critical issues before stable.
- [ ] Publish stable 1.0.0 only after complete-feature acceptance and clean-install verification.
- [x] Add `COMPATIBILITY.md` with tested host/SDK/GUI/OS boundaries and `TROUBLESHOOTING.md` in English and Russian; CI covers clean package installation and typechecks on Ubuntu, Windows and macOS, clean-profile server/GUI activation on Ubuntu and Windows, and interactive TUI reconciliation on Linux only. Post-publication install checks remain open until a beta is authorized and available.

**Exit criteria:** public stable release with tested install, upgrade, disable, and uninstall paths.

### Phase 5 — Per-agent model configuration
- [ ] Add a user-facing model selector for every team participant (Developer, Reviewer, Coordinator and custom agents), independently configurable per agent.
- [ ] Offer both local and cloud providers exposed by the installed OpenCode host, then let the user choose a specific available model for the selected provider.
- [ ] Preserve an explicit automatic/inherit option that uses the initiating session's model when no participant-specific model is configured.
- [ ] Persist each participant's provider/model selection and expose it consistently through GUI, TUI and RPC; validate that the selected provider and model are available before starting work.
- [ ] Define safe model-change semantics: apply changes to newly created sessions/tasks, and handle an already-open participant session without silently losing its conversation or active work.
- [ ] Add tests for independent selections, local/cloud provider choices, inheritance, unavailable models, persistence/restart recovery and model changes during/after execution.
- [ ] Add editable participant roles and custom roles, with configurable responsibilities, system/persona instructions and constraints per agent.
- [ ] Add team-size configuration that lets the user choose from 2 to 5 agents for a team.
- [ ] Provide two conversation modes: a shared team chat for user-to-team communication and individual persistent chats for each agent.
- [ ] Give every agent an isolated conversation history/context and independently configured model, role/persona and skills; expose agent conversations for direct user interaction and review.
- [ ] Let the Coordinator route shared-chat requests to selected agents, delegate work and publish consolidated results back to the team chat; do not broadcast every message to every agent by default.
- [ ] Support controlled collaboration: explicitly involve agents in a shared discussion, pass relevant messages/task context between agents, and preserve clear attribution of agent messages and results.
- [ ] Expose shared and per-agent conversations consistently in GUI, TUI and RPC, including conversation navigation, history/recovery and access to task results.
- [ ] Add tests for shared-chat routing, isolated agent histories, direct agent conversations, explicit multi-agent participation, message attribution, context handoff, persistence and restart recovery.
- [ ] Let the user assign a role to each agent when creating or editing the team; support built-in and custom roles, and allow role assignments to be changed independently without resetting the agent's model, persona or skills.
- [ ] Validate team composition (2–5 agents and valid role assignments) before saving or starting work; make the selected agents and their roles visible in GUI, TUI and RPC.
- [ ] Add per-agent skill management: enable/disable skills, attach reusable skill definitions and configure skill-specific instructions; make the effective skill set visible to the user.
- [ ] Keep role/persona/skill configuration independent for each participant, persist it across restarts, and expose editing through GUI, TUI and RPC.
- [ ] Define safe permission boundaries for skills and tools; editing an agent's role or skills must not silently grant broader filesystem, shell, network or approval permissions.
- [ ] Apply configuration changes predictably to new tasks/sessions and preserve active work and conversation history; validate missing or incompatible skills before execution.
- [ ] Add tests for custom roles, instruction editing, skill enable/disable, persistence, permission boundaries, invalid skills and configuration changes during execution.

**Exit criteria:** users can create a team of 2–5 agents, assign built-in or custom roles, edit each agent's role/persona/skills, independently select a local or cloud model, and work through both a shared team chat and persistent individual agent chats. The Coordinator routes and delegates shared requests, agents retain isolated histories, and users can explicitly involve agents in shared discussions. Configuration and conversations are available across GUI, TUI and RPC, persist across restarts, respect permission boundaries and do not disrupt active work.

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
- [x] Workspace-манифест оставлен на локальном @opencode/plugin 2.2.7 ради неизменности frozen root lockfile; отдельный standalone-манифест фиксирует опубликованный @opencode/plugin 2.6.6 и проверен чистой npm-установкой и активацией в хосте.
- [x] В актуальной публичной документации подтверждены отдельная точка входа ./tui и экспериментальная точка ./gui-experimental с манифестом.
- [x] Проверена граница standalone runtime: чистая установка tarball разрешает только опубликованные зависимости; server, TUI, RPC и GUI entrypoints разрешаются из установленного пакета; server/TUI runtime-импорты и GUI-исходники проходят typecheck без workspace-алиасов.
- [x] Минимальная версия хоста и публичный контракт API проверены на неизменённом CLI OpenCode 2.6.6 в чистом профиле; активация server и выдача GUI manifest/исходников прошли.
- [x] Выявлена граница совместимости релиза: текущая feature-ветка основана на OpenCode 2.2.7, а актуальный публичный Psychoscript GUI-контракт — 1.22, текущий опубликованный SDK — 2.6.6. Нельзя считать, что хост 2.2.7 загрузит GUI нового формата; самостоятельный полный релиз должен целиться в хост с поддержкой контракта 1.22 (сейчас 2.6.6) либо иметь отдельно проверенную совместимую реализацию.
- [x] Полный сценарий перенесён в внешний Psychoscript-формат (plugin.toml + init.ts): создание и список команд, участники, создание/назначение задач, жизненный цикл, подтверждение отмены, диагностика, approvals, отчёт Coordinator и результаты задач; английский и русский каталоги сохранены. Хост 2.6.6 отдаёт manifest и GUI-исходники через plugin API. Старые Electron/@opencode/plugin/gui bundles не используются как standalone GUI.
- [x] Проверены все части одного установленного tarball: хост 2.6.6 активирует server и отдаёт GUI-файлы; plugin inventory показывает server/TUI/RPC/GUI capabilities; SDK resolver находит все exports, TUI smoke-тест проверяет регистрацию обеих команд, а настоящий CLI TUI подключается к чистому серверу и завершает plugin reconciliation.

**Критерий завершения:** проверена матрица зависимостей и точек расширения; внешняя установка не предполагает наличие приватных workspace-пакетов. Целевой standalone-хост — OpenCode 2.6.6; внутренняя workspace-интеграция остаётся на 2.2.7, поскольку корневой frozen lockfile намеренно не меняется.

### Этап 1 — Выделение самостоятельного пакета
- [x] Предварительный запрос к npm registry вернул E404/не обнаружил публичную запись для `opencode-super-tools`; имя уже принято в standalone-манифесте. CI повторяет проверку и падает, если публичная запись появится. Перед любой публикацией проверку нужно повторить.
- [x] Tarball независимо собирается, устанавливается и активируется в хосте; `private: true` сохраняется до отдельного разрешения на релиз и проверки защищённого workflow публикации.
- [x] Workspace-зависимость сохранена совместимой с корневым lockfile, а standalone-манифест обновлён до опубликованного @opencode/plugin 2.6.6; чистая установка, runtime-импорты, package exports и активация в хосте проверены.
- [x] Сохранены серверная оркестрация, хранение состояния, восстановление, ограничения прав и Worktree; существующие regression/unit suites и core integration остаются в CI.
- [x] Подготовлены стабильные exports server, TUI, RPC и GUI; OpenCode 2.6.6 разрешает установленный пакет и активирует его server/GUI части.
- [x] Добавлены сборка пакета, проверка состава архива, чистая npm-установка, runtime-проверки server/TUI/RPC, typecheck server/TUI/GUI и активация в чистом профиле хоста.

**Критерий завершения:** npm pack создаёт самодостаточный устанавливаемый артефакт; установка и активация работают в чистом профиле OpenCode без монорепозитория.

### Этап 2 — Полноценные пользовательские интеграции
- [x] Управление командами перенесено в поддерживаемый внешний GUI-формат (./gui-experimental, plugin.toml, Psychoscript entry module); контракт 1.22 проверен на OpenCode 2.6.6.
- [x] Команды и сочетания клавиш TUI реализованы через поддерживаемый export ./tui; чистая установка разрешает TUI-часть, setup-тест проверяет регистрацию команд и безопасную комбинацию подтверждений.
- [x] GUI и TUI используют единый экспортируемый серверный RPC-контракт; runtime- и type-проверки установленного пакета проходят.
- [x] Английские и русские строки GUI и пользовательская документация включены.
- [x] Основные сценарии подтверждены профильными regression-тестами: создание команды/задач и назначение (manager.test.ts); параллельное планирование, зависимости и изоляция/очистка Worktree (participant-runtime.test.ts); цикл Developer → Reviewer → Coordinator, отклонение/доработка, ограниченные повторы, отмена, пауза/возобновление и восстановление после перезапуска (lifecycle.test.ts); human approval и follow-ups Coordinator (manager.test.ts); диагностика deadlock и назначений (diagnostics.test.ts); выдача полного состояния через GUI/RPC (rpc.test.ts).

**Критерий завершения:** пользователь чистой установки получает доступ ко всем заявленным интеграциям; неподдерживаемые возможности не выдаются за работающие.

### Этап 3 — Выпуск и контроль качества
- [x] Добавлен CI для сборки пакета, typecheck, unit-тестов, состава npm-архива и интеграционных тестов чистой установки на Ubuntu, Windows и macOS; активация server/GUI OpenCode 2.6.6 в чистом профиле выполняется на Ubuntu и Windows, а интерактивная проверка TUI — только на Ubuntu.
- [x] Минимальная поддерживаемая и текущая стабильная версии сейчас обе 2.6.6; CI проверяет npm latest и активацию в чистом профиле. При изменении latest CI блокирует проверку до обновления матрицы совместимости.
- [x] Добавлена ручная автоматизация релиза: `release:prepare` обновляет версию standalone-пакета и датированный changelog; workflow собирает воспроизводимый tarball, а отдельная явно запрошенная публикация использует npm Trusted Publishing с provenance. Публикация остаётся заблокированной, пока `private: true`.
- [x] CI pull request работает без прав публикации. Release workflow не использует npm token; публикация требует `publish=true`, совпадающий version tag, `private: false`, защищённое GitHub environment `npm-release` и настроенный npm Trusted Publishing.
- [x] Добавлены `CHANGELOG.md` и `RELEASE.md`: порядок gated-релиза, хранение артефакта и процедура отзыва проблемной версии через npm deprecate и выпуск исправления.

**Критерий завершения:** CI воспроизводимо собирает релиз по тегу, безопасно публикует его, а пакет устанавливается в чистом окружении.

### Этап 4 — Публичная бета и стабильный релиз
- [ ] Публиковать версионированную beta только после выполнения критериев предыдущих этапов.
- [ ] Проверить инструкции установки на Windows, macOS и Linux после появления публичной beta.
- [x] Добавить в оба README инструкции будущей установки, просмотра, проверки обновлений, отключения и удаления пакета; выполнить их можно будет только после разрешённой публикации.
- [ ] Собрать отзывы о совместимости и устранить критические проблемы до stable.
- [ ] Выпускать 1.0.0 только после приёмки полного набора функций и проверки чистой установки.
- [x] Добавить `COMPATIBILITY.md` с проверенными границами хоста/SDK/GUI/ОС и `TROUBLESHOOTING.md` на русском и английском; CI проверяет чистую установку пакета и typecheck на Ubuntu, Windows и macOS, активацию server/GUI в чистом профиле на Ubuntu и Windows, а интерактивную проверку TUI — только на Linux. Проверки публичной установки остаются открытыми до разрешённой и доступной beta.

**Критерии завершения:** публичный стабильный релиз с проверенными сценариями установки, обновления, отключения и удаления.

### Этап 5 — Выбор модели для каждого агента
- [ ] Добавить пользовательский выбор модели отдельно для каждого участника команды: Developer, Reviewer, Coordinator и пользовательских агентов.
- [ ] Показывать локальные и облачные провайдеры, доступные установленному OpenCode, а после выбора провайдера — конкретные доступные модели.
- [ ] Сохранить режим «Автоматически / наследовать модель»: если индивидуальная модель не задана, использовать модель исходной сессии.
- [ ] Сохранять выбор провайдера и модели для каждого участника и предоставлять одинаковые настройки через GUI, TUI и RPC; перед запуском проверять доступность выбранной пары provider/model.
- [ ] Определить безопасное применение изменений: новые настройки должны действовать для новых сессий/задач; изменение модели уже открытой сессии не должно незаметно терять историю диалога или прерывать активную работу.
- [ ] Добавить тесты независимого выбора моделей, локальных/облачных провайдеров, наследования, недоступных моделей, сохранения после перезапуска и изменения модели во время/после выполнения.
- [ ] Реализовать два режима общения: общий чат команды для взаимодействия пользователя со всей командой и отдельные постоянные чаты каждого агента.
- [ ] Предоставить каждому агенту изолированную историю и контекст диалога, а также независимо настроенные модель, роль/persona и навыки; разрешить пользователю открывать диалог любого агента, обращаться к нему напрямую и просматривать переписку.
- [ ] Реализовать маршрутизацию сообщений из общего чата через Coordinator: выбор нужных агентов, делегирование задач и публикацию сводного результата обратно в общий чат; по умолчанию не рассылать каждое сообщение всем агентам.
- [ ] Поддержать управляемое совместное обсуждение: явное подключение агентов к общему обсуждению, передачу релевантных сообщений и контекста задач между ними, сохранение авторства сообщений и результатов.
- [ ] Предоставить общий и индивидуальные чаты через GUI, TUI и RPC, включая переключение диалогов, историю, восстановление после перезапуска и просмотр результатов задач.
- [ ] Добавить тесты маршрутизации общего чата, изоляции истории агентов, прямых диалогов, явного участия нескольких агентов, атрибуции сообщений, передачи контекста, сохранения и восстановления после перезапуска.
- [ ] Добавить настройку размера команды: пользователь может выбрать от 2 до 5 агентов.
- [ ] Разрешить назначать роль каждому агенту при создании и редактировании команды; поддержать встроенные и пользовательские роли, а также независимую смену роли без сброса модели, persona или навыков агента.
- [ ] Проверять состав команды перед сохранением и запуском: от 2 до 5 агентов, корректные назначения ролей; показывать выбранных агентов и их роли в GUI, TUI и RPC.
- [ ] Добавить управление навыками отдельно для каждого агента: включение/отключение навыков, подключение переиспользуемых описаний навыков и настройку инструкций к ним; показывать пользователю фактический набор доступных навыков.
- [ ] Хранить настройки роли, persona и навыков независимо для каждого участника, сохранять их после перезапуска и предоставить редактирование через GUI, TUI и RPC.
- [ ] Определить безопасные границы прав навыков и инструментов: изменение роли или навыков не должно незаметно расширять разрешения на файловую систему, shell, сеть или подтверждение опасных действий.
- [ ] Предусмотреть предсказуемое применение изменений к новым задачам/сессиям без потери активной работы и истории; до запуска проверять отсутствующие и несовместимые навыки.
- [ ] Добавить тесты пользовательских ролей, редактирования инструкций, включения/отключения навыков, сохранения настроек, границ разрешений, некорректных навыков и изменений конфигурации во время выполнения.

**Критерий завершения:** пользователь может создать команду из 2–5 агентов, назначить встроенные или собственные роли, редактировать роль/persona/навыки каждого агента, независимо выбирать локальную или облачную модель и работать как в общем чате команды, так и в постоянных индивидуальных чатах агентов. Coordinator маршрутизирует и делегирует общие запросы, история каждого агента изолирована, а пользователь может явно подключать агентов к совместному обсуждению. Настройки и диалоги доступны через GUI, TUI и RPC, сохраняются после перезапуска, соблюдают границы разрешений и не нарушают активную работу.

### Ограничения и гарантии
- Не сливать PR #1 и не менять main в рамках этой работы без отдельного разрешения.
- Не удалять тесты и не ослаблять ограничения прав Reviewer, проверки владельца сессии, гарантии восстановления и долговечный аудит ради упрощения упаковки.
- Не заявлять о самостоятельной поддержке GUI/TUI, пока она не проверена на неизменённой стабильной версии OpenCode.
- Сохранять работоспособность разработки внутри текущего репозитория на протяжении выделения пакета.
