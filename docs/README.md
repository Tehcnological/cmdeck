# CMDeck docs

## Using CMDeck

New to CMDeck? Start with the **[User Guide & Index](./user/README.md)** for how CMDeck works, prerequisites, expectations, and the complete directory of feature guides.

### Essentials

- [Install CMDeck](./user/install.md) · [Import from T3 Code](./user/import-from-t3-code.md) · [FAQ and licenses](./user/faq.md)
- [Working with threads](./user/thread-sidebar.md) · [Messages, attachments, and activity log](./user/composer.md) · [Permission modes](./user/permission-modes.md)
- [Source control, diffs, and pull requests](./user/source-control.md) · [Subagents and delegation](./user/subagents.md) · [Memory](./user/memory.md)
- [Settings and project overrides](./user/project-settings.md) · [Project config (`t3.json`)](./user/t3-json.md) · [Multi-repo projects](./user/multi-repo-projects.md)

### Workspace tools & automation

- [Built-in browser](./user/browser.md) · [Devices](./user/devices.md) · [Terminal](./user/terminal.md) · [Containers](./user/containers.md)
- [Visual replies & MCP apps](./user/html-renders.md) · [SnapShots](./user/snap-shot.md) · [Voice input](./user/voice-input.md)
- [Workflows](./user/workflows.md) · [Text generation models](./user/text-generation.md) · [Prompt links](./user/prompt-links.md) · [MCP servers and skills](./user/tools.md)
- [Appearance and themes](./user/appearance.md) · [Shortcuts and keyboard focus](./user/keybindings.md)

### Remote, security & operations

- [Remote access](./user/remote-access.md) · [Encrypted remote control](./user/encrypted-remote-control.md) · [Cloudflare Tunnel](./user/cloudflare-tunnel.md) · [Web Push notifications](./user/web-push.md) · [T3 Connect troubleshooting (removed)](./user/t3-connect-troubleshooting.md)
- [Outside agents (MCP)](./user/outside-agents.md) · [Remote MCP with a token](./user/remote-mcp.md) · [Secrets](./user/secrets.md) · [Secrets at rest](./user/secrets-at-rest.md)
- [Background service](./user/background-service.md) · [Close to tray and launch at login](./user/close-to-tray.md) · [Updating CMDeck](./user/updating.md) · [Usage and limits](./user/usage.md) · [Maintenance, diagnostics & triage](./user/diagnostics.md)
- [CLI reference (`cmdeck` / `t3`)](./user/cli.md) · [Telemetry and network calls](./user/telemetry.md) · [Audit log](./user/audit-log.md) · [Managed policy](./user/managed-policy.md) · [Snapshots](./user/snapshots.md)

### Providers

[Local models](./user/local-models.md) · [Local engines](./user/local-engines.md) · [Codex](./user/providers-codex.md) · [Claude](./user/providers-claude.md) · [Grok Build](./user/providers-grok.md) · [Antigravity](./user/providers-antigravity.md) · [OpenCode](./user/providers-opencode.md) · [Kiro](./user/providers-kiro.md) · [Pi](./user/providers-pi.md) · [Oh My Pi](./user/providers-omp.md) · [Muse Code](./user/providers-muse.md) · [fx](./user/providers-fx.md) · [GitHub Copilot](./user/providers-copilot.md) · [ACP providers](./user/providers-acp.md)

---

## Working on CMDeck

[Development](operations/00_development.md) · [Dev container](operations/01_devcontainer.md) · [Contributing](../CONTRIBUTING.md) · [Documentation policy](../AGENTS.md#documentation)

### Internals

- [Architecture](internals/01_architecture.md) · [Effect](internals/02_effect-services.md) · [Providers](internals/03_providers.md) · [Scripts](internals/17_scripts.md)
- [Auth](internals/04_environment-auth.md) · [Remote](internals/05_remote.md) · [Connect](internals/06_t3-connect.md) · [Updates](internals/07_server-updates.md) · [Analytics](internals/08_product-analytics.md)
- [Connection runtime](internals/09_connection-runtime.md) · [Web](internals/10_web-ui.md) · [Mobile](internals/11_mobile-layout.md) · [Translation](internals/14_i18n.md) · [Client parity](internals/18_client-parity.md)
- [Testing](internals/15_testing.md) · [Performance](internals/16_performance-regressions.md)

### Runbooks

[Connect setup](operations/02_connect-setup.md) · [Release](operations/03_release.md) · [Server diagnostics](operations/04_observability.md) · [Relay diagnostics](operations/05_relay-observability.md)
