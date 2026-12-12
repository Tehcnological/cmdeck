// oxlint-disable effecttsgo/node-builtin-import -- fixtures build temp checkouts with the git CLI.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { worktreeKeepReason } from "./autoArchive.ts";
import { harness, mergedEvent, recent, runId } from "./autoArchive.testkit.ts";

const git = (cwd: string, ...args: string[]) =>
  NodeChildProcess.execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
  });

/** A temp clone of a temp bare remote, on a pushed branch `feat`; never a real checkout. */
function tempClone() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cmdeck-auto-archive-test-"));
  const remote = NodePath.join(root, "remote.git");
  const clone = NodePath.join(root, "clone");
  NodeChildProcess.execFileSync("git", ["init", "-q", "--bare", remote]);
  NodeChildProcess.execFileSync("git", ["init", "-q", "-b", "feat", clone]);
  NodeFS.writeFileSync(NodePath.join(clone, "a.txt"), "a");
  NodeFS.writeFileSync(NodePath.join(clone, ".gitignore"), ".env\n");
  git(clone, "add", ".");
  git(clone, "commit", "-q", "-m", "a");
  git(clone, "remote", "add", "origin", remote);
  git(clone, "push", "-q", "-u", "origin", "feat");
  return { clone, [Symbol.dispose]: () => NodeFS.rmSync(root, { recursive: true, force: true }) };
}

describe("worktreeKeepReason", () => {
  it("allows a clean, pushed worktree; ignored files do not count", async () => {
    using repo = tempClone();
    NodeFS.writeFileSync(NodePath.join(repo.clone, ".env"), "SECRET=1");
    expect(await worktreeKeepReason(repo.clone, "feat")).toBeNull();
  });

  it("refuses uncommitted, untracked, unpushed or switched trees", async () => {
    using repo = tempClone();
    NodeFS.writeFileSync(NodePath.join(repo.clone, "a.txt"), "changed");
    expect(await worktreeKeepReason(repo.clone, "feat")).toBe(
      "it has uncommitted or untracked changes",
    );
    git(repo.clone, "checkout", "-q", "--", "a.txt");
    NodeFS.writeFileSync(NodePath.join(repo.clone, "new.txt"), "new");
    expect(await worktreeKeepReason(repo.clone, "feat")).toBe(
      "it has uncommitted or untracked changes",
    );
    git(repo.clone, "add", "new.txt");
    git(repo.clone, "commit", "-q", "-m", "local");
    expect(await worktreeKeepReason(repo.clone, "feat")).toBe("it has commits that are not pushed");
    git(repo.clone, "push", "-q");
    expect(await worktreeKeepReason(repo.clone, "feat")).toBeNull();
    git(repo.clone, "checkout", "-q", "-b", "other");
    expect(await worktreeKeepReason(repo.clone, "feat")).toBe("it is no longer on feat");
  });
});

describe("makeOnDomainEvent", () => {
  it.effect("archives a clean, pushed worktree thread once its pull request merges", () =>
    Effect.gen(function* () {
      const { calls, onEvent } = harness({ enabled: true, keep: null });
      yield* onEvent(mergedEvent(recent));
      expect(calls).toEqual(["thread", "git", "archive"]);
    }),
  );

  it.effect("keeps a dirty or busy worktree and says why in the thread", () =>
    Effect.gen(function* () {
      const dirty = harness({ enabled: true, keep: "it has commits that are not pushed" });
      yield* dirty.onEvent(mergedEvent(recent));
      expect(dirty.calls).toEqual([
        "thread",
        "git",
        "note: Pull request #7 was merged, but this thread was not archived because it has commits that are not pushed. Archive it by hand when you are done.",
      ]);
      const busy = harness({ enabled: true, keep: null, activeRunId: runId });
      yield* busy.onEvent(mergedEvent(recent));
      expect(busy.calls).toEqual([
        "thread",
        "note: Pull request #7 was merged, but this thread was not archived because the agent is still working. Archive it by hand when you are done.",
      ]);
    }),
  );

  it.effect("says the agent is still working when a run started during the Git checks", () =>
    Effect.gen(function* () {
      const late = harness({ enabled: true, keep: null, runStartsDuringChecks: true });
      yield* late.onEvent(mergedEvent(recent));
      expect(late.calls).toEqual([
        "thread",
        "git",
        "thread",
        "note: Pull request #7 was merged, but this thread was not archived because the agent is still working. Archive it by hand when you are done.",
      ]);
    }),
  );

  it.effect("ignores an old or undated merge and another branch's pull request", () =>
    Effect.gen(function* () {
      const old = harness({ enabled: true, keep: null });
      yield* old.onEvent(mergedEvent("1969-12-30T00:00:00.000Z"));
      expect(old.calls).toEqual([]);
      for (const mergedAt of [null, "", "not a date"]) {
        const unknown = harness({ enabled: true, keep: null });
        yield* unknown.onEvent(mergedEvent(mergedAt));
        expect(unknown.calls).toEqual([]);
      }
      const stacked = harness({ enabled: true, keep: null });
      yield* stacked.onEvent(mergedEvent(recent, "feat-base"));
      expect(stacked.calls).toEqual(["thread"]);
    }),
  );
});
