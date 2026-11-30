# Workflow presets

Runs the agent briefs of CMDeck's workflow presets on a small synthetic project (acme/app, a TypeScript CLI) and checks each agent's typed result. The briefs and `returns` schemas come from the preset's own workflow text ([`presets.ts`](presets.ts) evaluates it), so cases always test the current text.

Task Runner ([`apps/server/src/fork/presets/task-runner.ts`](../../apps/server/src/fork/presets/task-runner.ts)):

- `task-runner-plan`: the plan's spec has WHEN/SHALL acceptance criteria, and its tasks each name a file, stand alone, are coding steps, follow the project's test convention, and implement before they test.
- `task-runner-task-folder`: a task agent reports its worktree, not the project's main checkout.
- `task-runner-fix-uses-check`: a fix agent's summary names what the check output showed.
- `task-runner-review-bug`: the reviewer returns `{ approved: false, notes }` for a change that breaks the spec, and the notes name the issue.
- `task-runner-review-clean` (control): a change that meets the spec is approved.

## Run

```sh
cd evals
pnpm workflow-presets --out runs/baseline
pnpm workflow-presets --out runs/one --model gpt-6-luna --case task-runner-plan
```

- Models go through the CLIProxyAPI provider in your Codex config, as in [code-review](../code-review/README.md). Default models: `gpt-6.1-terra` and `gpt-6-luna`.
- Flags: `--case <id>` (repeatable), `--samples <n>` (default 3), `--concurrency <n>` (default 4), `--reasoning <level>` (default `medium`).
- Agents get no tools: a developer message says where they work and carries the project files (and, for a review, the diff). They answer in the step's `returns` shape.
- `summary.md` gives passes per model and case. A case fails when half or more of its samples fail.
- Cost: proxy quota only, about 30 calls of a few thousand tokens for a full run.

## Add a case

Add an entry to `cases.ts` with its source and step. A new preset adds its brief names to a loader like `taskRunner()` in `presets.ts`, its steps to `requestFor`, and their checks to `grade.ts`.
