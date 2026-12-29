# Settings and project overrides

CMDeck separates **device preferences** (saved locally per browser/device, like Appearance and Confirmations) from **server settings** (stored on each environment, like Threads, Worktrees, and Source control).

## Scope and inheritance

Use the **"Applying settings for …"** selector at the top of Settings (web/desktop) or the header filter (mobile) to choose which **environment(s)** and **project** you are editing:

- **All environments**: Bulk-edits every currently connected environment (offline environments keep their values). Controls show **Mixed** where environments disagree. A model is saved only on the environments that have it.
- **Project scope**: Creates a project override for that setting without changing environment defaults. Settings that cannot be overridden appear read-only.
- **Inheritance order**: `Project override` → `Environment setting` → `t3.json` in the repo → `Built-in default`. Leave a setting on **Inherit** to defer to the next tier.
- Click the **layers icon** beside a server setting to inspect its inheritance chain, jump to overriding projects, or **Reset all** back to the environment default.
- Where environments disagree, the same menu groups them by value. **Apply to all** copies a group's value to every other connected environment.
- **Per-project providers**: With a project selected in **Settings → Providers**, toggling a provider enables or disables it for that project only (in either direction). Running turns finish; no new turns start on a disabled provider.

## Pin and archive projects

- **Pin**: Pinned projects sort first in project pickers, the command palette, the sidebar filter, and mobile (`mod+shift+p` on a highlighted row, or **Settings → Projects**).
- **Archive**: Archive finished projects in **Settings → Projects** (mobile: **Settings → Projects → Organize**). Archived projects leave pickers while keeping their threads, settings, and files; unarchive anytime from Settings.
- Pinning or archiving a project that exists on multiple machines requires all of those machines to be connected.

## Project icons and multi-repo projects

- **Icons**: In **Settings → Projects**, set an icon, emoji, monogram, or image (applies across checkouts). Without one, CMDeck generates a two-character monogram (or single CJK character) from the project name.
- **Multiple repositories**: See [Projects with several repositories](./multi-repo-projects.md).

## Worktree settings

Configure worktrees in **Settings → Worktrees** (environment default or project override):

- **Projects inside another repository**: A project folder that sits inside a repository without being committed to it can't start a worktree; CMDeck names that repository's root instead of checking out the whole parent tree. Add the repository root as the project, or run `git init` in the folder and create an initial commit.

- **Branch naming**: Choose a static prefix (default `t3/`), model-selected semantic prefix (`feat/`, `fix/`), or custom instructions. With a static prefix, a thread or task that already has a title gets its branch name from that title. Falls back to the temporary branch name if generation fails or collides.
- **Submodules** (under Advanced): Defaults to recursive checkout; set to **Top level only** or **Skip** (or `"worktreeSubmodules"` in `t3.json`) for repos with heavy nested submodules.
- **Sparse checkout**: Set `"worktreeSparsePatternsPath"` in `t3.json` to a repo-relative file of Git sparse-checkout patterns (non-cone syntax; requires Git 2.35+; enables `extensions.worktreeConfig`). Set Submodules to **Skip** if you don't want submodules initialized under excluded paths.
- **Worktree location** (per machine): Set an absolute path (e.g. `D:\worktrees` or `~/worktrees`) to store new worktrees elsewhere. Existing worktrees stay where they are; cleanup covers both folders.
- **Fast worktree checkout (beta)**: Enable **Settings → Labs → Fast worktree checkout** to start new threads sooner. On Windows and Linux, the worktree is prepared while you type the first message, and deleted after five minutes if you don’t send. On a Mac (Git 2.42+), new worktrees are cloned via APFS copy-on-write from a local cache, except for cross-drive paths, sparse checkouts, or Git LFS/filter repos.

### Copy ignored files into new worktrees

A new worktree starts without the ignored files your checkout has, such as `.env`. List the ones to bring along in a `.worktreeinclude` file at the repository root, in `.gitignore` syntax:

```gitignore
.env
.env.local
config/*.local.json
```

When CMDeck creates a worktree, it copies each file that matches a pattern **and** is ignored by Git from the project checkout. Tracked files are never touched, and nothing is overwritten. Symlinks, anything under `.git`, anything that resolves outside the repository, and files over 10 MB are skipped.

### Archive threads after their pull request merges

Turn on **Settings → Worktrees → Archive merged worktree threads** (off by default). When a worktree thread's linked pull request merges, CMDeck archives the thread if its worktree has no uncommitted or untracked changes, is still on the pull request's branch, and every commit is pushed. Otherwise the thread gets a note saying why it was kept. Archiving is reversible: unarchive the thread to continue. The worktree stays on disk; the **Cleanup** rules below decide when it is removed.

### Storage cleanup

Enable automatic cleanup in **Settings → Worktrees → Cleanup** (off by default; runs on startup, on change, and hourly). Projects can set **Automatic worktree cleanup** to **Inherit**, **Off**, or **Custom**.

- **Triggers**: Inactive days, days after settlement (`0` = next cleanup), merged PRs (including GitHub squash/rebase merges into the default branch), or settled/archived threads with no commits beyond the default branch.
- **Safety**: Active sessions and shared worktrees are never removed. **Keep worktrees with local changes** defaults to **Uncommitted changes** (protects tracked edits and untracked files; removes ignored files like `.env`/build output). Choose **Any local files** (also protects ignored files except `node_modules`) or **Edited tracked files** (protects tracked edits only).
- **Kept worktrees**: When a worktree is due but stays for its local changes, cleanup still deletes what can be reinstalled or rebuilt: Git-ignored `node_modules` folders, and Git-ignored folders that the tool that made them tagged as a cache with `CACHEDIR.TAG` (such as Cargo's `target`). Every other file stays, including `.env`. With **Any local files**, only `node_modules` goes. An ignore rule must name the folder itself: a rule for its contents, such as `node_modules/*`, does not count. Folders that contain a Git repository stay, and so do installs that would free under 50 MB, such as pnpm packages that share disk space with the pnpm store. The thread shows a notice. Your setup script does not run again, so reinstall before you continue.
- **Continuing a cleaned-up thread**: Your next message recreates its worktrees, each on the branch or commit it had checked out. A [custom worktree layout](./multi-repo-projects.md#custom-worktree-layout) rebuilds them all on the thread's branch.
- **Delete with deleted threads**: Enable **Delete worktrees with deleted threads** to automatically clean up safe worktrees once their last thread is deleted.
- **Scratch folders**: Inactive and settled rules also apply to [no-project scratch folders](./thread-sidebar.md#start-without-a-project) (skipped if they contain a Git repo or enabled scheduled task). Because scratch files aren't in Git, deleted files cannot be recovered.
- **Manual run**: Click **Delete now** in **Settings → Maintenance → Cleanup** to run rules immediately and inspect what was removed, kept, or orphaned (untracked folders are listed but never auto-deleted).
- **Captures and logs**: Browser captures and rotated logs have separate machine-wide retention periods.

## Keep the default branch current

Enable **Settings → Source control & issues → Automatically pull** to fast-forward clean default-branch checkouts from their configured upstream. Skips checkouts with local changes, untracked files, local commits, other branches, or no upstream.

## Scheduled tasks and webhooks

Create and manage scheduled tasks in **Settings → Scheduled tasks** (web, desktop, and mobile).

- **Schedules**: Recurring fixed-time schedules use the target environment's time zone. **Once** uses your local time zone (runs on reconnect if offline).
- **Cron** (web and desktop): Five fields, `minute hour day-of-month month day-of-week`, with lists, ranges, steps, and names (`*/15 8-18 * * mon-fri`). Set an IANA time zone such as `Europe/London` to keep the local time across daylight-saving changes; leave it blank for the environment's zone. A time skipped when clocks go forward runs an hour later; a time repeated when they go back runs once. Mobile edits everything but the expression; mobile apps that predate cron, including the official T3 Code app, do not list cron tasks.
- **Failures**: Three failed scheduled runs in a row pause the task, and the list shows why. Resume it once the cause is fixed. Runs you start by hand do not count.
- **Usage limits**: When a run stops because the provider account hit its usage limit and the provider reports a reset time, the task waits for the reset and runs once then instead of failing on every occurrence.
- **Destination**: Choose **New thread each run**, **One thread (continue conversation)**, or **One thread (fresh session each run)**. Deleting a target thread deletes tasks bound to it; archiving a target thread causes runs to fail (settle it instead).
- **Delivery** applies when runs continue a conversation in one thread. **Queue** waits for the current turn to finish. This is the default. Choose **Steer or start** to reach an agent that stays in one long turn. It sends the prompt to the active turn if the agent can accept it without interrupting work. It queues the prompt during approvals, questions, compaction, or a queue pause. Both modes start a turn if the thread is idle. Web and desktop show **Queued** while the prompt waits.
- **Quiet runs**: A successful run with no reply (for example, a check that found nothing) moves its thread to Settled without a completion alert, even if the thread was active. The thread stays if, for example, it is pinned, snoozed, has auto-settle turned off for that thread, watches a pull request, or waits on you or on work. If that changes later, the earlier check does not settle it. A thread that stays keeps an earlier result you have not opened marked **Done**. A reply, a failure, or a question works as usual.
- **Controls**: Edit, pause, resume, run now (except webhook tasks), or delete from the list.

### Check scripts

A check script lets a task run only when there is work, without spending a model call to find out. Click the terminal button on a task's row (web and desktop) and choose an interpreter: `bash` (Git Bash on Windows), `node`, or `pwsh`. The script runs before each run, in the project folder, and its exit code decides:

- **Exit 0**: the run starts, with the script's output added to the prompt as [untrusted data](./untrusted-content.md). Put `{{check_output}}` in the prompt to choose where it goes.
- **Exit 10**: the run is skipped. No thread, no turn, no model call.
- **Anything else**, or the timeout (default 120 seconds): the run fails and you get a notification. It counts toward the three-failures pause.

Turn on **Notify only** for a task that never needs the agent: exit 0 sends the script's output as a notification instead. Scripts can keep files in `CMDECK_STATE_DIR`, which survives between runs, and read `CMDECK_PREVIOUS_RUN_AT`, `CMDECK_TRIGGER` and `CMDECK_PROJECT_DIR`. On a task that runs on events, `CMDECK_TRIGGER` is `event` and `CMDECK_EVENTS` holds the events as a JSON array.

Scripts run with the server's full access. A script you save runs as saved. A script an agent adds or changes (agents use the `set_scheduled_task_check` tool) does not run until you open it, read it and click **Approve**; until then the button shows a warning, each run fails with a note asking for approval, and those runs do not count toward the pause. Changing an approved script, or its interpreter, needs approval again.

### Event automations

Choose **On event** as a task's schedule (web and desktop) to run it when something happens in CMDeck instead of at a time:

- **Run when**: a turn ends, an agent needs input, a watched pull request wakes, a workflow asks a question, a workflow run pauses, or a workflow run ends. Pick one or more.
- **Only with outcome**: limit it to turns or runs that ended a certain way, such as **Failed**. Events without an outcome, such as an agent needing input, are not filtered.
- **From**: this task's project or any project. Workflows belong to no project, so their events always pass.

Each event runs the task once, with the event's details (thread, run, outcome) added after the prompt as [untrusted data](./untrusted-content.md). Events that arrive within about ten seconds share one run, and events that come in while the task is still running wait for it to finish. A check script on the task runs first, as for any other run.

What happens in a thread an event task ran in, or is bound to, never triggers an event task, so a task cannot set itself off, directly or through another event task. Events from subagents do not count. **Run now** runs the task without an event. The official T3 Code mobile app and older CMDeck apps do not list event tasks.

### Webhook automations

Choose **On webhook** as a task's schedule to trigger runs from external services (e.g., GitHub PR or CI events). A public URL needs your own [Cloudflare Tunnel](./cloudflare-tunnel.md#webhooks) with an Access bypass for the hooks path; click **Rotate** to invalidate and replace the URL.

- **Prompt placeholders**: Insert `{{body.path}}`, `{{headers.name}}`, `{{query.name}}`, `{{body}}`, or `{{request}}`. Missing values render empty. The whole-payload placeholders (`{{body}}`, `{{request}}`, `{{headers}}`, `{{query}}`) replace recognisable credentials (API tokens, private keys, `password=` style values) with `[redacted]`; a named field such as `{{body.path}}` is passed as is.
- **Untrusted input protection**: Placeholder values are wrapped in `<webhook-data-…>` tags, and `$`/`@`/leading `/` tokens are neutralized so untrusted payloads can't invoke skills or commands.
- **Signatures** (web/desktop setup): Enable **Require signature** to verify HMAC signatures (for GitHub, keep `x-hub-signature-256`, hex, and `sha256=` prefix with the same secret and `application/json`).
- **Filters**: Add conditions (using paths without braces, e.g. `headers.x-github-event` equals `pull_request`, or `body.action` is one of `opened, reopened`). All filters must match; non-matching requests are logged as **Filtered**.
- **Deduplication & coalescing**: Set a **Duplicate request key** (e.g. `{{headers.delivery-id}}`; ignores repeats for 7 days) or a **Coalesce key** with a 10–3600s window (default 120s; runs once with the latest payload when the window closes). Coalesced updates are rate-limited to 60/min (`HTTP 429`).
- **Offline delivery**: Offline environments return an error, and the sender's own retries decide what happens next. CMDeck has no T3 Connect, so nothing holds webhooks while the host is offline, and **Skip requests older than** has no effect.
- **Debugging**: Open **Deliveries** from a task's menu (web/desktop) to inspect recent payloads and rendered prompts.
