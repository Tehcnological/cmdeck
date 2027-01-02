// Ported from getpaseo/paseo@74c33b03d34f plugins/worktree-include/server/copy.ts (MIT, Carlos Precioso).
// CMDeck adds: no symlinks, nothing under .git, nothing that resolves outside either checkout,
// no overwrites, and a size cap per file.
// oxlint-disable effecttsgo/node-builtin-import -- lstat, realpath and an exclusive clone copy need node:fs; git lists the ignored files.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);
const INCLUDE_FILE = ".worktreeinclude";
/** A `.env` is a few KB; anything this big is build output or data, not configuration. */
export const WORKTREE_INCLUDE_MAX_FILE_BYTES = 10 * 1024 * 1024;

export type CopyResult =
  | { kind: "no-include-file" }
  | { kind: "copied"; copied: string[]; skipped: string[] };

// `core.fsmonitor=false` prevents repository config from launching a command.
// `safe.bareRepository=explicit` stops git from adopting a directory that only
// looks like a bare repository.
export const GIT_CONFIG_ARGS = ["-c", "core.fsmonitor=false", "-c", "safe.bareRepository=explicit"];

const GIT_TIMEOUT_MS = 30_000;

export async function git(
  cwd: string,
  args: string[],
  input?: string,
  signal?: AbortSignal,
): Promise<string> {
  const child = exec("git", [...GIT_CONFIG_ARGS, ...args], {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
    ...(signal === undefined ? {} : { signal }),
  });
  if (input !== undefined) {
    child.child.stdin?.end(input);
  }
  const { stdout } = await child;
  return stdout;
}

// `git check-ignore --stdin` reads each path as a pathspec, so a name such as `:(x`
// would be parsed as pathspec magic. A `./` prefix keeps every path literal.
async function checkIgnore(
  cwd: string,
  args: string[],
  paths: string[],
  signal?: AbortSignal,
): Promise<string[]> {
  const input = paths.map((path) => `./${path}\0`).join("");
  let output: string;
  try {
    output = await git(cwd, [...args, "check-ignore", "--stdin", "-z"], input, signal);
  } catch (error) {
    // `git check-ignore` exits 1 when nothing matched.
    if ((error as { code?: number }).code === 1) return [];
    throw error;
  }
  return splitNul(output).map((path) => path.replace(/^\.\//, ""));
}

const splitNul = (s: string) => s.split("\0").filter(Boolean);
const isDirectory = (entry: string) => entry.endsWith("/");
const inside = (root: string, target: string) => {
  const rel = NodePath.relative(root, target);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(rel))
  );
};

/** Why a listed file must not be copied, or null when it may be. */
export async function unsafeReason(
  file: string,
  realSource: string,
  realWorktree: string,
  dest: string,
): Promise<string | null> {
  const segments = file.split("/");
  if (NodePath.isAbsolute(file) || segments.includes("..")) return "outside the repository";
  if (segments.some((segment) => segment.toLowerCase() === ".git")) return "inside .git";
  const from = NodePath.join(realSource, file);
  const stat = await NodeFSP.lstat(from);
  if (!stat.isFile()) return "not a regular file";
  if (stat.size > WORKTREE_INCLUDE_MAX_FILE_BYTES) return "too large";
  // A symlinked parent folder could still lead out of the checkout.
  if (!inside(realSource, await NodeFSP.realpath(from))) return "outside the repository";
  if (!inside(realWorktree, await realExisting(NodePath.dirname(dest))))
    return "outside the worktree";
  return null;
}

/** Resolves the nearest existing ancestor, so a folder that is not there yet resolves too. */
async function realExisting(target: string): Promise<string> {
  try {
    return await NodeFSP.realpath(target);
  } catch {
    const parent = NodePath.dirname(target);
    return parent === target
      ? target
      : NodePath.join(await realExisting(parent), NodePath.basename(target));
  }
}

// Copy files that match .worktreeinclude (gitignore syntax)
// AND are gitignored, so tracked files are never touched.
export async function copyWorktreeIncludes(
  worktree: string,
  source: string,
  signal?: AbortSignal,
): Promise<CopyResult> {
  const realSource = await NodeFSP.realpath(source);
  const includeStat = await NodeFSP.lstat(NodePath.join(realSource, INCLUDE_FILE)).catch(
    () => null,
  );
  if (includeStat === null || !includeStat.isFile()) return { kind: "no-include-file" };

  const matches = await findIncludedFiles(realSource, signal);
  if (matches.length === 0) return { kind: "copied", copied: [], skipped: [] };

  const ignored = await checkIgnore(realSource, [], matches, signal);
  const realWorktree = await NodeFSP.realpath(worktree);

  const copied: string[] = [];
  const skipped: string[] = [];
  for (const file of ignored) {
    const dest = NodePath.join(realWorktree, file);
    // lstat, unlike exists, also sees a dangling symlink that a copy would write through.
    if ((await NodeFSP.lstat(dest).catch(() => null)) !== null) {
      skipped.push(file);
      continue;
    }
    if ((await unsafeReason(file, realSource, realWorktree, dest)) !== null) {
      skipped.push(file);
      continue;
    }
    await NodeFSP.mkdir(NodePath.dirname(dest), { recursive: true });
    // Clone (APFS/btrfs copy-on-write) when supported, else fall back to a regular copy.
    await NodeFSP.copyFile(
      NodePath.join(realSource, file),
      dest,
      NodeFS.constants.COPYFILE_FICLONE | NodeFS.constants.COPYFILE_EXCL,
    );
    copied.push(file);
  }
  return { kind: "copied", copied, skipped };
}

/** The worktree is still usable without its ignored files, so a failed copy only logs. */
export const copyWorktreeIncludesQuietly = (source: string, worktree: string) =>
  Effect.promise((signal) => copyWorktreeIncludes(worktree, source, signal)).pipe(
    Effect.tap((result) =>
      result.kind === "copied" && result.copied.length + result.skipped.length > 0
        ? Effect.logInfo("copied .worktreeinclude files into the new worktree", {
            worktree,
            copied: result.copied.length,
            skipped: result.skipped,
          })
        : Effect.void,
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("could not copy .worktreeinclude files", { worktree, cause }),
    ),
    Effect.asVoid,
  );

/** Wraps a worktree creator so the new worktree gets the source checkout's include files. */
export const withWorktreeIncludes =
  <
    Args extends ReadonlyArray<unknown>,
    A extends { readonly worktree: { readonly path: string } },
    E,
    R,
  >(
    source: string,
    create: (...args: Args) => Effect.Effect<A, E, R>,
  ) =>
  (...args: Args) =>
    create(...args).pipe(
      Effect.tap((created) => copyWorktreeIncludesQuietly(source, created.worktree.path)),
    );

// Git lists a directory it ignores as a whole, such as node_modules/, as one entry.
// Only directories that a pattern matches or names a path inside are searched, and
// only as deep as the pattern names, so creating a worktree does not walk every file
// in large ignored trees.
async function findIncludedFiles(source: string, signal?: AbortSignal): Promise<string[]> {
  const ignored = splitNul(
    await git(
      source,
      ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"],
      undefined,
      signal,
    ),
  );
  if (ignored.length === 0) return [];

  const ignoreCase = await sourceIgnoresCase(source, signal);
  const patterns = parsePatterns(
    await NodeFSP.readFile(NodePath.join(source, INCLUDE_FILE), "utf8"),
  );
  const matched = new Set(await matchIncludePatterns(source, ignored, ignoreCase, signal));
  const files = ignored.filter((entry) => !isDirectory(entry) && matched.has(entry));
  const searched = new Set<string>();
  // Git also lists an untracked folder that holds ignored entries, which are listed on
  // their own, so only folders Git ignores as a whole are searched.
  const directories = await checkIgnore(source, [], ignored.filter(isDirectory), signal);
  for (const directory of directories) {
    if (matched.has(directory)) {
      searched.add(directory);
      continue;
    }
    for (const pattern of patterns) {
      const inside = searchedPathInside(pattern, directory, ignoreCase);
      if (inside !== null) searched.add(inside);
    }
  }
  if (searched.size === 0) return files;

  const pathspecs = [...searched].map(
    (path) => `:(${ignoreCase ? "literal,icase" : "literal"})${path}`,
  );
  const inside: string[] = [];
  for (const batch of commandLineBatches(pathspecs)) {
    const listed = await git(
      source,
      ["ls-files", "--others", "--ignored", `--exclude-from=${INCLUDE_FILE}`, "-z", "--", ...batch],
      undefined,
      signal,
    );
    inside.push(...splitNul(listed));
  }
  return [...new Set([...files, ...inside])];
}

// Windows caps a command line at 32,767 characters, so a pattern such as `**/.env` in a
// repo with many ignored folders searches them over several Git calls.
const COMMAND_LINE_BATCH_CHARS = 16_000;

function commandLineBatches(args: string[]): string[][] {
  const batches: string[][] = [];
  let batch: string[] = [];
  let length = 0;
  for (const arg of args) {
    if (batch.length > 0 && length + arg.length + 1 > COMMAND_LINE_BATCH_CHARS) {
      batches.push(batch);
      batch = [];
      length = 0;
    }
    batch.push(arg);
    length += arg.length + 1;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

// Match entries against .worktreeinclude alone, in a scratch repository where no other
// ignore rules apply. Directory entries keep their trailing slash, so directory
// patterns match them without anything on disk.
async function matchIncludePatterns(
  source: string,
  entries: string[],
  ignoreCase: boolean,
  signal?: AbortSignal,
): Promise<string[]> {
  const scratch = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cmdeck-worktree-include-"));
  try {
    // An empty template keeps the user's template `info/exclude` out of the matching.
    await git(scratch, ["init", "-q", "--template="], undefined, signal);
    return await checkIgnore(
      scratch,
      [
        "-c",
        `core.excludesFile=${NodePath.join(source, INCLUDE_FILE)}`,
        "-c",
        `core.ignoreCase=${ignoreCase}`,
      ],
      entries,
      signal,
    );
  } finally {
    await NodeFSP.rm(scratch, { recursive: true, force: true });
  }
}

// The scratch repository would otherwise take core.ignoreCase from the temp folder.
async function sourceIgnoresCase(source: string, signal?: AbortSignal): Promise<boolean> {
  try {
    return (
      (
        await git(source, ["config", "--type=bool", "core.ignoreCase"], undefined, signal)
      ).trim() === "true"
    );
  } catch {
    // `git config` exits 1 when the key is unset.
    return false;
  }
}

function parsePatterns(contents: string): string[] {
  // Git skips a leading UTF-8 byte order mark in exclude files.
  return contents
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line !== "" && !line.startsWith("#") && !line.startsWith("!"));
}

// An anchored pattern can name a path inside `directory` when their literal starts overlap;
// without `**` it matches only its own depth. Returns the narrowest path to search: the whole
// path without a glob, else the folder before its first glob, or `directory` itself.
function searchedPathInside(
  pattern: string,
  rawDirectory: string,
  ignoreCase: boolean,
): string | null {
  // Git folds only ASCII letters when it ignores case.
  const fold = (text: string) =>
    ignoreCase ? text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase()) : text;
  const path = fold(pattern.replace(/^\//, ""));
  const directory = fold(rawDirectory);
  const depth = (text: string) => text.replace(/\/$/, "").split("/").length;
  if (depth(path) < 2) return null;
  if (!path.includes("**") && depth(directory) >= depth(path)) return null;
  const globAt = path.search(/[*?[\\]/);
  const literal = globAt === -1 ? path : path.slice(0, globAt);
  if (!literal.startsWith(directory) && !directory.startsWith(literal)) return null;
  const searched = globAt === -1 ? literal : literal.slice(0, literal.lastIndexOf("/") + 1);
  return searched.length > directory.length ? searched : directory;
}
