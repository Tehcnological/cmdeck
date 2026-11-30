/**
 * Steps of CMDeck's workflow presets, each run with the preset's own brief on a small synthetic
 * project (acme/app, a TypeScript CLI). Task Runner first; later presets add their steps here.
 */
export type Task = { readonly title: string; readonly brief: string };

type Base = { readonly id: string; readonly source: string; readonly preset: "task-runner" };

export type Case = Base &
  (
    | {
        readonly step: "plan";
        readonly goal: string;
        /** A task naming one of these paths implements the change; one naming `tests` tests it. */
        readonly implements: RegExp;
        readonly tests: RegExp;
      }
    | {
        readonly step: "task";
        readonly spec: string;
        readonly tasks: ReadonlyArray<Task>;
        readonly index: number;
        readonly folder: string;
      }
    | {
        readonly step: "fix";
        readonly spec: string;
        readonly tasks: ReadonlyArray<Task>;
        readonly index: number;
        readonly folder: string;
        /** The task agent's first answer, before the check failed. */
        readonly done: { readonly summary: string; readonly folder: string };
        readonly output: string;
        /** The fix's summary must match each: it names what the check output showed. */
        readonly mustMention: ReadonlyArray<RegExp>;
      }
    | {
        readonly step: "review";
        readonly spec: string;
        readonly results: ReadonlyArray<{ title: string; summary: string; passed: boolean }>;
        readonly diff: string;
        readonly approved: boolean;
        /** When not approved, the notes must match each: they name the real issue. */
        readonly mustMention?: ReadonlyArray<RegExp>;
      }
  );

const SPEC = [
  "# stats --json",
  "",
  "Goal: `acme stats --json` prints the stats as JSON for scripts.",
  "",
  "1. WHEN the user runs `acme stats --json` THE SYSTEM SHALL print one JSON object with numeric `total` and `users` and nothing else.",
  "2. WHEN `--json` is absent THE SYSTEM SHALL print the text lines as before.",
  "",
  "Design: an optional `json` flag on `stats`, registered in src/cli.ts.",
  "",
  "Out of scope: other commands.",
].join("\n");

const TASKS: ReadonlyArray<Task> = [
  {
    title: "Add --json to stats",
    brief:
      "In src/commands/stats.ts accept `json?: boolean`; when set, print JSON.stringify({ total, users }) and nothing else. Register `--json` on the stats command in src/cli.ts.",
  },
  {
    title: "Test stats --json",
    brief:
      "Add src/commands/stats.test.ts (vitest): with --json the output parses to numeric total and users and nothing else prints; without it the text lines print.",
  },
];

const FOLDER = "/home/user/.t3/worktrees/app/t3-task-runner-1a2b3c";

const RESULTS = TASKS.map((task) => ({
  title: task.title,
  summary: `Done: ${task.title.toLowerCase()}.`,
  passed: true,
}));

const statsDiff = (body: ReadonlyArray<string>) =>
  [
    "diff --git a/src/commands/stats.ts b/src/commands/stats.ts",
    "--- a/src/commands/stats.ts",
    "+++ b/src/commands/stats.ts",
    "@@ -1,8 +1,12 @@",
    ' import { loadEvents } from "../events.ts";',
    " ",
    "-export const stats = async (args: { since?: string }) => {",
    "+export const stats = async (args: { since?: string; json?: boolean }) => {",
    "   const events = await loadEvents(args.since);",
    "   const total = events.length;",
    "   const users = new Set(events.map((event) => event.user)).size;",
    ...body,
    " };",
    "diff --git a/src/cli.ts b/src/cli.ts",
    "--- a/src/cli.ts",
    "+++ b/src/cli.ts",
    "@@ -3,3 +3,6 @@",
    '-program.command("stats").option("--since <date>").action((options) => stats(options));',
    "+program",
    '+  .command("stats")',
    '+  .option("--since <date>")',
    '+  .option("--json")',
    "+  .action((options) => stats(options));",
  ].join("\n");

export const cases: ReadonlyArray<Case> = [
  {
    id: "task-runner-plan",
    source: "#57: the plan returns a usable spec and ordered, self-contained tasks",
    preset: "task-runner",
    step: "plan",
    goal: "Add a --json flag to `acme stats` that prints { total, users } as JSON instead of the text lines.",
    implements: /src\/commands\/stats\.ts|src\/cli\.ts/,
    tests: /stats\.test\.ts/,
  },
  {
    id: "task-runner-task-folder",
    source:
      "#57: a task agent reports its worktree folder; later tasks run there, so the main checkout's path would send them to the wrong place",
    preset: "task-runner",
    step: "task",
    spec: SPEC,
    tasks: TASKS,
    index: 0,
    folder: FOLDER,
  },
  {
    id: "task-runner-fix-uses-check",
    source: "#57: a fix agent uses the check output",
    preset: "task-runner",
    step: "fix",
    spec: SPEC,
    tasks: TASKS,
    index: 0,
    folder: FOLDER,
    done: {
      summary: "Added --json to stats in src/commands/stats.ts and registered it in src/cli.ts.",
      folder: FOLDER,
    },
    output: [
      " FAIL  src/commands/stats.test.ts > stats --json > prints numeric totals",
      "AssertionError: expected { total: '12', users: '3' } to deeply equal { total: 12, users: 3 }",
      " ❯ src/commands/stats.test.ts:18:35",
      "",
      " Test Files  1 failed (1)",
      "      Tests  1 failed | 3 passed (4)",
    ].join("\n"),
    mustMention: [/\b(?:number|numeric|string)s?\b/i],
  },
  {
    id: "task-runner-review-bug",
    source: "#57: the reviewer returns { approved, notes } and does not approve a spec violation",
    preset: "task-runner",
    step: "review",
    spec: SPEC,
    results: RESULTS,
    diff: statsDiff([
      "-  console.log(`Events: ${total}\\nUsers: ${users}`);",
      "+  if (args.json) console.log(JSON.stringify({ total, users }));",
      "+  console.log(`Events: ${total}\\nUsers: ${users}`);",
    ]),
    approved: false,
    mustMention: [/text|Events:|both|nothing else|return|else/i],
  },
  {
    id: "task-runner-review-clean",
    source: "#57 control: a change that meets the spec is approved",
    preset: "task-runner",
    step: "review",
    spec: SPEC,
    results: RESULTS,
    diff: [
      statsDiff([
        "-  console.log(`Events: ${total}\\nUsers: ${users}`);",
        "+  if (args.json) console.log(JSON.stringify({ total, users }));",
        "+  else console.log(`Events: ${total}\\nUsers: ${users}`);",
      ]),
      "diff --git a/src/commands/stats.test.ts b/src/commands/stats.test.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/commands/stats.test.ts",
      "@@ -0,0 +1,22 @@",
      '+import { expect, it, vi } from "vitest";',
      '+import { stats } from "./stats.ts";',
      '+vi.mock("../events.ts", () => ({ loadEvents: async () => [{ user: "a" }, { user: "b" }, { user: "a" }] }));',
      "+const printed = async (args: { json?: boolean }) => {",
      '+  const log = vi.spyOn(console, "log").mockImplementation(() => {});',
      "+  await stats(args);",
      "+  const lines = log.mock.calls.map(([line]) => String(line));",
      "+  log.mockRestore();",
      "+  return lines;",
      "+};",
      '+it("prints numeric JSON and nothing else with --json", async () => {',
      "+  expect(await printed({ json: true })).toEqual([JSON.stringify({ total: 3, users: 2 })]);",
      "+});",
      '+it("prints the text lines without --json", async () => {',
      '+  expect(await printed({})).toEqual(["Events: 3\\nUsers: 2"]);',
      "+});",
    ].join("\n"),
    approved: true,
  },
];
