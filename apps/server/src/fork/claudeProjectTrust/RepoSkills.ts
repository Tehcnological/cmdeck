// oxlint-disable effecttsgo/node-builtin-import -- runs git through execFile and hashes skill files with node:crypto.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";

import type { ClaudeProjectCommand } from "@t3tools/contracts/workspaceFolders";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import { serverGitConfigEnv, unsetInheritedRepositoryEnv } from "../../vcs/VcsProcess.ts";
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
const MAX_LISTED = 200;
const MAX_PATHS = 20;
const MAX_TEXT = 1_000;
// The paths' share of the text, with long names cut, so they cannot crowd out the instructions.
const MAX_PATHS_TEXT = 300;
const MAX_NAME = 100;
const CHUNK = 1024 * 1024;
const OUTSIDE = "link to outside the project, not trusted";
// Repositories and submodules inside the session's repository, which Git lists one at a time.
const MAX_REPOSITORIES = 32;
const MAX_NESTING = 4;
// Folders below the session's folder checked for a `.claude`; the time cap usually comes first.
const MAX_FOLDERS = 100_000;
const MAX_FOLDER_ENTRIES = 10_000;

const exec = NodeUtil.promisify(NodeChildProcess.execFile);

class Unreviewable extends Schema.TaggedError<Unreviewable>()("Unreviewable", {
  reason: Schema.String,
}) {}

const isUnreviewable = Schema.is(Unreviewable);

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
  // Outside Windows, `\` is part of a file name.
  const parts = target.value.split(path.sep === "\\" ? /[\\/]/ : "/");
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

// Keyed on ctime too, which every write sets; outside Windows nothing can set it back, while on
// Windows a process allowed to write the file can (`SetFileInformationByHandle`). shortcut: a
// rewrite in the same clock tick as the change before the last hash keeps that hash, as does one
// that resets ctime on Windows; hash content if that matters.
const hashCache = new Map<string, string>();
const CACHE_LIMIT = 20_000;

/** The sha256 of a regular file, read in chunks; fails past `limit` bytes, even if it grew. */
const hashFile = Effect.fn("RepoSkills.hashFile")(function* (
  fileSystem: FileSystem.FileSystem,
  file: string,
  info: FileSystem.File.Info,
  limit: number,
) {
  const stats = yield* Effect.promise(() =>
    NodeFS.promises.stat(file, { bigint: true }).catch(() => undefined),
  );
  const key =
    stats === undefined
      ? undefined
      : [file, stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join("\0");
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

/** A path as the review shows it; the hash still covers it whole. */
const shorten = (file: string) =>
  file.length > MAX_NAME ? `${file.slice(0, MAX_NAME - 3)}...` : file;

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

const runGit = (cwd: string, env: NodeJS.ProcessEnv, args: ReadonlyArray<string>, input?: string) =>
  Effect.tryPromise({
    try: async () => {
      const child = exec("git", [...GIT_CONFIG_ARGS, ...args], {
        cwd,
        env,
        timeout: Duration.toMillis(TOTAL_TIME),
        maxBuffer: 64 * 1024 * 1024,
      });
      child.child.stdin?.on("error", () => undefined);
      child.child.stdin?.end(input ?? "");
      try {
        return (await child).stdout;
      } catch (error) {
        // `git check-ignore` exits 1 when nothing matched.
        if (args[0] === "check-ignore" && (error as { code?: unknown }).code === 1) return "";
        throw error;
      }
    },
    catch: () => new Unreviewable({ reason: "Git could not list the folders" }),
  }).pipe(Effect.map((stdout) => stdout.split("\0").filter((entry) => entry !== "")));

/**
 * The folders below `cwd/relative` (a repository's folder) that Git ignores, decided as Claude
 * Code decides it: `git check-ignore` run in `cwd`, so a nested repository's own rules do not
 * count, and nothing in a submodule (Git exits 128) is ignored. `ls-files` only names candidates;
 * `--directory` also names a folder that holds only ignored files.
 */
const ignoredFolders = Effect.fn("RepoSkills.ignoredFolders")(function* (
  path: Path.Path,
  cwd: string,
  relative: string,
  env: NodeJS.ProcessEnv,
) {
  const candidates = (yield* runGit(path.join(cwd, relative), env, [
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
  ])).filter((entry) => entry.endsWith("/"));
  if (candidates.length === 0) return [];
  // A `./` prefix keeps a name such as `:(x` from being read as pathspec magic.
  const prefix = relative === "" ? "./" : `./${relative}/`;
  const ignored = yield* runGit(
    cwd,
    env,
    ["check-ignore", "-z", "--stdin"],
    // Without the trailing slash, as Claude Code asks: `dist/*` ignores `dist/` but not `dist`.
    candidates.map((entry) => `${prefix}${entry.slice(0, -1)}\0`).join(""),
  ).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  return ignored.map((entry) => path.join(cwd, entry.replace(/^\.\//, "")));
});

/** Whether `directory` is also found under its name in other letter cases. */
const ignoresCase = (directory: string) => {
  const swapped = [...directory]
    .map((letter) =>
      letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase(),
    )
    .join("");
  if (swapped === directory) return true;
  const [own, other] = [directory, swapped].map((name) =>
    NodeFS.statSync(name, { bigint: true, throwIfNoEntry: false }),
  );
  return other !== undefined && own?.ino === other.ino && own.dev === other.dev;
};

/** The entries of a folder, read a few at a time; fails past the cap or once interrupted. */
const listFolder = (directory: string) =>
  Effect.tryPromise({
    try: async (signal) => {
      const children: Array<NodeFS.Dirent> = [];
      for await (const child of await NodeFS.promises.opendir(directory)) {
        if (signal.aborted) break;
        if (children.length >= MAX_FOLDER_ENTRIES) {
          throw new Unreviewable({ reason: "a folder holds too many entries" });
        }
        children.push(child);
      }
      return children;
    },
    catch: (error) =>
      isUnreviewable(error) ? error : new Unreviewable({ reason: "a folder could not be read" }),
  });

/**
 * The folders below `cwd` (resolved) Git does not ignore that hold a `.claude`, also in nested
 * repositories and through links inside the bounds, below which Git (so Claude Code) ignores
 * nothing. One whose link leads out is listed unopened, so `read` leaves it out.
 */
const nestedFolders = Effect.fn("RepoSkills.nestedFolders")(function* (
  bounds: Bounds,
  cwd: string,
  env: NodeJS.ProcessEnv,
) {
  const { fileSystem, path } = bounds;
  const folders = new Set<string>();
  // With `core.ignorecase` off where names ignore case, Claude Code checks a folder by the case the
  // agent wrote, which no rule may match, so nothing counts as ignored.
  const byCase = yield* runGit(cwd, env, ["config", "--bool", "--get", "core.ignorecase"]).pipe(
    Effect.map((value) => value.join("").trim() === "true"),
    Effect.orElseSucceed(() => false),
  );
  // shortcut: only the session's folder is probed, so a folder below that alone ignores case
  // (ext4 casefold, Windows per-folder case) is missed; no clone makes one, probe each if one does.
  const useIgnored = byCase || !ignoresCase(cwd);
  const ignored = new Set(useIgnored ? yield* ignoredFolders(path, cwd, "", env) : []);
  const seen = new Set<string>();
  let repositories = 0;
  // One level at a time, so the folders of a level are read together.
  let level: Array<
    readonly [relative: string, directory: string, linked: boolean, nesting: number]
  > = [["", cwd, false, 0]];
  while (level.length > 0) {
    const next: typeof level = [];
    const push = (folder: (typeof level)[number]) => {
      const key = `${folder[2]}\0${folder[1]}`;
      if (seen.has(key)) return Effect.void;
      seen.add(key);
      next.push(folder);
      return seen.size > MAX_FOLDERS
        ? Effect.fail(new Unreviewable({ reason: "too many folders" }))
        : Effect.void;
    };
    // Few at once, so the scan leaves room in Node's shared file system threads.
    const listed = yield* Effect.forEach(level, ([, directory]) => listFolder(directory), {
      concurrency: 2,
    });
    for (const [index, [relative, directory, linked, nesting]] of level.entries()) {
      const children = listed[index] ?? [];
      let depth = nesting;
      // A submodule not checked out has no repository of its own and nothing to load.
      if (relative !== "" && children.some((child) => child.name === ".git")) {
        depth += 1;
        repositories += 1;
        if (depth > MAX_NESTING || repositories > MAX_REPOSITORIES) {
          return yield* new Unreviewable({ reason: "too many repositories inside this one" });
        }
        if (!linked && useIgnored) {
          for (const folder of yield* ignoredFolders(path, cwd, relative, env)) ignored.add(folder);
        }
      }
      const inClaude = relative.split("/").at(-1) === ".claude";
      for (const child of children) {
        const name = child.name.toLowerCase();
        if (child.name === ".git") continue;
        if (name === ".claude" && relative !== "") folders.add(relative);
        // `read` hashes each entry of these whole, under these exact names only.
        if (inClaude && Object.hasOwn(GATED_FOLDERS, child.name)) continue;
        const childRelative = relative === "" ? child.name : `${relative}/${child.name}`;
        const absolute = path.join(directory, child.name);
        if (!linked && ignored.has(absolute)) continue;
        if (child.isDirectory()) {
          yield* push([childRelative, absolute, linked, depth]);
          continue;
        }
        if (!child.isSymbolicLink()) continue;
        const target = yield* step(bounds, directory, child.name, { left: MAX_LINKS }).pipe(
          Effect.option,
        );
        if (Option.isNone(target)) {
          folders.add(childRelative);
          continue;
        }
        const info = yield* fileSystem.stat(target.value).pipe(Effect.option);
        if (Option.isSome(info) && info.value.type === "Directory") {
          yield* push([childRelative, target.value, true, depth]);
        }
      }
    }
    level = next;
  }
  return [...folders].toSorted();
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
  // Elsewhere a backslash is part of a name, so `a\b` and `a/b` must keep separate keys.
  const slashes = (relative: string) =>
    path.sep === "\\" ? relative.replaceAll("\\", "/") : relative;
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
  const leaveOut = (
    key: string,
    event: string,
    kind: keyof typeof NAMES,
    folder: GatedFolder,
    reason: string,
  ) => {
    hashes.set(key, `unreviewable:${NodeCrypto.randomUUID()}`);
    if (commands.length >= MAX_LISTED) unlisted += 1;
    else commands.push({ kind, source: folder, event, detail: unreviewable(kind, reason) });
  };

  const { folders, repository } = yield* projectFolders(fileSystem, path, cwd, home);
  const realRepository = repository === undefined ? undefined : yield* realPath(repository);
  const realCwd = yield* realPath(cwd);
  const platform = yield* HostProcess.Platform;
  const env = {
    ...process.env,
    ...unsetInheritedRepositoryEnv(process.env, platform),
    ...serverGitConfigEnv(process.env, platform),
  };
  const nested =
    realRepository === undefined
      ? { value: [] }
      : yield* timed(nestedFolders({ fileSystem, path, boundary: realRepository }, realCwd, env));
  if ("reason" in nested) {
    const reason = `the folders below this one: ${nested.reason}`;
    leaveOut("**/.claude", "**/.claude", "skill", "skills", reason);
  }
  // A folder below is found from `cwd` part by part, so one reached through a link that leads
  // out of the repository is never read.
  const bases: ReadonlyArray<readonly [string, Effect.Effect<string, Unreviewable>]> = [
    ...folders.map((folder) => [folder, realPath(folder)] as const),
    ...("value" in nested ? nested.value : [])
      .filter((folder) => folder !== "")
      .map(
        (folder) =>
          [
            path.join(cwd, folder),
            resolve(
              { fileSystem, path, boundary: realRepository ?? realCwd },
              realCwd,
              folder.split("/"),
            ),
          ] as const,
      ),
  ];

  for (const [base, resolveBase] of bases) {
    const resolvedBase = yield* timed(resolveBase);
    if ("reason" in resolvedBase) {
      const relative = slashes(path.relative(cwd, base));
      const key = `${relative}/.claude`;
      const reason =
        resolvedBase.reason === OUTSIDE
          ? `the link ${relative} leads outside the project, and Claude Code loads through it`
          : resolvedBase.reason;
      leaveOut(key, key, "skill", "skills", reason);
      continue;
    }
    const realBase = resolvedBase.value;
    const bounds: Bounds = { fileSystem, path, boundary: realRepository ?? realBase };
    for (const folder of Object.keys(GATED_FOLDERS) as ReadonlyArray<GatedFolder>) {
      const kind = GATED_FOLDERS[folder];
      const folderKey = slashes(path.relative(cwd, path.join(base, ".claude", folder)));
      const root = yield* timed(resolve(bounds, realBase, [".claude", folder]));
      if ("reason" in root) {
        leaveOut(folderKey, folderKey, kind, folder, root.reason);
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
          leaveOut(key, event, kind, folder, walked.reason);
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
        // The listed paths count toward the text, so long names cannot swell the review.
        const paths = files.map(([file]) => file).filter((file) => file !== "");
        const listed: Array<string> = [];
        let length = 0;
        for (const file of paths.slice(0, MAX_PATHS).map(shorten)) {
          if (length + file.length + 1 > MAX_PATHS_TEXT) break;
          listed.push(file);
          length += file.length + 1;
        }
        if (listed.length < paths.length)
          listed.push(`and ${paths.length - listed.length} more files`);
        const texts: Array<string> = [];
        let truncated = false;
        for (const [file, , resolved] of shown) {
          const label = isFile || kind === "skill" ? "" : `${shorten(file)}:\n`;
          // The label and the blank line before it count toward the text too.
          length += label.length + 2;
          if (length >= MAX_TEXT) {
            truncated = true;
            break;
          }
          const start = yield* readStart(fileSystem, resolved, MAX_TEXT - length);
          length += start.text.length;
          truncated ||= start.truncated;
          texts.push(`${label}${start.text}`);
        }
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
