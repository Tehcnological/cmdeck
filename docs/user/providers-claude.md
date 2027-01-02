# Claude

CMDeck drives your Claude Code installation, login, skills, and plugins.

## Set up Claude Code

Click **Set up** next to Claude Code on the Welcome page, or open Claude Code in **Settings → Providers**. CMDeck installs Claude Code with Anthropic's installer if it is missing, then starts Claude Code's own sign-in.

- Sign-in happens at claude.ai in your browser. CMDeck never asks for your Claude password.
- **Another device**: claude.ai shows a code after you sign in. Paste it into CMDeck.
- **Sign-in method**: Choose **Claude subscription** or **Anthropic Console**.
- You can still run `claude auth login` yourself, or choose **Do it in a terminal instead**. See [provider setup](./install.md#providers).

## Multiple accounts and presets

Isolate separate Claude accounts or router presets with distinct `CLAUDE_CONFIG_DIR` directories:

```bash
mkdir -p ~/.claude_personal
CLAUDE_CONFIG_DIR=~/.claude_personal claude auth login
```

Add a second Claude instance with **Add provider** in **Settings → Providers**, pointing **Config folder** to `~/.claude_personal` (leave empty for the default directory). Always use `CLAUDE_CONFIG_DIR` rather than `HOME` so system keychain paths stay intact.

- Existing threads can switch between Claude instances. The Claude session resumes when both instances use the same config directory or link to the same `projects` folder. Otherwise a new session starts with the thread's history handed over.
- Put API keys and endpoint overrides in **Environment variables** (not **Launch arguments**).
- Paths in `--settings` and `--append-system-prompt-file` expand `~` to the server's home directory; other relative paths resolve from the thread's workspace.

## Compact long conversations

- **Auto-compact threshold**: Set **Auto-compact after** (`100000`–`1000000` tokens) in the Claude instance settings to trigger summarization earlier without changing the model's context window.
- **Background compaction** in **Settings → Labs** lets CMDeck prepare a summary on a copy of the conversation. Each summary [counts toward Claude usage](https://code.claude.com/docs/en/settings-reference#precomputecompactionenabled), even if you never use it. Set `"precomputeCompactionEnabled": false` in Claude's settings to skip background summaries while keeping automatic and manual compaction. While a server the agent started is running, such as a dev server or a database, Claude compacts the conversation in place, because switching to the copy would stop that server.
- **Manual compaction**: Send `/compact` in chat.
- **Idle compaction (>200k tokens)**: Configure **Settings → Providers → Advanced → Compact idle threads** (overridable per instance):
  - **When you return** (default): Shows a **Compact** chip next to Send once Claude's prompt cache expires (~1 hour on subscriptions, 5 min on API/Bedrock/Vertex). Click it to switch to **Keep** if you want full history.
  - **Before the cache expires (beta)**: Automatically sends `/compact` shortly before the cache expires while history is still cached (falls back to **When you return** if missed).
  - **Never**: Disables idle compaction prompts.
  - **Scheduled tasks**: After a task continues a thread, CMDeck sends `/compact` right away when the next scheduled run in the same conversation comes after the cache expires. Runs started by a webhook do not trigger this. **Never** turns this off.

## Steering, usage limits, and tasks

- **Steering**: When you steer, CMDeck immediately asks Claude to move eligible shell commands and subagents to the background. Claude can then read your message while the work continues. The thread keeps waiting for the moved work. Other tools may need to finish first. If Claude exits or drops the message, CMDeck queues it for the next turn.
- **Usage limits**: Mid-turn limit hits display the window and reset time; Claude holds the turn until reset, or you can stop and resume later.
- **Task lists**: Add `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` in the instance's **Environment variables** to show Claude's task list progress in web and desktop threads.
- **Auto mode**: Uses Claude Code's native auto mode (disabled if `disableAutoMode` is set in Claude's managed, user, or project settings). See [Permission modes](./permission-modes.md).

## Skills and MCP sign-in

- **Skills**: Loaded from `<CLAUDE_CONFIG_DIR>/skills`, the project's `.claude/skills` (config dir wins on name collisions), and enabled Claude plugins (e.g. `plugin:review`). Invoke via `$`. Send `disable-model-invocation` skills one per message; Claude expands only the last skill you mention.
- **MCP OAuth**: When a Claude MCP server needs sign-in, open **Settings → Tools**, select **Sign in** next to the server, approve in your browser, and paste the final redirect URL into CMDeck (**Finish sign-in**). Connectors added on `claude.ai` authenticate there instead.

## Project trust

A project folder's Claude Code configuration can make Claude Code run things by itself, with no approval request: [hooks](https://code.claude.com/docs/en/hooks) and helper commands (`apiKeyHelper`, `proxyAuthHelper`, `awsAuthRefresh`, `awsCredentialExport`, `gcpAuthRefresh`, `otelHeadersHelper`) in `.claude/settings.json` and `.claude/settings.local.json`, the servers in `.mcp.json`, and the environment variables under `env`. They run on the environment's machine with your permissions. The project's skills, slash commands and subagents (`.claude/skills`, `.claude/commands` and `.claude/agents`, in the project folder, in each parent folder up to the repository root, and in the folders below it that Git does not ignore, nested repositories and submodules included, which Claude Code loads once the agent works in them) are instructions the agent loads that can pre-approve tools and add hooks, so they need the same trust.

CMDeck asks whether you trust a project's Claude Code settings, the way Claude Code asks when you first open a folder. A Claude thread or draft in a project that names any of these shows the question above the composer, in every permission mode: **Review** lists what the files hold now (each hook's event and command, helper commands, MCP servers, environment variables, and each skill, slash command and subagent with its files and the start of its instructions), and **Trust project** records your answer. Sending messages does not wait for it. **Claude Code settings** in the project's settings shows the same list and can **Trust** or **Revoke**.

- **Scope**: Trust is kept on the environment, not in the repository, and covers the project's folder and every worktree thread of it. A project that names none of these has nothing to trust and never asks.
- **When the settings change**: Trust covers the hooks, helper commands, MCP servers, environment variables, skills, slash commands and subagents as they were when you trusted the project. A skill counts with every file in its folder, read through links that stay inside the project. A link that leads outside the project is not followed: its entry shows as a link to outside the project and is never trusted. If any of them change, or one is added or removed, for example after a pull or in a worktree on another branch, the project counts as not trusted and you are asked again with the new list. An open thread asks as soon as its next Claude session starts, without reopening it. Changes to `CLAUDE.md` or deny and ask rules do not ask again. Trust is checked when a session starts, so skills that appear later (for example after an install or a branch switch mid-session) are not reviewed, and neither are skills a dependency ships behind a link inside a folder Git ignores, such as pnpm's `node_modules` on Linux and macOS, which Claude Code can still load once the agent reads files there. **Revoke** forgets what you trusted. Trust covers the list you reviewed: if the files change while you review it, **Trust project** fails and asks you to review again.
- **Files that are not valid JSON**: Comments and trailing commas are read the way Claude Code reads them. A settings file that cannot be read at all shows in the list as an unreadable file, and the project needs trust for it like for any other entry.
- **Trusted**: Claude runs on the project's folder exactly as Claude Code would.
- **Not trusted, in any mode**: **Full access** does not skip the question. Until you trust the project, the thread starts without the project's skills, slash commands, subagents, hooks, helper commands, MCP servers and environment variables, and says so in the conversation, naming each one it left out. Scheduled tasks, bots and delegated threads start the same way and never wait for an answer. The rest of the two settings files is left out too, except their deny and ask permission rules: allow rules, the default mode, model and plugin settings in them do not apply. Claude Code's scheduled tasks and launch configurations in `.claude` (`scheduled_tasks.json`, `launch.json`) are left out as well. `CLAUDE.md` and the other memory files and rules files still apply, and so do your own Claude Code user settings, hooks and skills. A skill, command or subagent too large or too deep to review (a link loop, for example) is always left out, and so is everything past the first 200 when a project has more. Folders below the project folder are only checked in a Git repository.
- **A project with several folders**: A thread's other folders are open to Claude for reading and editing, but their own skills, slash commands and subagents never load, trusted or not; only the project folder's are reviewed. With a `--settings` file in the launch arguments, Claude asks before it touches those folders.
- **Outside a thread**: Generated commit messages, pull request text and branch names, and the composer's list of slash commands, have no permission mode. They follow trust alone: in a trusted project Claude Code reads the folder as it is, otherwise it leaves out the same things. Plugin commands a project enables in its own settings show in the composer once the project is trusted.
- **When it applies**: Trusting and revoking apply when the next Claude session of a thread starts.
- **Who can trust**: A client that can use the terminal (`terminal:operate`). Agents never trust a project. An administrator can stop projects from being trusted with [`claudeProjectHooks`](./managed-policy.md#other-capabilities).

An untrusted session reads its project configuration from a folder CMDeck writes for it. Claude Code runs your own hooks in that folder and names it in `CLAUDE_PROJECT_DIR`. The project's files are linked into it, so `./scripts/check.sh` and `"$CLAUDE_PROJECT_DIR"/scripts/check.sh` still find the project's script, with two differences:

- It is not a Git repository. A hook of yours that runs `git` in its working directory or in `CLAUDE_PROJECT_DIR` fails there; the hook's input still names the session's real folder as `cwd`.
- Where the machine cannot create links, as on Windows without developer mode, the project's files are not there, and the other files in its `.claude` folder are copies taken when the session started.

## Claude in Chrome

When the [Claude in Chrome extension](https://code.claude.com/docs/en/chrome) is installed in a common Chrome, Edge, Brave, or other Chromium browser profile on the machine that runs Claude, new Claude sessions start with Claude in Chrome on. Ask Claude to use your browser when a task needs your signed-in sites. Claude still uses CMDeck's own browser for normal preview work.

- You need a direct Anthropic `/login` plan. The extension must be on and signed in to the same Claude account. Claude Code keeps Chrome off for API keys, `setup-token`, Bedrock/Vertex, WSL, and organizations that block it. The first connection can ask you to restart your browser.
- CMDeck looks for the extension only on the machine that runs Claude. Claude Code picks the browser it connects to.
- If CMDeck does not find your browser profile, add `--chrome` to **Launch arguments**.
- To turn it off, add `--no-chrome` to **Launch arguments** and restart the session. You can also set `CLAUDE_CODE_ENABLE_CFC=0` in the instance's **Environment variables** or in your user or managed Claude settings. Or turn off **Enabled by default** in Claude Code's `/chrome` menu.
- Turning off **Settings → Browser → Agent browser access** only stops CMDeck from turning it on automatically. Your explicit Claude in Chrome settings still apply. Project settings cannot turn it on.
- Claude acts on sites under your normal Claude permissions. Your permission mode and rules decide when it asks first.

## Amazon Bedrock

Claude Code talks to Bedrock itself; CMDeck only passes it the settings below. CMDeck never reads your AWS files or calls AWS.

1. Sign in with the AWS CLI using a named profile, preferably IAM Identity Center (SSO) or `aws login`, with an [inference-only role](./aws.md#give-agents-an-inference-only-role).
2. In **Settings → Providers**, add a Claude instance and click **Use Amazon Bedrock** on its configuration step. It fills these variables:

| Variable                         | Value                                                               |
| -------------------------------- | ------------------------------------------------------------------- |
| `CLAUDE_CODE_USE_BEDROCK`        | `1`                                                                 |
| `AWS_PROFILE`                    | Your profile name                                                   |
| `AWS_REGION`                     | The Bedrock Region, such as `us-east-1`                             |
| `ANTHROPIC_DEFAULT_OPUS_MODEL`   | Optional: the Bedrock model or inference profile ID to use for Opus |
| `ANTHROPIC_DEFAULT_SONNET_MODEL` | Optional: the same for Sonnet                                       |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL`  | Optional: the same for Haiku                                        |

Rows you leave empty are not saved, and Claude Code uses its own default for them. Without `AWS_REGION`, Claude Code tries `AWS_DEFAULT_REGION`, then the profile's Region, then `us-east-1`.

- **Pin model IDs** so a new Claude Code release does not move you to another model. A cross-Region ID starts with a prefix such as `us.`, `eu.`, `apac.` or `global.`; `global.` models may be processed in any commercial Region.
- **Expiring sign-ins**: set `awsAuthRefresh` in Claude Code's settings to a command such as `aws sso login --profile <name>` and Claude Code runs it when the credentials expire.
- **Bedrock API keys** work too: put a short-term key in `AWS_BEARER_TOKEN_BEDROCK` and mark it **Sensitive**. Short-term keys last up to 12 hours and work in one Region.
- **More options**, such as application inference profiles, service tiers and Guardrails, are set the same way; see [Claude Code on Amazon Bedrock](https://code.claude.com/docs/en/amazon-bedrock). Its `/setup-bedrock` wizard also works.
- **AWS settings stay with the instance**: agents get no `AWS_*` variable (including `AWS_BEARER_TOKEN_BEDROCK`) from the environment CMDeck was started with, only the ones their instance declares. If your Bedrock setup relied on `AWS_PROFILE`, `AWS_REGION` or keys exported in that shell, add them to the instance's **Environment → Variables**. Other variables such as `CLAUDE_CODE_USE_BEDROCK` are still inherited; with no AWS variables of its own, Claude Code then falls back to your default AWS profile and Region.

The instance's status then shows **Amazon Bedrock**. For AWS tools, costs and remote machines, see [AWS](./aws.md).

## OpenRouter and local routers

Create a separate Claude instance with its own config directory (e.g. `~/.claude_openrouter`, after running `/logout` if it had a cached Anthropic login) and set **Environment variables**:

| Variable               | Value                                    |
| ---------------------- | ---------------------------------------- |
| `ANTHROPIC_BASE_URL`   | `https://openrouter.ai/api`              |
| `ANTHROPIC_AUTH_TOKEN` | Your OpenRouter API key (mark Sensitive) |
| `ANTHROPIC_API_KEY`    | Explicitly empty                         |

Add unlisted OpenRouter models via **Add custom model** in the instance settings. See the [OpenRouter Claude Code guide](https://openrouter.ai/docs/cookbook/coding-agents/claude-code-integration) or [Claude Code Router](https://github.com/musistudio/claude-code-router) for local router setup.

**CLIProxyAPI**: To keep Claude's prompt cache working through a [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) hub:

1. Add `t3-code` to `upstream.claude.header-defaults.native-entrypoints` in the hub's config. Without it, the hub rewrites CMDeck's requests, and a thread can write most of its conversation to the cache again.
2. Then add `ENABLE_PROMPT_CACHING_1H=1` to the Claude instance's **Environment variables**. Without it, the cache lasts 5 minutes instead of 1 hour.
