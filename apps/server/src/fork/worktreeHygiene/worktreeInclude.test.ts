// Cases ported from getpaseo/paseo@74c33b03d34f plugins/worktree-include/server/copy.test.ts (MIT,
// Carlos Precioso); the symlink, .git, outside-repo, overwrite and size cases are CMDeck's.
// oxlint-disable effecttsgo/node-builtin-import -- fixtures build temp checkouts, files and symlinks with the git CLI and node:fs.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

import {
  copyWorktreeIncludes,
  unsafeReason,
  WORKTREE_INCLUDE_MAX_FILE_BYTES,
} from "./worktreeInclude.ts";

let root: string;
let source: string;
let worktree: string;

async function writeSource(files: Record<string, string>): Promise<void> {
  for (const [file, contents] of Object.entries(files)) {
    await NodeFSP.mkdir(NodePath.dirname(NodePath.join(source, file)), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(source, file), contents);
  }
}

async function copied(): Promise<string[]> {
  const result = await copyWorktreeIncludes(worktree, source);
  if (result.kind !== "copied") throw new Error(`expected a copy, got ${result.kind}`);
  return [...result.copied].sort();
}

beforeEach(async () => {
  root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cmdeck-worktree-include-test-")),
  );
  source = NodePath.join(root, "source");
  worktree = NodePath.join(root, "worktree");
  await NodeFSP.mkdir(source);
  await NodeFSP.mkdir(worktree);
  NodeChildProcess.execFileSync("git", ["init", "-q", source]);
});

afterEach(async () => {
  await NodeFSP.rm(root, { recursive: true, force: true });
});

describe("copyWorktreeIncludes", () => {
  it("does nothing without a .worktreeinclude file", async () => {
    await writeSource({ ".gitignore": ".env\n", ".env": "A=1" });
    expect(await copyWorktreeIncludes(worktree, source)).toEqual({ kind: "no-include-file" });
  });

  it("copies listed ignored files but not ignored files the include file does not name", async () => {
    await writeSource({
      ".gitignore": "node_modules/\n.env\n.env.local\nbuild/\n",
      ".worktreeinclude": ".env\n.env.local\n",
      ".env": "SECRET=root",
      ".env.local": "LOCAL=1",
      "apps/web/.env": "SECRET=web",
      "node_modules/pkg/.env": "SECRET=package",
      "build/out.js": "built",
    });

    expect(await copied()).toEqual([".env", ".env.local", "apps/web/.env"]);
    expect(await NodeFSP.readFile(NodePath.join(worktree, ".env"), "utf8")).toBe("SECRET=root");
    expect(NodeFS.existsSync(NodePath.join(worktree, "node_modules"))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(worktree, "build"))).toBe(false);
  });

  it("copies nothing that is tracked or not ignored", async () => {
    await writeSource({
      ".gitignore": ".env\n",
      ".worktreeinclude": ".env\nnotes.txt\n",
      "notes.txt": "not ignored",
    });

    expect(await copied()).toEqual([]);
  });

  it("searches inside an ignored directory for a path a pattern names, honouring negation", async () => {
    await writeSource({
      ".gitignore": "config/\n",
      ".worktreeinclude": "config/*.local.json\n!config/production.local.json\n",
      "config/dev.local.json": "dev",
      "config/production.local.json": "production",
      "config/defaults.json": "defaults",
    });

    expect(await copied()).toEqual(["config/dev.local.json"]);
  });

  it("never overwrites a file the worktree already has", async () => {
    await writeSource({ ".gitignore": ".env\n", ".worktreeinclude": ".env\n", ".env": "source" });
    await NodeFSP.writeFile(NodePath.join(worktree, ".env"), "worktree");

    expect(await copyWorktreeIncludes(worktree, source)).toEqual({
      kind: "copied",
      copied: [],
      skipped: [".env"],
    });
    expect(await NodeFSP.readFile(NodePath.join(worktree, ".env"), "utf8")).toBe("worktree");
  });

  it("skips a file over the size cap", async () => {
    await writeSource({ ".gitignore": "*.db\n", ".worktreeinclude": "*.db\n" });
    await NodeFSP.writeFile(
      NodePath.join(source, "big.db"),
      Buffer.alloc(WORKTREE_INCLUDE_MAX_FILE_BYTES + 1),
    );

    expect(await copied()).toEqual([]);
    expect(NodeFS.existsSync(NodePath.join(worktree, "big.db"))).toBe(false);
  });

  it.skipIf(!symlinksSupported)("skips a symlink to a file outside the repository", async () => {
    await NodeFSP.writeFile(NodePath.join(root, "outside.txt"), "outside");
    await writeSource({ ".gitignore": ".env\n", ".worktreeinclude": ".env\n" });
    await NodeFSP.symlink(NodePath.join(root, "outside.txt"), NodePath.join(source, ".env"));

    expect(await copied()).toEqual([]);
    expect(NodeFS.existsSync(NodePath.join(worktree, ".env"))).toBe(false);
  });

  it.skipIf(!symlinksSupported)(
    "does not write through a symlinked folder in the worktree",
    async () => {
      await NodeFSP.mkdir(NodePath.join(root, "elsewhere"));
      await writeSource({ ".gitignore": "config/\n", ".worktreeinclude": "config/\n" });
      await writeSource({ "config/app.env": "A=1" });
      await NodeFSP.symlink(
        NodePath.join(root, "elsewhere"),
        NodePath.join(worktree, "config"),
        "dir",
      );

      expect(await copied()).toEqual([]);
      expect(NodeFS.existsSync(NodePath.join(root, "elsewhere", "app.env"))).toBe(false);
    },
  );

  it("refuses paths that leave the repository or enter .git", async () => {
    const dest = NodePath.join(worktree, "x");
    expect(await unsafeReason("../secret", source, worktree, dest)).toBe("outside the repository");
    expect(await unsafeReason(".git/config", source, worktree, dest)).toBe("inside .git");
    expect(await unsafeReason("sub/.GIT/config", source, worktree, dest)).toBe("inside .git");
  });
});
