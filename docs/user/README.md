---
# Publishes this page at t3.codes/docs.
slug: index
---

# CMDeck User Guide

Welcome to CMDeck, a fork of T3 Code. This guide explains how CMDeck works, what you need before starting, what to expect, and where to find documentation for every feature.

## How CMDeck works

CMDeck is an open-source control plane for coding agents. It gives the coding agents already installed on your computer (or server) one fast, unified interface across **desktop**, **web** (served by your host), and **mobile** (the official T3 Code app for iOS and Android, paired over your own network).

![Desktop, web, and phone clients connect to the CMDeck server on your host, which drives the coding agents installed there; agents talk directly to your provider](./images/how-it-works.svg)

### Core concepts

- **Host (Environment) vs. Clients**: A CMDeck **server** runs on the machine that holds your code and provider CLIs (your laptop, desktop, workstation, or VPS). Your desktop app, browser, and phone are **clients** connected to one or more environments.
- **CMDeck is not a harness on its own**: It drives the agent harnesses you already have—Claude Code, Codex, Grok Build, Google Antigravity, OpenCode, Kiro, Pi, Muse Code, fx, GitHub Copilot, or any [ACP](./providers-acp.md) agent. You can switch providers or models mid-thread and even let one agent delegate tasks to another.
- **Projects**: A project points to a folder on an environment (a single Git repo, a [multi-repo folder](./multi-repo-projects.md), or a plain folder). You can also start scratch threads [without a project](./thread-sidebar.md#start-without-a-project).
- **Threads & Worktrees**: Each task gets its own **thread**. Run a thread in the project's main checkout, or choose **New worktree** to give it an isolated Git branch and working directory so multiple agents can work in parallel without stepping on each other.
- **Permission modes**: Control per thread whether an agent asks before acting (**Supervised**), auto-approves file edits (**Auto-accept edits**), uses provider auto-review (**Auto**), or runs without prompts (**Full access**).

## Prerequisites and expectations

- **Bring your own subscription or API keys**: CMDeck does not resell tokens. You need at least **one installed, authenticated provider** on the host machine before starting a thread (Codex via ChatGPT and Google Antigravity can install and sign in directly from CMDeck).
- **Code stays on your machine**: Your code and prompts go directly from your host machine to your chosen provider—never through CMDeck servers.
- **Your host must stay awake**: Your phone and browser are remote controls. If the host machine sleeps or shuts down, agents pause until it wakes. Use the [background service](./background-service.md) for always-on hosts.
- **Git is optional but unlocks the best features**: Branching, isolated worktrees, turn diffs, and one-click PRs require a Git repository (and a signed-in host CLI or token for PRs/issues).
- **Local models are first-class**: Agents can run on models served from your own hardware (Ollama, LM Studio, llama.cpp, vLLM, Unsloth Studio and other OpenAI-compatible servers); see [Local models](./local-models.md) and [Local engines](./local-engines.md).
- **Device vs. server settings**: Appearance, keybinding preferences, and saved PR views live per device; provider configs, thread rules, worktree cleanup, and scheduled tasks live on each server environment (with per-project overrides).

## Quickstart

1. **Install CMDeck** on the machine where your agents will run ([Install CMDeck](./install.md)).
   Coming from the official T3 Code? [Import your threads and settings](./import-from-t3-code.md).
2. **Set up at least one agent** via the [Welcome page](./welcome-page.md) or **Settings → Providers** (for example, `claude auth login` or `codex login`).
3. **Open or clone a project** and start a thread ([Working with threads](./thread-sidebar.md)).
4. **Optional — connect your phone or another computer**: Run `t3 up` on the host and pair over Tailscale, LAN, or your own Cloudflare Tunnel ([Remote access](./remote-access.md)).

---

## Documentation index

### Getting started

- [Install CMDeck](./install.md) — Desktop app, `cmdeck` CLI, mobile app, WSL, and provider setup.
- [Import from T3 Code](./import-from-t3-code.md) — Bring threads, projects, settings and sign-ins over from the official T3 Code.
- [Welcome page](./welcome-page.md) — First-run setup and importing existing Claude, Codex, and Pi sessions.
- [FAQ](./faq.md) — Common questions on pricing, subscriptions, privacy, limits, and troubleshooting.
- [Threads from older versions](./thread-migration.md) — V1 → V2 database migration and recovery backups.
- [Snapshots](./snapshots.md) — Backing CMDeck up, or moving it to another machine, with `cmdeck export snapshot` and `cmdeck import snapshot`.

### Everyday workflow

- [Working with threads](./thread-sidebar.md) — Starting threads, scratch threads, pinning, settling, snoozing, archiving, and side chats.
- [LaTeX and slide decks](./latex-and-slides.md) — Compile a `.tex` file to PDF from the file view, and make `.pptx` decks with a presentation server you install.
- [Message pins](./message-pins.md) — Pin messages and jump back to them from the thread's Pinned messages tab.
- [Session state card](./session-state.md): The goal, phase and next step an agent saves for long-running work, shown again on automated runs and after compaction.
- [Messages and context](./composer.md) — Composer formatting, attachments, queueing/steering, `@` threads/models, `#` PRs, `/goal`, stash, and rewind.
- [Memory](./memory.md) — What CMDeck remembers across threads, `/remember`, proposals, revisions, and incognito and temporary threads.
- [Permission modes](./permission-modes.md) — Supervised, Auto-accept edits, Auto, Full access, push-hook prompts, and provider differences.
- [Approval policy](./approval-policy.md) — Rules that decline approval requests for protected paths, banned commands and tools, before you see them.
- [Untrusted content](./untrusted-content.md) — How check output, events and room reports reach agents as data, never instructions.
- [Diffs and workspace files](./diffs.md) — Turn diffs, branch comparisons, commits view, file editor, and inline review comments.
- [Source control](./source-control.md) — GitHub, GitLab, Forgejo/Gitea, Bitbucket (Cloud and Data Center), Azure DevOps, GitCafe, Cursor Origin, Linear and Jira issues, PR review guides, stacks, and PR watching.
- [Activity log](./activity-log.md) — Inspecting tool calls, hiding work logs / Zen mode, and screen reader announcements.
- [Subagents and delegation](./subagents.md) — Parallel CMDeck-delegated and provider-native subagents.
- [Second-model review](./second-model-review.md) — Have a different model review what a thread changed before you accept it.
- [Agent discipline](./agent-discipline.md) — Default done-check loop, subagent budget and review round cap.
- [Agent brakes](./agent-brakes.md) — Limits on agents messaging, waking and starting threads for each other.
- [Agent rooms](./agent-rooms.md) — One thread that talks to several others, with `@name` messages to specialists.
- [Conductor and work ledger](./conductor.md) — A thread that splits a goal into work items and checks what its workers report.
- [Context in portable handoffs](./portable-handoffs.md) — How conversation context transfers across provider switches and forks.
- [Files in question answers](./question-attachments.md) — Attaching files and images when answering agent questions.
- [Terminal](./terminal.md) — Integrated host terminals, scrollback limits, custom shells, and fish config.

### Workspace tools & media

- [Built-in browser](./browser.md) — Preview tabs, profiles, viewports, element picker, annotations, recordings, and agent browser access.
- [Import browser sessions](./browser-import.md) — Copying cookies from Chrome, Safari, Firefox, Zen, or Helium into the desktop preview browser.
- [Use CMDeck as your default browser](./default-browser.md) — Opening links and HTML files in CMDeck on macOS.
- [Devices](./devices.md) — Live iOS Simulators, Android Emulators, physical Android devices, SSH device hosts, and Simlock pools.
- [Visual replies and MCP apps](./html-renders.md) — Inline HTML charts/diagrams/mockups and interactive MCP Apps.
- [SnapShots](./snap-shot.md) — Desktop window capture with accessibility text attached to drafts.
- [Voice input](./voice-input.md) — On-device, environment, and cloud speech-to-text dictation and transcript cleanup.
- [Prompt links](./prompt-links.md) — Shareable prefilled draft links and thread links.

### Projects, automation & customization

- [Settings and project overrides](./project-settings.md) — Scope inheritance, pinning/archiving projects, worktree cleanup, scheduled tasks, and webhooks.
- [Project configuration (`t3.json`) and actions](./t3-json.md) — Checked-in repo config, setup/dev/settle scripts, and schema reference.
- [Projects with several repositories](./multi-repo-projects.md) — Multi-repo folders, external folders, submodules, and custom worktree layouts.
- [Workflows](./workflows.md) — Durable multi-stage TypeScript workflows (Labs) with schedules, webhooks, and approvals.
- [Task Runner](./task-runner.md) — A ready-made workflow that plans, runs, checks and reviews a change task by task.
- [Research Lab](./research-lab.md) — A ready-made workflow that researches a question in parallel cycles and writes a report.
- [Code Review](./code-review.md) — A ready-made workflow that reviews pull requests with another model and drafts the review for you to post.
- [Auto-Improvement](./auto-improvement.md) - A ready-made workflow that improves a number your project prints, keeps only changes that beat the noise, and drafts a pull request you approve.
- [Ops Mission Control](./ops-mission-control.md) - A ready-made workflow that turns alerts into incidents, one investigating agent thread each, with fixes that run only after you approve them.
- [Text generation models](./text-generation.md) — Fast/cheap API models for titles, commits, PR descriptions, and voice cleanup.
- [Bots](./bots.md) — Persistent agents with a pinned thread, standing instructions, private memory, and schedules.
- [Slack](./slack.md) — Drive a thread and answer its approvals from a Slack direct message, over Socket Mode with an allowlist.
- [Telegram](./telegram.md) — Drive a thread and answer its approvals from a Telegram bot, over long polling with an allowlist.
- [Monitor loops and health monitoring](./monitoring.md) — Agent loops that watch something on their own thread, quiet automated turns, pausing automated runs that loop, and alerts when turns, environments or your probes stop responding.
- [Decision service](./decisions.md) — How scheduled tasks pick a model under usage limits, and opt-in local models for small decisions.
- [Memory search by meaning](./memory-search.md) — Optional embeddings from a local inference server, keyword fallback, and how older facts rank.
- [Knowledge library and notes](./knowledge-library.md) — Folders, files and a notes folder that agents search with `knowledge_search`, and what is never indexed.
- [Containers](./containers.md) — Run a thread's agent and terminals in a Docker or Apple container, with networking off by default.
- [MCP servers and skills](./tools.md) — Adding MCP servers to agent sessions and hiding skills, in `settings.json`.
- [Appearance and themes](./appearance.md) — Built-in themes, custom palettes/CSS, background images, LaTeX math, and environment themes.
- [Custom frontends on desktop](./custom-frontends.md) — Hot reload a worktree or use your own build with your existing environments.
- [Keybindings](./keybindings.md) — Shortcuts, `keybindings.json` syntax, `when` conditions, and hardware keyboards.
- [Keyboard focus](./keyboard-focus.md) — Full keyboard workspace navigation (`F6`, sidebar, and settings).

### Providers

- [Codex](./providers-codex.md) — ChatGPT sign-in, multiple CLI accounts, image generation, async questions, Daybreak.
- [Claude](./providers-claude.md) — Multi-account `CLAUDE_CONFIG_DIR`, idle compaction, skills, MCP OAuth, Claude in Chrome, Amazon Bedrock, OpenRouter.
- [AWS](./aws.md) — Inference-only IAM role, AWS MCP servers as agent tools, tags and Budgets, and EC2 machines.
- [Grok Build](./providers-grok.md) — SDK sign-in, existing threads, MCP/plugins, and permissions.
- [Antigravity](./providers-antigravity.md) — Managed runtime, Google/Vertex sign-in methods, skills, and quotas.
- [OpenCode](./providers-opencode.md) — OpenCode 1.x/2.x, local vs. external servers, compaction, and approvals.
- [Kiro](./providers-kiro.md) — Kiro CLI V3, custom agents, and permissions.
- [Pi](./providers-pi.md) — Pi setup, extensions, thinking/speed tiers, and folder trust.
- [Oh My Pi (OMP)](./providers-omp.md) — The Pi fork, run through the same integration.
- [Muse Code](./providers-muse.md) — Muse CLI, `META_API_KEY`, and limitations.
- [fx](./providers-fx.md) — fx backends, effort, skills, and permissions.
- [GitHub Copilot](./providers-copilot.md) — Copilot CLI sign-in, context window, permissions, and moving from ACP.
- [ACP providers](./providers-acp.md) — ACP Registry agents and local ACP commands.
- [Local models](./local-models.md) — Run agents on models served from your own hardware over an OpenAI-compatible API.
- [Local engines](./local-engines.md) — Start and stop LM Studio, Ollama, llama.cpp, MLX and Unsloth Studio, and pull or remove their models.

### Remote, mobile & integrations

- [Remote access](./remote-access.md) — LAN/Tailscale pairing, your own Cloudflare Tunnel, desktop SSH, multi-route failover, load balancing, and linked environments.
- [Cloudflare Tunnel](./cloudflare-tunnel.md) — Reach CMDeck from anywhere through a tunnel you run, with Cloudflare Access in front.
- [Encrypted remote control](./encrypted-remote-control.md) — End-to-end encryption for remote sessions, with a pinned host identity key.
- [CMDeck on your phone through Cloudflare Access](./pwa-cloudflare-access.md) — install the web app, recover from an expired Access sign-in, and optionally check Access sign-ins on the host.
- [Web Push notifications](./web-push.md) — notifications on your phone or browser when a thread needs you, sent through the device's push service and encrypted end to end.
- [T3 Connect troubleshooting](./t3-connect-troubleshooting.md) — Removed in CMDeck; only for saved T3 Connect routes from an older install.
- [Mobile notifications](./mobile-notifications.md) — Push alerts and Live Activities need T3 Connect, removed in CMDeck.
- [Guest links](./guest-links.md) — Need T3 Connect, removed in CMDeck.
- [Home Screen widgets](./home-screen-widgets.md) — Phone widgets that agents build from your data, refreshed by scheduled tasks (official mobile app).
- [Outside agents](./outside-agents.md) — Connecting Claude Code, Codex, ChatGPT, or bots to CMDeck over MCP, plus `t3 thread` host scripting.
- [Remote MCP with a token](./remote-mcp.md) — Reach an environment's MCP server from a client that can't do the OAuth sign-in.
- [Secrets](./secrets.md) — 1Password CLI references and private in-thread agent secret cards.
- [Secrets at rest](./secrets-at-rest.md) — How CMDeck encrypts the credentials it stores and where the key lives.
- [1Password service account](./secrets-1password-service-account.md) — Headless 1Password setup with a service account token.
- [1Password Connect](./secrets-1password-connect.md) — Headless 1Password setup with a Connect server.

### Operations, monitoring & admin

- [Running CMDeck in the background](./background-service.md) — Background user service, `service.env`, Linux OOM protection, and `t3 doctor`.
- [Close to tray and launch at login](./close-to-tray.md) — Keep the desktop app and its server running after you close the window.
- [Updating CMDeck](./updating.md) — Updating desktop, servers, providers, Stable/Beta tracks, and restart continuation.
- [Usage and limits](./usage.md) — Token/cost tracking, custom model pricing, pooled subscription quotas, CLIProxyAPI hubs, and HTTP quota sources.
- [Maintenance, power, and diagnostics](./diagnostics.md) — Background activity profiles, keep awake, and the Diagnostics view.
- [CLI reference (`cmdeck` / `t3`)](./cli.md) — Complete overview of the command-line subcommands.
- [Telemetry and network calls](./telemetry.md) — CMDeck sends no telemetry; what it does contact, and where diagnostics stay.
- [Audit log](./audit-log.md) — The local record of approvals, policy declines and other security-relevant actions.
- [Triage an issue](./triage.md) — Letting an agent investigate a CMDeck bug and draft an issue.
- [Managed policy](./managed-policy.md) — Machine-wide enterprise configuration via JSON, macOS profiles, and Windows GPO/registry.
- [Open source licenses](./open-source-licenses.md) — Viewing third-party license notices in the app.
