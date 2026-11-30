// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import type { ClaudeProjectCommand } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";

/** The folder Claude Code loads a project's skills from, and the entry the substitute leaves out. */
export const SKILLS_FOLDER = "skills";

// A skill folder this large or deep (a link loop, a vendored tree) cannot be reviewed.
const MAX_FILES = 2_000;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_DEPTH = 16;

class SkillTooLarge extends Schema.TaggedError<SkillTooLarge>()("SkillTooLarge", {
  reason: Schema.String,
}) {}

/**
 * Every file under `root`, through links and junctions as Claude Code reads them, with a hash of
 * its bytes, in a fixed order. Fails when it cannot all be read, so no skill is trusted on part
 * of its content.
 */
const walk = Effect.fn("RepoSkills.walk")(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
) {
  const files: Array<readonly [string, string]> = [];
  let bytes = 0;
  const pending: Array<readonly [absolute: string, relative: string, depth: number]> = [
    [root, "", 0],
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [absolute, relative, depth] = next;
    if (depth > MAX_DEPTH) return yield* new SkillTooLarge({ reason: "folders nested too deep" });
    if ((yield* fileSystem.stat(absolute)).type === "Directory") {
      const entries = (yield* fileSystem.readDirectory(absolute)).toSorted().toReversed();
      for (const entry of entries) {
        const child = relative === "" ? entry : `${relative}/${entry}`;
        pending.push([path.join(absolute, entry), child, depth + 1]);
      }
      continue;
    }
    if (files.length >= MAX_FILES) return yield* new SkillTooLarge({ reason: "too many files" });
    const content = yield* fileSystem.readFile(absolute);
    bytes += content.byteLength;
    if (bytes > MAX_BYTES) return yield* new SkillTooLarge({ reason: "too large" });
    files.push([relative, NodeCrypto.createHash("sha256").update(content).digest("hex")]);
  }
  return files;
});

/**
 * The skills a folder's `.claude/skills` holds, one entry each, and a hash per skill of every
 * byte Claude Code could load from it (SKILL.md and its companion files). A skill that cannot be
 * read in full hashes differently on every read, so it is left out and can never be trusted.
 */
export const read = Effect.fn("RepoSkills.read")(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  cwd: string,
) {
  const root = path.join(cwd, ".claude", SKILLS_FOLDER);
  const entries = (yield* fileSystem
    .readDirectory(root)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))).toSorted();
  const commands: Array<ClaudeProjectCommand> = [];
  const hashes: Record<string, string> = {};
  for (const entry of entries) {
    const folder = path.join(root, entry);
    const walked = yield* walk(fileSystem, path, folder).pipe(Effect.result);
    if (walked._tag === "Failure") {
      const reason =
        walked.failure._tag === "SkillTooLarge" ? walked.failure.reason : "could not be read";
      hashes[entry] = `unreviewable:${NodeCrypto.randomUUID()}`;
      commands.push({
        kind: "skill",
        source: "skills",
        event: entry,
        detail: `This skill cannot be reviewed (${reason}), so it is always left out.`,
      });
      continue;
    }
    const hash = NodeCrypto.createHash("sha256");
    for (const [file, fileHash] of walked.success) hash.update(`${file}\0${fileHash}\n`);
    hashes[entry] = hash.digest("hex");
    const instructions = yield* fileSystem
      .readFileString(path.join(folder, "SKILL.md"))
      .pipe(Effect.orElseSucceed(() => ""));
    commands.push({
      kind: "skill",
      source: "skills",
      event: entry,
      detail: [walked.success.map(([file]) => file).join("\n"), instructions.slice(0, 2000)]
        .filter((part) => part !== "")
        .join("\n\n"),
    });
  }
  return { commands, hashes };
});
