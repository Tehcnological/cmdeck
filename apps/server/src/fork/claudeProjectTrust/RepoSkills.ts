// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeUtil from "node:util";

import type { ClaudeProjectCommand } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import { GIT_CONFIG_ARGS } from "../worktreeHygiene/worktreeInclude.ts";

/**
 * The `.claude` folders Claude Code loads skills, slash commands and subagents from: the session's
 * folder, its parents up to the repository root, `--add-dir` folders and subfolders the agent
 * works in. Their frontmatter can pre-approve tools and add hooks, so each entry follows trust.
 */
export const GATED_FOLDERS = { skills: "skill", commands: "command", agents: "agent" } as const;
type GatedFolder = keyof typeof GATED_FOLDERS;

// One entry this large or deep (a link loop, a vendored tree) cannot be reviewed.
const MAX_ENTRIES = 2_000;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_DEPTH = 16;
const MAX_LINKS = 40;
// What one read of a folder may cost in all, so many entries cannot stall a session start.
const TOTAL_ENTRIES = 20_000;
const TOTAL_BYTES = 256 * 1024 * 1024;
const TOTAL_TIME = Duration.seconds(10);
// What the review lists, so the payload stays small.
const MAX_LISTED = 100;
const MAX_PATHS = 20;
const MAX_TEXT = 1_000;
const CHUNK = 1024 * 1024;
const OUTSIDE = "link to outside the project, not trusted";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);

class Unreviewable extends Schema.TaggedError<Unreviewable>()("Unreviewable", {
  reason: Schema.String,
}) {}

interface Budget {
  entries: number;
  bytes: number;
}

/** Where links may lead: the repository root, or outside a repository the entry's own folder. */
interface Bounds {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly boundary: string;
}

const isInside = ({ path, boundary }: Bounds, target: string) => {
  const relative = path.relative(boundary, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

/**
 * `directory/name` with links resolved part by part, as the OS resolves them. `directory` is
 * resolved and inside the bounds already. A link that leads out of them is never followed, so
 * nothing outside is read or opened (a UNC link would contact its host).
 */
// Untraced: it runs for every file of every entry.
const step: (
  bounds: Bounds,
  directory: string,
  name: string,
  links: { left: number },
) => Effect.Effect<string, Unreviewable> = Effect.fnUntraced(function* (
  bounds: Bounds,
  directory: string,
  name: string,
  links: { left: number },
) {
  const { fileSystem, path } = bounds;
  const next = path.join(directory, name);
  const target = yield* fileSystem.readLink(next).pipe(Effect.option);
  if (Option.isNone(target)) return next;
  links.left -= 1;
  if (links.left < 0) return yield* new Unreviewable({ reason: "links loop" });
  const parts = target.value.split(/[\\/]/);
  let current = directory;
  if (path.isAbsolute(target.value)) {
    // shortcut: an absolute target with `..` in it is refused, not resolved; links in a project are relative.
    if (parts.includes("..") || !isInside(bounds, target.value)) {
      return yield* new Unreviewable({ reason: OUTSIDE });
    }
    current = bounds.boundary;
    parts.splice(0, parts.length, ...path.relative(bounds.boundary, target.value).split(path.sep));
  }
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      current = path.dirname(current);
      if (!isInside(bounds, current)) return yield* new Unreviewable({ reason: OUTSIDE });
      continue;
    }
    current = yield* step(bounds, current, part, links);
  }
  return current;
});

const resolve = Effect.fn("RepoSkills.resolve")(function* (
  bounds: Bounds,
  directory: string,
  parts: ReadonlyArray<string>,
) {
  const links = { left: MAX_LINKS };
  let current = directory;
  for (const part of parts) current = yield* step(bounds, current, part, links);
  return current;
});

// shortcut: a file whose bytes change keeping its path, size, mtime and inode keeps its old hash;
// Git writes a new file on checkout, so a pull is still seen. Key on content if that ever matters.
const hashCache = new Map<string, string>();
const CACHE_LIMIT = 20_000;

/** The sha256 of a regular file, read in chunks; fails past `limit` bytes, even if it grew. */
const hashFile = Effect.fn("RepoSkills.hashFile")(function* (
  fileSystem: FileSystem.FileSystem,
  file: string,
  info: FileSystem.File.Info,
  limit: number,
) {
  const key = Option.isSome(info.mtime)
    ? `${file}\0${info.mtime.value.getTime()}\0${info.size}\0${Option.getOrElse(info.ino, () => "")}`
    : undefined;
  const cached = key === undefined ? undefined : hashCache.get(key);
  if (cached !== undefined) return { read: Number(info.size), digest: cached };
  const hashed = yield* Effect.scoped(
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
  if (key !== undefined && hashed.read === Number(info.size)) {
    if (hashCache.size >= CACHE_LIMIT) hashCache.clear();
    hashCache.set(key, hashed.digest);
  }
  return hashed;
});

/**
 * Every file under `root` (or `root` itself), through links and junctions as Claude Code reads
 * them, with a hash of its bytes and where it is, in a fixed order. Only plain files and folders
 * inside the bounds count, sizes are checked before reading, and folders count toward the caps.
 * Fails when it cannot all be read, so nothing is trusted on part of its content.
 */
const walk = Effect.fn("RepoSkills.walk")(function* (
  bounds: Bounds,
  directory: string,
  entry: string,
  budget: Budget,
) {
  const { fileSystem } = bounds;
  const files: Array<readonly [relative: string, digest: string, resolved: string]> = [];
  let entries = 0;
  let bytes = 0;
  const pending: Array<
    readonly [directory: string, name: string, relative: string, depth: number]
  > = [[directory, entry, "", 0]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [parent, name, relative, depth] = next;
    if (depth > MAX_DEPTH) return yield* new Unreviewable({ reason: "folders nested too deep" });
    entries += 1;
    budget.entries -= 1;
    if (entries > MAX_ENTRIES) return yield* new Unreviewable({ reason: "too many files" });
    if (budget.entries < 0) return yield* new Unreviewable({ reason: "too much to review in all" });
    const absolute = yield* step(bounds, parent, name, { left: MAX_LINKS });
    const info = yield* fileSystem.stat(absolute);
    if (info.type === "Directory") {
      const children = yield* fileSystem.readDirectory(absolute);
      if (entries + pending.length + children.length > MAX_ENTRIES) {
        return yield* new Unreviewable({ reason: "too many files" });
      }
      for (const child of children.toSorted().toReversed()) {
        pending.push([
          absolute,
          child,
          relative === "" ? child : `${relative}/${child}`,
          depth + 1,
        ]);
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
    const hashed = yield* hashFile(fileSystem, absolute, info, limit);
    bytes += hashed.read;
    budget.bytes -= hashed.read;
    files.push([relative, hashed.digest, absolute]);
  }
  return files;
});

/** The start of a file for the review, read no further than it shows. */
const readStart = (fileSystem: FileSystem.FileSystem, file: string, max: number) =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* fileSystem.open(file, { flag: "r" });
      const info = yield* handle.stat;
      if (info.type !== "File") return { text: "", truncated: false };
      // Four bytes per character at most, plus one to tell whether more follows.
      const start = yield* handle.readAlloc(max * 4 + 1);
      const decoded = Option.isNone(start) ? "" : new TextDecoder().decode(start.value);
      return {
        text: decoded.slice(0, max),
        truncated: decoded.length > max || Number(info.size) > max * 4 + 1,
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
    if (isRoot) return { folders, repository: directory };
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return { folders, repository: undefined };
});

/**
 * The folders below `cwd` that hold a `.claude`, as Git lists them: tracked, or untracked and not
 * ignored, which is where Claude Code looks when the agent works in a subfolder. Git reads no
 * command from the repository's config here.
 */
const nestedFolders = (cwd: string) =>
  Effect.tryPromise({
    try: () =>
      exec(
        "git",
        [
          ...GIT_CONFIG_ARGS,
          "ls-files",
          "-z",
          "--cached",
          "--others",
          "--exclude-standard",
          "--",
          ":(glob,icase)**/.claude",
          ":(glob,icase)**/.claude/**",
        ],
        { cwd, timeout: Duration.toMillis(TOTAL_TIME), maxBuffer: 16 * 1024 * 1024 },
      ),
    catch: () => new Unreviewable({ reason: "Git could not list the folders" }),
  }).pipe(
    Effect.map(({ stdout }) => {
      const folders = new Set<string>();
      for (const file of stdout.split("\0")) {
        const parts = file.split("/");
        parts.forEach((part, index) => {
          if (index > 0 && part.toLowerCase() === ".claude") {
            folders.add(parts.slice(0, index).join("/"));
          }
        });
      }
      return [...folders].toSorted();
    }),
  );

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
  const realPath = (folder: string) =>
    fileSystem.realPath(folder).pipe(Effect.orElseSucceed(() => folder));
  const timed = Effect.fn("RepoSkills.timed")(function* <A>(
    effect: Effect.Effect<A, Unreviewable | PlatformError.PlatformError>,
  ) {
    const remaining = deadline - (yield* Clock.currentTimeMillis);
    const result = yield* effect.pipe(
      Effect.timeoutOption(Duration.millis(Math.max(0, remaining))),
      Effect.result,
    );
    if (result._tag === "Failure") {
      const reason =
        result.failure._tag === "Unreviewable" ? result.failure.reason : "could not be read";
      return { reason } as const;
    }
    if (Option.isNone(result.success)) return { reason: "took too long to read" } as const;
    return { value: result.success.value } as const;
  });
  let unlisted = 0;
  const leaveOut = (key: string, kind: keyof typeof NAMES, folder: GatedFolder, reason: string) => {
    hashes.set(key, `unreviewable:${NodeCrypto.randomUUID()}`);
    commands.push({ kind, source: folder, event: key, detail: unreviewable(kind, reason) });
  };

  const { folders, repository } = yield* projectFolders(fileSystem, path, cwd, home);
  const nested =
    repository === undefined
      ? { value: [] }
      : yield* timed(Effect.suspend(() => nestedFolders(cwd)));
  if ("reason" in nested) {
    leaveOut("**/.claude", "skill", "skills", `the folders below this one: ${nested.reason}`);
  }
  const bases = [
    ...folders,
    ...("value" in nested ? nested.value : [])
      .filter((folder) => folder !== "")
      .map((folder) => path.join(cwd, folder)),
  ];
  const realRepository = repository === undefined ? undefined : yield* realPath(repository);

  for (const base of bases) {
    const realBase = yield* realPath(base);
    const bounds: Bounds = { fileSystem, path, boundary: realRepository ?? realBase };
    for (const folder of Object.keys(GATED_FOLDERS) as ReadonlyArray<GatedFolder>) {
      const kind = GATED_FOLDERS[folder];
      const folderKey = path
        .relative(cwd, path.join(base, ".claude", folder))
        .replaceAll("\\", "/");
      const root = yield* timed(resolve(bounds, realBase, [".claude", folder]));
      if ("reason" in root) {
        leaveOut(folderKey, kind, folder, root.reason);
        continue;
      }
      const entries = (yield* fileSystem
        .readDirectory(root.value)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))).toSorted();
      for (const entry of entries) {
        const key = `${folderKey}/${entry}`;
        const event = base === cwd ? entry : key;
        if (commands.length >= MAX_LISTED) {
          unlisted += 1;
          hashes.set(key, `unreviewable:${NodeCrypto.randomUUID()}`);
          continue;
        }
        const walked = yield* timed(walk(bounds, root.value, entry, budget));
        if ("reason" in walked) {
          hashes.set(key, `unreviewable:${NodeCrypto.randomUUID()}`);
          commands.push({ kind, source: folder, event, detail: unreviewable(kind, walked.reason) });
          continue;
        }
        const files = walked.value;
        const hash = NodeCrypto.createHash("sha256");
        for (const [file, fileHash] of files) hash.update(`${file}\0${fileHash}\n`);
        hashes.set(key, hash.digest("hex"));
        // A skill's instructions are its SKILL.md; a command or subagent is its own file, or each
        // file of a folder of them.
        const isFile = files.length === 1 && files[0]?.[0] === "";
        const shown =
          isFile || kind !== "skill"
            ? files
            : files.filter(([file]) => file.toLowerCase() === "skill.md");
        const texts: Array<string> = [];
        let length = 0;
        let truncated = false;
        for (const [file, , resolved] of shown) {
          if (length >= MAX_TEXT) {
            truncated = true;
            break;
          }
          const start = yield* readStart(fileSystem, resolved, MAX_TEXT - length);
          length += start.text.length;
          truncated ||= start.truncated;
          texts.push(isFile || kind === "skill" ? start.text : `${file}:\n${start.text}`);
        }
        const paths = files.map(([file]) => file).filter((file) => file !== "");
        const listed = [
          ...paths.slice(0, MAX_PATHS),
          ...(paths.length > MAX_PATHS ? [`and ${paths.length - MAX_PATHS} more files`] : []),
        ];
        commands.push({
          kind,
          source: folder,
          event,
          detail: [listed.join("\n"), ...texts].filter((part) => part !== "").join("\n\n"),
          ...(truncated ? { truncated: true } : {}),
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
