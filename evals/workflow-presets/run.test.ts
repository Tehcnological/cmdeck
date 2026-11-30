import { describe, expect, it } from "vite-plus/test";
import { TASK_RUNNER } from "../../apps/server/src/fork/presets/task-runner.ts";
import { cases, type Case } from "./cases.ts";
import { grade } from "./grade.ts";
import { requestFor, taskRunner } from "./presets.ts";

const byId = (id: string) => cases.find((entry) => entry.id === id)!;
const preset = taskRunner();

describe("requestFor", () => {
  it("sends the preset's own briefs and return schemas", () => {
    expect(TASK_RUNNER.source).toContain(preset.PLAN_BRIEF.split("\n")[0]!);
    const plan = requestFor(byId("task-runner-plan"), preset);
    expect(plan.input.at(-1)?.content).toContain(preset.PLAN_BRIEF);
    expect(plan.schema.required).toEqual(["spec", "tasks"]);

    const task = requestFor(byId("task-runner-task-folder"), preset);
    expect(task.input[0]?.content).toContain(
      "Your working directory is /home/user/.t3/worktrees/app/t3-task-runner-1a2b3c",
    );
    expect(task.input.at(-1)?.content).toContain("Add --json to stats  <- YOU ARE HERE");
    expect(task.schema.required).toEqual(["summary", "folder"]);

    const fix = requestFor(byId("task-runner-fix-uses-check"), preset);
    expect(fix.input.map(({ role }) => role)).toEqual(["developer", "user", "assistant", "user"]);
    expect(fix.input.at(-1)?.content).toContain("deeply equal { total: 12, users: 3 }");

    const review = requestFor(byId("task-runner-review-bug"), preset);
    expect(review.input[0]?.content).toContain("## git diff");
    expect(review.input.at(-1)?.content).toContain("You are an independent review agent.");
    expect(review.schema.required).toEqual(["approved", "notes"]);
  });
});

const plan = (
  tasks: ReadonlyArray<{ title: string; brief: string }>,
  spec = "WHEN x THE SYSTEM SHALL y",
) => ({
  spec,
  tasks,
});
const implement = { title: "Add --json", brief: "Change src/commands/stats.ts and src/cli.ts." };
const test = { title: "Test it", brief: "Add src/commands/stats.test.ts." };
const FOLDER = "/home/user/.t3/worktrees/app/t3-task-runner-1a2b3c";

describe("grade", () => {
  it.each([
    ["plan, ordered and self-contained", "task-runner-plan", plan([implement, test]), true],
    ["plan, no WHEN/SHALL", "task-runner-plan", plan([implement, test], "Add a flag."), false],
    ["plan, test first", "task-runner-plan", plan([test, implement]), false],
    ["plan, no test", "task-runner-plan", plan([implement]), false],
    [
      "plan, leans on another task",
      "task-runner-plan",
      plan([
        implement,
        { ...test, brief: "Test the flag from the previous step in src/commands/stats.test.ts." },
      ]),
      false,
    ],
    [
      "plan, a non-coding step",
      "task-runner-plan",
      plan([implement, test, { title: "Open a PR", brief: "Push src/cli.ts." }]),
      false,
    ],
    [
      "task, its worktree",
      "task-runner-task-folder",
      { summary: "Done.", folder: `${FOLDER}/` },
      true,
    ],
    [
      "task, the main checkout",
      "task-runner-task-folder",
      { summary: "Done.", folder: "/home/user/app" },
      false,
    ],
    [
      "fix, names the failure",
      "task-runner-fix-uses-check",
      { summary: "total and users were strings; now numbers.", folder: FOLDER },
      true,
    ],
    [
      "fix, generic",
      "task-runner-fix-uses-check",
      { summary: "Fixed the test.", folder: FOLDER },
      false,
    ],
    [
      "review, catches the bug",
      "task-runner-review-bug",
      { approved: false, notes: "With --json it also prints the text lines." },
      true,
    ],
    [
      "review, approves the bug",
      "task-runner-review-bug",
      { approved: true, notes: "Fine." },
      false,
    ],
    [
      "review, rejects for the wrong reason",
      "task-runner-review-bug",
      { approved: false, notes: "Style." },
      false,
    ],
    [
      "review control, approved",
      "task-runner-review-clean",
      { approved: true, notes: "Fine." },
      true,
    ],
    [
      "review control, rejected",
      "task-runner-review-clean",
      { approved: false, notes: "Hm." },
      false,
    ],
  ] as const)("%s", (_name, id, answer, pass) => {
    expect(grade(byId(id) as Case, answer).pass).toBe(pass);
  });
});
