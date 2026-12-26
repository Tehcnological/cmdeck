// oxlint-disable effecttsgo/node-builtin-import -- lstat, typed readdir and no-follow opens need node:fs.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { KnowledgeSourceKind } from "@t3tools/contracts/fork";

import { isDefaultExcluded, isSecretPath, type IgnoreRules, parseIgnore } from "./ignore.ts";

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_SOURCE_BYTES = 100 * 1024 * 1024;
const MAX_SOURCE_FILES = 5_000;
/** A NUL in the first bytes marks a binary file. */
const BINARY_SNIFF_BYTES = 8_000;

/** The host the server runs on, from HostProcess. */
export interface HostEnv {
  readonly platform: NodeJS.Platform;
  readonly home: string;
}

const caseInsensitive = (env: HostEnv) => env.platform === "win32" || env.platform === "darwin";

const fold = (env: HostEnv, path: string) => (caseInsensitive(env) ? path.toLowerCase() : path);

/** True when `child` is `parent` or inside it. */
const isWithin = (env: HostEnv, parent: string, child: string): boolean => {
  const relative = NodePath.relative(fold(env, parent), fold(env, child));
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
};

/** A case-only rename leaves a path the same one on a case-insensitive file system. */
const samePath = (env: HostEnv, left: string | null, right: string) =>
  left !== null && fold(env, left) === fold(env, right);

const systemFolders = (env: HostEnv) =>
  env.platform === "win32"
    ? ["Windows", "Program Files", "Program Files (x86)", "ProgramData"].map((name) =>
        NodePath.join(NodePath.parse(env.home).root, name),
      )
    : // Not /var or /private: macOS keeps per-user temporary folders below them.
      ["/bin", "/boot", "/dev", "/etc", "/lib", "/proc", "/sbin", "/sys", "/usr", "/System"];

/** Why a resolved path may not be a source, or null when it may. */
export const refusalFor = (env: HostEnv, real: string): string | null => {
  if (NodePath.parse(real).root === real) {
    return "A whole drive or the file system root cannot be a source.";
  }
  // The home folder, or a folder holding it, would take in every credential folder below it.
  if (isWithin(env, real, env.home)) {
    return "Your home folder, or a folder that holds it, cannot be a source.";
  }
  if (systemFolders(env).some((folder) => isWithin(env, folder, real))) {
    return "A system folder cannot be a source.";
  }
  const segments = real.slice(NodePath.parse(real).root.length).split(NodePath.sep).join("/");
  if (isSecretPath(segments, false) || isSecretPath(segments, true)) {
    return "Credential and password folders and files are never indexed.";
  }
  return null;
};

export type ResolvedSource =
  | { readonly _tag: "Ok"; readonly path: string }
  | { readonly _tag: "Refused"; readonly message: string };

/**
 * The real path a source names, after symlinks, checked against the refusals. A notes folder must
 * sit inside the project and is created when missing.
 */
export const resolveSourcePath = async (input: {
  readonly env: HostEnv;
  readonly projectRoot: string;
  readonly kind: KnowledgeSourceKind;
  readonly path: string;
}): Promise<ResolvedSource> => {
  const requested = NodePath.resolve(input.projectRoot, input.path);
  const outsideProject = {
    _tag: "Refused",
    message: "The notes folder must be inside the project.",
  } as const;
  const projectReal = await NodeFS.promises.realpath(input.projectRoot).catch(() => null);
  if (input.kind === "notes") {
    if (projectReal === null || !isWithin(input.env, input.projectRoot, requested)) {
      return outsideProject;
    }
    // Check the deepest folder that exists before creating any below it: a link there would
    // otherwise have the folders made outside the project.
    let existing = requested;
    while ((await NodeFS.promises.lstat(existing).catch(() => null)) === null) {
      // The project folder itself vanished: stop before climbing out of it (or looping at a root).
      if (
        samePath(input.env, existing, NodePath.resolve(input.projectRoot)) ||
        existing === NodePath.dirname(existing)
      ) {
        return outsideProject;
      }
      existing = NodePath.dirname(existing);
    }
    let parentReal = await NodeFS.promises.realpath(existing).catch(() => null);
    if (parentReal === null || !isWithin(input.env, projectReal, parentReal)) {
      return outsideProject;
    }
    // One level at a time, each confirmed to resolve to itself: a folder swapped for a link after
    // its check stops the climb before any folder below it is made outside the project.
    for (const segment of NodePath.relative(existing, requested).split(NodePath.sep)) {
      if (segment === "") continue;
      const next = NodePath.join(parentReal, segment);
      await NodeFS.promises.mkdir(next).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      const nextReal = await NodeFS.promises.realpath(next).catch(() => null);
      if (!samePath(input.env, nextReal, next)) return outsideProject;
      parentReal = next;
    }
  }
  const real = await NodeFS.promises.realpath(requested).catch(() => null);
  if (real === null) return { _tag: "Refused", message: "Nothing exists at that path." };
  if (input.kind === "notes" && (projectReal === null || !isWithin(input.env, projectReal, real))) {
    return outsideProject;
  }
  const stat = await NodeFS.promises.stat(real);
  if (input.kind === "file" ? !stat.isFile() : !stat.isDirectory()) {
    return {
      _tag: "Refused",
      message: input.kind === "file" ? "That path is not a file." : "That path is not a folder.",
    };
  }
  const refusal = refusalFor(input.env, real);
  return refusal === null ? { _tag: "Ok", path: real } : { _tag: "Refused", message: refusal };
};

/** The absolute path of a file a source holds. */
export const sourceFilePath = (sourcePath: string, kind: KnowledgeSourceKind, relPath: string) =>
  kind === "file" ? sourcePath : NodePath.join(sourcePath, ...relPath.split("/"));

export interface FoundFile {
  readonly relPath: string;
  readonly absPath: string;
  readonly size: number;
  readonly mtimeMs: number;
}

export interface Walk {
  readonly files: ReadonlyArray<FoundFile>;
  /** Files over a size cap. Excluded and binary files are not counted here. */
  readonly skipped: number;
  /** Subfolders that could not be listed; their files keep what the index already holds. */
  readonly unlisted: ReadonlyArray<string>;
}

/**
 * Fails when `path`, or a folder above it, was swapped for a symlink or junction since the source
 * was resolved: source paths are stored resolved, so a path still in place resolves to itself.
 */
const assertNotRelinked = async (env: HostEnv, path: string) => {
  if (!samePath(env, await NodeFS.promises.realpath(path), path)) {
    throw new Error(`${path} is now a link; remove the source and add it again.`);
  }
};

/** A regular file's text, or null when it is not one, is binary, or outgrew the cap. */
export const readText = async (
  env: HostEnv,
  absPath: string,
): Promise<{ readonly text: string; readonly hash: string } | null> => {
  const resolvesToItself = async () =>
    samePath(env, await NodeFS.promises.realpath(absPath).catch(() => null), absPath);
  // A folder above the file swapped for a link since the walk makes it resolve elsewhere.
  if (!(await resolvesToItself())) return null;
  // O_NOFOLLOW refuses a file swapped for a symlink after the walk; Windows has no such flag.
  const flags = NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NOFOLLOW ?? 0);
  const handle = await NodeFS.promises.open(absPath, flags).catch(() => null);
  if (handle === null) return null;
  try {
    // A swap between the check and the open makes the open follow the link: confirm afterwards
    // that the path still resolves to itself and names the opened file (`ino` is the NTFS file id).
    const stat = await handle.stat({ bigint: true });
    const named = await NodeFS.promises.stat(absPath, { bigint: true }).catch(() => null);
    if (!(await resolvesToItself()) || named?.dev !== stat.dev || named.ino !== stat.ino) {
      return null;
    }
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
    const bytes = await handle.readFile();
    if (bytes.byteLength > MAX_FILE_BYTES) return null;
    if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return null;
    return {
      text: bytes.toString("utf8"),
      hash: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
    };
  } finally {
    await handle.close();
  }
};

const loadGitignore = async (env: HostEnv, root: string): Promise<IgnoreRules | null> => {
  const path = NodePath.join(root, ".gitignore");
  const stat = await NodeFS.promises.lstat(path).catch(() => null);
  if (stat === null || !stat.isFile()) return null;
  const read = await readText(env, path);
  return read === null ? null : parseIgnore(read.text, caseInsensitive(env));
};

/**
 * The files of a source, never following a symlink or junction: default excludes first (no
 * `.gitignore` rule can bring those back), then the root `.gitignore`, then the size caps.
 * `shouldStop` is checked between folders so a cancelled walk ends early.
 */
export const walkSource = async (
  env: HostEnv,
  root: string,
  kind: KnowledgeSourceKind,
  shouldStop: () => boolean = () => false,
): Promise<Walk> => {
  if (kind === "file") {
    await assertNotRelinked(env, root);
    const stat = await NodeFS.promises.lstat(root);
    if (!stat.isFile()) return { files: [], skipped: 0, unlisted: [] };
    const tooLarge = stat.size > MAX_FILE_BYTES;
    return {
      files: tooLarge
        ? []
        : [
            {
              relPath: NodePath.basename(root),
              absPath: root,
              size: stat.size,
              mtimeMs: Math.trunc(stat.mtimeMs),
            },
          ],
      skipped: tooLarge ? 1 : 0,
      unlisted: [],
    };
  }
  const gitignore = await loadGitignore(env, root);
  const files: Array<FoundFile> = [];
  const unlisted: Array<string> = [];
  let skipped = 0;
  let total = 0;
  const pending = [""];
  while (pending.length > 0 && !shouldStop()) {
    const relDir = pending.shift()!;
    const dir = NodePath.join(root, relDir);
    // An empty listing would drop a folder's files from the index: an unreadable source fails the
    // run, an unreadable subfolder keeps its files. File contents are guarded again by `readText`.
    let entries: Array<NodeFS.Dirent>;
    try {
      entries = await NodeFS.promises.readdir(dir, { withFileTypes: true });
      await assertNotRelinked(env, dir);
    } catch (error) {
      if (relDir === "") throw error;
      unlisted.push(relDir);
      continue;
    }
    for (const entry of entries.toSorted((left, right) => left.name.localeCompare(right.name))) {
      if (entry.isSymbolicLink()) continue;
      const relPath = relDir === "" ? entry.name : `${relDir}/${entry.name}`;
      const isDir = entry.isDirectory();
      if (!isDir && !entry.isFile()) continue;
      if (isDefaultExcluded(relPath, isDir) || gitignore?.ignores(relPath, isDir) === true)
        continue;
      if (isDir) {
        pending.push(relPath);
        continue;
      }
      const absPath = NodePath.join(root, relPath);
      const stat = await NodeFS.promises.lstat(absPath).catch(() => null);
      if (stat === null || !stat.isFile()) continue;
      if (
        stat.size > MAX_FILE_BYTES ||
        total + stat.size > MAX_SOURCE_BYTES ||
        files.length >= MAX_SOURCE_FILES
      ) {
        skipped++;
        continue;
      }
      total += stat.size;
      files.push({ relPath, absPath, size: stat.size, mtimeMs: Math.trunc(stat.mtimeMs) });
    }
  }
  return { files, skipped, unlisted };
};
