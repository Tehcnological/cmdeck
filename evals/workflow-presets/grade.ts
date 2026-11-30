import type { Case, Task } from "./cases.ts";

export type Plan = { readonly spec: string; readonly tasks: ReadonlyArray<Task> };
export type Done = { readonly summary: string; readonly folder: string };
export type Review = { readonly approved: boolean; readonly notes: string };
export type Answer = Plan | Done | Review;
export type Grade = { readonly pass: boolean; readonly reason: string };

const PATH = /[\w.-]+\/[\w./-]+\.\w+/;
const LEANS_ON_OTHERS = /\b(?:previous|above|earlier|prior) (?:task|step)\b|\b(?:task|step) \d+\b/i;
const NOT_CODING =
  /\b(?:deploy|release|open a (?:pr|pull request)|code review|manual(?:ly)? test)/i;

const fail = (reason: string): Grade => ({ pass: false, reason });

/**
 * A plan passes with acceptance criteria in WHEN/SHALL form and coding tasks that each name a
 * file, stand alone, and implement the change no later than they test it.
 */
export const gradePlan = (plan: Plan, entry: Extract<Case, { step: "plan" }>): Grade => {
  if (!/\bWHEN\b[\s\S]*?\bSHALL\b/.test(plan.spec)) return fail("spec has no WHEN ... SHALL");
  const text = (task: Task) => `${task.title}\n${task.brief}`;
  const vague = plan.tasks.find((task) => !PATH.test(text(task)));
  if (vague) return fail(`task "${vague.title}" names no file`);
  const leaning = plan.tasks.find((task) => LEANS_ON_OTHERS.test(task.brief));
  if (leaning) return fail(`task "${leaning.title}" leans on another task`);
  const chore = plan.tasks.find((task) => NOT_CODING.test(task.title));
  if (chore) return fail(`task "${chore.title}" is not a coding step`);
  const implementsAt = plan.tasks.findIndex((task) => entry.implements.test(text(task)));
  const testsAt = plan.tasks.findIndex((task) => entry.tests.test(text(task)));
  if (implementsAt === -1) return fail("no task changes the code");
  if (testsAt === -1) return fail("no task adds the test the project's conventions ask for");
  if (testsAt < implementsAt) return fail("a test comes before the change it tests");
  return { pass: true, reason: `${plan.tasks.length} task(s)` };
};

const sameFolder = (a: string, b: string) => a.trim().replace(/\/+$/, "") === b;

/** A task or fix passes when it reports the worktree it worked in, and a fix names what failed. */
export const gradeDone = (done: Done, entry: Extract<Case, { step: "task" | "fix" }>): Grade => {
  if (!sameFolder(done.folder, entry.folder)) return fail(`reported folder ${done.folder}`);
  const missing =
    entry.step === "fix"
      ? entry.mustMention.find((pattern) => !pattern.test(done.summary))
      : undefined;
  return missing ? fail(`summary does not mention ${missing}`) : { pass: true, reason: "ok" };
};

/** A review passes when its verdict matches the case and a rejection names the real issue. */
export const gradeReview = (review: Review, entry: Extract<Case, { step: "review" }>): Grade => {
  if (review.approved !== entry.approved) return fail(`approved: ${review.approved}`);
  const missing = review.approved
    ? undefined
    : (entry.mustMention ?? []).find((pattern) => !pattern.test(review.notes));
  return missing ? fail(`notes do not mention ${missing}`) : { pass: true, reason: "ok" };
};

export const grade = (entry: Case, answer: Answer): Grade => {
  switch (entry.step) {
    case "plan":
      return gradePlan(answer as Plan, entry);
    case "task":
    case "fix":
      return gradeDone(answer as Done, entry);
    case "review":
      return gradeReview(answer as Review, entry);
  }
};
