# Workflows

Workflows are durable TypeScript scripts that chain agents, code steps, schedules, webhooks, issue/PR triggers, and human approvals into multi-stage runs that survive server restarts. Each completed step is checkpointed so restarts resume where they left off.

Use a **scheduled task** for a single prompt on a timer or webhook; use a **workflow** for multi-stage pipelines (e.g., triage → fix → approval → release).

## Enable workflows

Workflows are on by default. Turn them off or on again in **Settings → Labs → Workflows** on the server that runs them (or set `"workflowsEnabled"` in `~/.cmdeck/userdata/settings.json` on headless servers). Existing runs pause while disabled and resume when re-enabled.

## Approve workflow files

A workflow file runs inside the server with its full access, so CMDeck runs a new or changed file only after you approve it. Until then the Workflows page shows **Needs approval**: choose **Review**, read the file, and choose **Approve**. Your approval covers those exact contents. Any later edit, by you or an agent, needs approval again, and the last approved version keeps running until then. Saving a file in **Definitions** counts as approving it. Approvals are recorded in the [audit log](./audit-log.md).

Files a workflow imports from disk run with the same access, so each needs approval too: shared helpers, packages in a `node_modules` folder beside your workflows or in your home folder, files a step imports later with `import()` or `require`, and any file in the workflows folder, whatever imports it. No package is exempt. CMDeck bundles its own, and workflows get `T3`, `Effect`, `Schema` and `Option` as globals. A helper outside the workflows folder is listed by its path only, so read it on the server before you approve it. A workflow whose helper is new or edited waits under **Needs approval** with that helper listed for review, and runs again once you approve it. Saving a workflow in **Definitions** that imports an unapproved helper is refused, with the helper named and listed under **Needs approval**: approve it there, then save again. A file a step imports later fails that step and waits for review the same way. Approving needs terminal access to the server.

Workflows cannot import native addons (`.node`) or WebAssembly (`.wasm`) files. Approval covers the code you read, not what that code does once it runs. Anything that loads code by itself is outside the check: a worker thread or child process, `eval` or `vm`, `process.dlopen`, `WebAssembly.compile` or `instantiate` on bytes it read, a `data:` or `blob:` import, changes to `require.cache` or `Module._extensions`, and above all `module.registerHooks`, which can switch the check off for the whole server. Files outside the workflows folder that such code reaches are not checked. Do not approve a workflow that runs code from files an agent can change.

## Ready-made workflows

Add these from the command palette:

- The [Task Runner](./task-runner.md) plans a change, runs it task by task with a check after each, and has another model review it.
- The [Research Lab](./research-lab.md) researches a question in cycles of parallel agents and writes a report.
- The [Code Review](./code-review.md) reviews pull requests with another provider's model, flags risky files, and drafts the review for you to post.
- The [Auto-Improvement](./auto-improvement.md) improves a number your project prints, one checked change at a time, and drafts a pull request you approve.
- The [Ops Mission Control](./ops-mission-control.md) opens one incident thread per alert, counts repeats into it, and runs a fix only after you approve the exact command.

### Update a ready-made workflow

New CMDeck versions can ship improved versions of these files. CMDeck never replaces a file you already added on its own. When yours differs from the version CMDeck ships, the Workflows page lists it under **newer versions**, and the command palette offers **Review the update to** that file. Choose **Review** to see the changes, then:

- **Update preset** replaces your file with the new version. Your file is first copied to the `preset-backups` folder inside your workflows folder, and CMDeck shows where.
- **Keep mine** leaves your file alone and stops offering this version. CMDeck offers again when a later version ships.

CMDeck says whether your file is unchanged since it was added or was edited since. Files added before this check existed show as possibly holding your own changes until they match a shipped version once. Updating needs terminal access to the server.

## Create a workflow

Place `.ts` files in `~/.cmdeck/workflows/` (or the path in `T3CODE_WORKFLOWS`). The server watches the folder and hot-reloads valid edits. When `T3CODE_WORKFLOWS` names one file, its folder counts as the workflows folder, so it must not be the top of a drive or a folder that holds CMDeck itself: workflows there do not run.

- **With an agent (recommended)**: Copy the [`t3-workflows` skill](https://github.com/pingdotgg/t3code/blob/main/skills/t3-workflows/SKILL.md) into your agent's skills folder (e.g. `~/.claude/skills/` or `~/.agents/skills/`) and describe what you want.
- **Directly**: Edit files in `~/.cmdeck/workflows/` or use **Definitions** on the Workflows page (**Open workflows** in the command palette; saving/deleting in the app requires terminal access).

Example (`~/.cmdeck/workflows/release.ts`):

```ts
const { workflow, step, ask, stop, title } = T3;

export default workflow(
  "release",
  { version: 1, payload: Schema.Struct({ name: Schema.String }) },
  Effect.fn(function* (payload) {
    yield* title(`Release ${payload.name}`);
    const notes = yield* step("notes", { returns: Schema.String }, Effect.succeed("3 fixes"));
    const answer = yield* ask("ship", {
      title: `Ship ${payload.name}? ${notes}`,
      choices: ["Ship", "Hold"],
    });
    if (Option.isNone(answer) || answer.value.choice !== "Ship") return yield* stop("held back");
    return { shipped: payload.name };
  }),
);
```

- `T3`, `Effect`, `Schema`, and `Option` are globals—no imports needed.
- Filenames may use letters, digits, `-`, `_`, and `.`. Dot-files and subfolders are ignored (put shared helpers in a subfolder; edits to them reload the workflows that import them).
- **Versioning**: Keep older workflow versions defined while they have unfinished runs; bump `version` to deploy new steps alongside active runs.

## Start a run

Choose **Start** on the Workflows page (or **Start a workflow run** in the command palette), pick the workflow, and type its input as JSON. The server checks the input against the workflow and says what is wrong before anything runs; a run that starts opens in the list. Starting a run needs terminal access to the server, since its agents can run with full access. Agents can also start runs with the `t3_workflow_start` tool, and a terminal with `t3 workflow start`.

## Wait for delegated work

If a later step needs the result of delegated work, give `T3.agent` a `returns` schema. In the `brief`, tell the agent to end its turn while it waits and call `t3_submit_output` when the result arrives.

Choose a `quiet` period longer than the expected wait. With `quiet: "20 minutes"`, the workflow can prompt the agent for a missing result after its thread has been idle for 20 minutes, even if a delegated task is still running. The `timeout: "45 minutes"` timer starts after the first turn launches and includes the wait for the result and any corrections.

Without `quiet`, the workflow asks for a missing result as soon as the turn ends. Without `returns`, the step ignores `quiet` and returns the agent's last message when the first turn completes. If the agent sends no text, CMDeck supplies `Child task completed without an assistant result.` on the workflow server or an empty string in a linked environment.

## CLI commands

```sh
t3 workflow start <name> --input '<json>' --key <key>
t3 workflow start <name> --input-file input.json --key <key>
t3 workflow list [--status paused] [--tag <tag>] [--subject <url or id>]
t3 workflow show <run>
t3 workflow resume <run>
t3 workflow cancel <run> [--reason '<why>']
t3 workflow questions [--kind <kind>]
t3 workflow signal '{"choice":"yes"}' --run <run> --wait <name>
t3 workflow signal '<json>' --workflow <name> --channel <channel>
t3 workflow withdraw --run <run> --wait <name> [--reason '<why>']
t3 workflow hooks
t3 workflow store list
t3 workflow store set <key> '<json>'
t3 workflow store set <key> --value-file value.json
```

Windows PowerShell drops the double quotes inside an argument, so `'{"choice":"yes"}'` reaches the command as `{choice:yes}`. Save the JSON in a file and pass `--input-file` to `start`, or `--value-file` to `signal` and `store set`:

```powershell
'{"choice":"yes"}' | Set-Content value.json -Encoding UTF8
t3 workflow signal --value-file value.json --run <run> --wait <name>
```

- `--key` deduplicates starts across retries and version bumps.
- `signal` answers an open question or wakes a channel wait (signals sent before a channel wait are buffered for 7 days by default).
- `withdraw` cancels an open question so `ask` returns `None`.
- `store` reads/writes shared state persisted between runs.

## Questions, tags, and subjects

- **Question kinds & tags**: Declare `asks: { kindKey: "Label" }` in workflow options and pass `kind` to `ask(...)` to filter open questions under **Needs you** (and `t3 workflow questions --kind <kind>`). Use `tags([...])` to label runs for filtering.
- **Rich choices & links**: Pass `links: [{ label, url }]` and choice objects `{ value, description, requireReason }` to require an explanation before answering. Answers record `answeredAt` and `answeredBy`.
- **Subjects**: Call `subject(issueOrPrOrThreadOrUrl)` (or pass `{ subject }` to `start(...)`) to display and link the target item in run lists, issue/PR views, and `t3 workflow list --subject <url>`. An issue or pull request view, and `--subject`, also show the runs that opened or touched that item, not only the run it is the subject of.

## Concurrency limits

- **Whole-workflow cap**: Set `concurrency: 4` in workflow options.
- **Step pools**: Wrap a section in `within("builders", { limit: 4 }, ...)` (`limit: 1` acts as a lock). Waiting runs show as **Queued** in FIFO order; resumed runs re-acquire their pools first.
- Avoid nesting `within` on the same pool name (or a workflow's own concurrency pool), and avoid holding a lock across `invoke` if the child needs the same pool. Step names starting with `@pool:` are reserved.

## Triggers

- **Schedules**: `every` runs on an interval; `daily` runs at a local time of day (skipped if missed by >10 minutes while offline).
- **Webhooks**: Run `t3 workflow hooks` to get each hook's secret path (prepend your server URL). Deduplicates retries by delivery header (e.g. `X-GitHub-Delivery`), rejects bodies >1 MiB, and rate-limits to 60 runs/min (`429`). Blocked if managed policy disables webhooks.
- **Issues & PRs**: Triggers automatically on new issues or PRs via **Settings → Source control & issues** (polled ~every minute; only items opened after the workflow first loads).

## Follow runs, agent threads, and failures

Open **Open workflows** from the command palette (web/desktop). **Needs you** lists the questions waiting on you and moves to the next one once you answer; **All runs** lists recent runs, along with any older ones that still need you. Either way, pick a run to answer its question right there (press a number, then Enter), open its linked issue or pull request with L, read its steps and agent threads, or resume or cancel it. J and K move through the list.

- **Agent steps**: Each `agent` step runs in a regular thread (hidden from sidebar lists) that you can open live from the run. Supports custom `workspace`, `runtimeMode`, `interactionMode`, `title`, typed `returns`, and [linked environments](./remote-access.md#link-another-environment).
- **Retries & pausing**: Failed code steps auto-retry after 5, 20, and 80 minutes (or immediately on **Resume**). Failed or timed-out agent steps pause for manual resume (offline-start failures auto-retry). Cancelling stops active agent turns and child runs permanently.
- **Skipped runs**: Up to 500 skipped top-level runs are kept per workflow (configurable via **Settings → Labs → Skipped runs kept** or `"workflowSkippedRunsKept"` in `settings.json`).
- **Always-on requirement**: Runs only advance while the server that started them is online.
