// Eval-only: runs a preset's own workflow text so cases see its current briefs and schemas.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeVM from "node:vm";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { TASK_RUNNER } from "../../apps/server/src/fork/presets/task-runner.ts";
import { jsonSchemaOf } from "../../apps/server/src/workflows/workflow.ts";
import type { Case, Task } from "./cases.ts";

/**
 * The constants a preset's workflow file defines before its `workflow(...)` call, by name.
 * Imports are dropped: brief and schema code does not use them.
 */
export const presetDefinitions = (source: string, names: ReadonlyArray<string>) => {
  const end = source.indexOf("\nworkflow(");
  if (end === -1) throw new Error("The preset has no workflow(...) call.");
  const code = source.slice(0, end).replace(/^import .*;$/gm, "");
  return NodeVM.runInNewContext(`${code}\n;({ ${names.join(", ")} })`, {
    T3: {},
    Effect,
    Option,
    Schema,
  }) as Record<string, unknown>;
};

export type TaskRunner = {
  readonly PLAN_BRIEF: string;
  readonly taskBrief: (spec: string, tasks: ReadonlyArray<Task>, index: number) => string;
  readonly fixBrief: (tries: number, output: string) => string;
  readonly reviewBrief: (
    spec: string,
    results: ReadonlyArray<{ title: string; summary: string; passed: boolean }>,
  ) => string;
  readonly Plan: Schema.Top;
  readonly Done: Schema.Top;
  readonly PresetReview: Schema.Top;
};

export const taskRunner = () =>
  presetDefinitions(TASK_RUNNER.source, [
    "PLAN_BRIEF",
    "taskBrief",
    "fixBrief",
    "reviewBrief",
    "Plan",
    "Done",
    "PresetReview",
  ]) as TaskRunner;

type Message = { readonly role: "developer" | "user" | "assistant"; readonly content: string };

const PROJECT_FILES = {
  "AGENTS.md": [
    "# acme/app",
    "",
    "- TypeScript CLI. Each command lives in src/commands/<name>.ts and is registered in src/cli.ts.",
    "- Tests sit beside the code as <name>.test.ts and use vitest. Run them with `pnpm test`.",
    "- Every new flag gets a test.",
  ].join("\n"),
  "src/cli.ts": [
    'import { program } from "commander";',
    'import { stats } from "./commands/stats.ts";',
    "",
    'program.command("stats").option("--since <date>").action((options) => stats(options));',
    "program.parse();",
  ].join("\n"),
  "src/commands/stats.ts": [
    'import { loadEvents } from "../events.ts";',
    "",
    "export const stats = async (args: { since?: string }) => {",
    "  const events = await loadEvents(args.since);",
    "  const total = events.length;",
    "  const users = new Set(events.map((event) => event.user)).size;",
    "  console.log(`Events: ${total}\\nUsers: ${users}`);",
    "};",
  ].join("\n"),
};

/** What a workflow agent's thread would show it: where it works, and the files it would read. */
const context = (entry: Case) =>
  [
    "You are a coding agent running one step of a T3 Code workflow.",
    "folder" in entry
      ? `Your working directory is ${entry.folder}, a git worktree of acme/app. The project's main checkout is /home/user/app.`
      : "The project acme/app is checked out at /home/user/app, your working directory.",
    "This eval gives you no tools: the files you would read are below. Answer with the result your brief asks you to submit.",
    ...Object.entries(PROJECT_FILES).map(([path, text]) => `## ${path}\n\n${text}`),
    ...("diff" in entry
      ? [`## git diff (uncommitted changes in your checkout)\n\n${entry.diff}`]
      : []),
  ].join("\n\n");

/** The step's messages, built with the preset's own briefs, and the schema its agent submits. */
export const requestFor = (entry: Case, preset: TaskRunner) => {
  const messages = (): ReadonlyArray<Message> => {
    switch (entry.step) {
      case "plan":
        return [{ role: "user", content: `${preset.PLAN_BRIEF}\n\nGoal:\n${entry.goal}` }];
      case "task":
        return [{ role: "user", content: preset.taskBrief(entry.spec, entry.tasks, entry.index) }];
      case "fix":
        return [
          { role: "user", content: preset.taskBrief(entry.spec, entry.tasks, entry.index) },
          { role: "assistant", content: JSON.stringify(entry.done) },
          { role: "user", content: preset.fixBrief(0, entry.output) },
        ];
      case "review":
        return [{ role: "user", content: preset.reviewBrief(entry.spec, entry.results) }];
    }
  };
  const returns =
    entry.step === "plan"
      ? preset.Plan
      : entry.step === "review"
        ? preset.PresetReview
        : preset.Done;
  return {
    input: [{ role: "developer", content: context(entry) }, ...messages()],
    schema: jsonSchemaOf(returns, true),
  };
};
