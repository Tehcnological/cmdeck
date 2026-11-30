// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import type { ClaudeProjectCommand } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";

/**
 * The `.claude` folders whose entries Claude Code loads as skills, slash commands and subagents,
 * from the session's folder and each parent up to the repository root, and from every `--add-dir`
 * folder. Their frontmatter can pre-approve tools and add hooks, so each entry follows trust and
 * the substitute leaves the folders out.
 */
export const GATED_FOLDERS = { skills: "skill", commands: "command", agents: "agent" } as const;
type GatedFolder = keyof typeof GATED_FOLDERS;

// One entry this large or deep (a link loop, a vendored tree) cannot be reviewed.
const MAX_ENTRIES = 2_000;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_DEPTH = 16;
// What one read of a folder may cost in all, so many entries cannot stall a session start.
const TOTAL_ENTRIES = 20_000;
const TOTAL_BYTES = 256 * 1024 * 1024;
const TOTAL_TIME = Duration.seconds(10);
// What the review lists, so the payload stays small.
const MAX_LISTED = 200;
const MAX_PATHS = 50;
const MAX_TEXT = 2_000;
const CHUNK = 1024 * 1024;

class Unreviewable extends Schema.TaggedError<Unreviewable>()("Unreviewable", {
  reason: Schema.String,
}) {}

interface Budget {
  entries: number;
  bytes: number;
}

/** The sha256 of a regular file, read in chunks; fails past `limit` bytes, even if it grew. */
const hashFile = (fileSystem: FileSystem.FileSystem, file: string, limit: number) =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* fileSystem.open(file, { flag: "r" });
      const hash = NodeCrypto.createHash("sha256");
      let read = 0;
      for (;;) {
        const chunk = yield* handle.readAlloc(CHUNK);
        if (Option.isNone(chunk)) break;
        read += chunk.value.byteLength;
        if (read > limit) return yield* new Unreviewable({ reason: "too large" });
        hash.update(chunk.value);
      }
      return { read, digest: hash.digest("hex") };
    }),
  );

/**
 * Every file under `root` (or `root` itself), through links and junctions as Claude Code reads
 * them, with a hash of its bytes, in a fixed order. Only plain files and folders count, sizes are
 * checked before reading, and folders count toward the caps. Fails when it cannot all be read, so
 * nothing is trusted on part of its content.
 */
const walk = Effect.fn("RepoSkills.walk")(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
  budget: Budget,
) {
  const files: Array<readonly [string, string]> = [];
  let entries = 0;
  let bytes = 0;
  const pending: Array<readonly [absolute: string, relative: string, depth: number]> = [
    [root, "", 0],
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [absolute, relative, depth] = next;
    if (depth > MAX_DEPTH) return yield* new Unreviewable({ reason: "folders nested too deep" });
    entries += 1;
    budget.entries -= 1;
    if (entries > MAX_ENTRIES) return yield* new Unreviewable({ reason: "too many files" });
    if (budget.entries < 0) return yield* new Unreviewable({ reason: "too much to review in all" });
    const info = yield* fileSystem.stat(absolute);
    if (info.type === "Directory") {
      const children = yield* fileSystem.readDirectory(absolute);
      if (entries + pending.length + children.length > MAX_ENTRIES) {
        return yield* new Unreviewable({ reason: "too many files" });
      }
      for (const entry of children.toSorted().toReversed()) {
        const child = relative === "" ? entry : `${relative}/${entry}`;
        pending.push([path.join(absolute, entry), child, depth + 1]);
      }
      continue;
    }
    // A device, pipe or socket never ends or blocks the read; Claude Code reads no such file.
    if (info.type !== "File") {
      return yield* new Unreviewable({ reason: "holds something that is not a file" });
    }
    const limit = Math.min(MAX_BYTES - bytes, budget.bytes);
    if (Number(info.size) > limit) {
      return yield* new Unreviewable({
        reason: Number(info.size) > MAX_BYTES - bytes ? "too large" : "too much to review in all",
      });
    }
    const hashed = yield* hashFile(fileSystem, absolute, limit);
    bytes += hashed.read;
    budget.bytes -= hashed.read;
    files.push([relative, hashed.digest]);
  }
  return files;
});

/** The start of a file for the review, read no further than it shows. */
const readStart = (fileSystem: FileSystem.FileSystem, file: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* fileSystem.open(file, { flag: "r" });
      const info = yield* handle.stat;
      if (info.type !== "File") return { text: "", truncated: false };
      // Four bytes per character at most, plus one to tell whether more follows.
      const start = yield* handle.readAlloc(MAX_TEXT * 4 + 1);
      const decoded = Option.isNone(start) ? "" : new TextDecoder().decode(start.value);
      return {
        text: decoded.slice(0, MAX_TEXT),
        truncated: decoded.length > MAX_TEXT || Number(info.size) > MAX_TEXT * 4 + 1,
      };
    }),
  ).pipe(Effect.orElseSucceed(() => ({ text: "", truncated: false })));

/**
 * The folders Claude Code reads `.claude` entries from for a session in `cwd`: it and each parent
 * up to the repository root (a `.git` folder or file), or up to home outside a repository. Home's
 * own `.claude` holds the user's entries, which are not the project's.
 */
const projectFolders = Effect.fn("RepoSkills.projectFolders")(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  cwd: string,
  home: string,
) {
  const folders: Array<string> = [];
  for (let directory = cwd; directory !== home;) {
    folders.push(directory);
    const isRoot = yield* fileSystem
      .exists(path.join(directory, ".git"))
      .pipe(Effect.orElseSucceed(() => false));
    const parent = path.dirname(directory);
    if (isRoot || parent === directory) break;
    directory = parent;
  }
  return folders;
});

const NAMES = { skill: "skill", command: "slash command", agent: "subagent" } as const;

const unreviewable = (kind: keyof typeof NAMES, reason: string) =>
  `This ${NAMES[kind]} cannot be reviewed (${reason}), so it is always left out.`;

/**
 * The skills, slash commands and subagents the folders of a session in `cwd` hold, one entry
 * each, and a hash per entry of every byte Claude Code could load from it, keyed by its path from
 * `cwd`. An entry that cannot be read in full hashes differently on every read, so it is left out
 * and can never be trusted.
 */
export const read = Effect.fn("RepoSkills.read")(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  cwd: string,
) {
  const home = yield* HostProcess.HomeDirectory;
  const commands: Array<ClaudeProjectCommand> = [];
  // A Map, so an entry named `__proto__` keeps its hash.
  const hashes = new Map<string, string>();
  const budget: Budget = { entries: TOTAL_ENTRIES, bytes: TOTAL_BYTES };
  const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(TOTAL_TIME);
  let unlisted = 0;
  for (const base of yield* projectFolders(fileSystem, path, cwd, home)) {
    for (const folder of Object.keys(GATED_FOLDERS) as ReadonlyArray<GatedFolder>) {
      const kind = GATED_FOLDERS[folder];
      const root = path.join(base, ".claude", folder);
      const entries = (yield* fileSystem
        .readDirectory(root)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))).toSorted();
      for (const entry of entries) {
        const absolute = path.join(root, entry);
        const key = path.relative(cwd, absolute).replaceAll("\\", "/");
        const event = base === cwd ? entry : key;
        if (commands.length >= MAX_LISTED) {
          unlisted += 1;
          hashes.set(key, `unreviewable:${NodeCrypto.randomUUID()}`);
          continue;
        }
        const remaining = deadline - (yield* Clock.currentTimeMillis);
        const walked = yield* walk(fileSystem, path, absolute, budget).pipe(
          Effect.timeoutOption(Duration.millis(Math.max(0, remaining))),
          Effect.result,
        );
        if (walked._tag === "Failure" || Option.isNone(walked.success)) {
          const reason =
            walked._tag === "Success"
              ? "took too long to read"
              : walked.failure._tag === "Unreviewable"
                ? walked.failure.reason
                : "could not be read";
          hashes.set(key, `unreviewable:${NodeCrypto.randomUUID()}`);
          commands.push({ kind, source: folder, event, detail: unreviewable(kind, reason) });
          continue;
        }
        const files = walked.success.value;
        const hash = NodeCrypto.createHash("sha256");
        for (const [file, fileHash] of files) hash.update(`${file}\0${fileHash}\n`);
        hashes.set(key, hash.digest("hex"));
        // A skill's instructions are its SKILL.md; a command or subagent is its own file.
        const isFile = files.length === 1 && files[0]?.[0] === "";
        const start = yield* readStart(
          fileSystem,
          isFile ? absolute : path.join(absolute, "SKILL.md"),
        );
        const paths = files.map(([file]) => file).filter((file) => file !== "");
        const listed = [
          ...paths.slice(0, MAX_PATHS),
          ...(paths.length > MAX_PATHS ? [`and ${paths.length - MAX_PATHS} more files`] : []),
        ];
        commands.push({
          kind,
          source: folder,
          event,
          detail: [listed.join("\n"), start.text].filter((part) => part !== "").join("\n\n"),
          ...(start.truncated ? { truncated: true } : {}),
        });
      }
    }
  }
  if (unlisted > 0) {
    commands.push({
      kind: "skill",
      source: "skills",
      event: `${unlisted} more`,
      detail: `${unlisted} more skills, commands and subagents are too many to review, so they are always left out.`,
    });
  }
  return { commands, hashes };
});
