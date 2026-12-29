// oxlint-disable effecttsgo/node-builtin-import -- module hooks run synchronously, outside Effect.
// Fork-only. A workflow file runs in the server with its rights, so it is imported only once a
// person approved its exact bytes (WI-1.06). Approved code is not sandboxed: approval is the boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeVM from "node:vm";

import {
  type PendingWorkflowFile,
  WORKFLOW_NEEDS_APPROVAL,
  WorkflowTrustError,
} from "@t3tools/contracts/fork";
import type { WorkflowDefinitionProblem } from "@t3tools/contracts/workflow";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as AuditLog from "../audit/AuditLog.ts";

export const NEEDS_APPROVAL = WORKFLOW_NEEDS_APPROVAL;

export type TrustSource = "preset" | "user";

// Module-wide, so they assume one runtime whose loads run one at a time (its `loading` semaphore).
// An approved file's address, and its real path as checked, each to that real address.
const redirects = new Map<string, string>();
// Approved bytes by real address, served in place of what is on disk while that file loads.
const serving = new Map<string, Uint8Array>();
const addressIn = (known: ReadonlyMap<string, unknown>, specifier: string) => {
  if (known.size === 0) return undefined;
  const address = specifier.startsWith("file:")
    ? specifier.replace(/[?#].*$/s, "")
    : /^(?:\/|[A-Za-z]:[\\/])/.test(specifier)
      ? NodeURL.pathToFileURL(specifier).href
      : undefined;
  return address !== undefined && known.has(address) ? address : undefined;
};
// A file with no `import` or `export` loads as CommonJS, kept by the real path it loaded from.
// That path is the gate's (the case on disk on Windows), so the gate forgets it around each load.
const commonJs = NodeModule.createRequire(import.meta.url).cache;
// Process-wide and kept: approved modules (workflow files and helpers that passed), each with the
// workflow file a refused helper is held for. Every file they import is checked whenever it loads,
// so a dynamic `import()` in a step or a load that overran its deadline is checked too. No package
// is exempt: the server bundles its own, so a `node_modules` a workflow reaches is never the server's.
const parents = new Map<string, string | undefined>();
// The files those modules reached, by address: each load of one is checked against `approvals`.
const helpers = new Map<string, string | undefined>();
// The server's own modules: files that loaded unchecked as no workflow had reached them, and
// modules loaded before the hooks that said so (Node lists no loaded ES modules).
const serverLoaded = new Set<string>();
/** Marks the module at `url` as the server's own, so its imports are never held for approval. */
export const serverModule = (url: string) => {
  serverLoaded.add(url);
};
// Workflow folders by native real address: a file in one is checked whoever imports it (a `data:` module).
const folders = new Set<string>();
// Node keeps the case a file was asked for, and Windows paths ignore case.
const caseKey = (address: string) =>
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Node's module hooks run outside Effect.
  process.platform === "win32" ? address.toLowerCase() : address;
const underFolder = (address: string) => {
  const key = caseKey(address);
  return [...folders].some((folder) => key.startsWith(folder));
};
/**
 * Whether an import's address is in a workflows folder, as asked for or resolved natively (Node's JS
 * realpath keeps an 8.3 short name, `CHRISD~1`). Both count: a link swapped in after Node resolved
 * it can point outside. A UNC address (`file://127.0.0.1/C$/`) or one that cannot be resolved
 * counts as inside, so it is checked.
 */
export const inFolder = (address: string) => {
  if (folders.size === 0) return false;
  if (new URL(address).host !== "" || underFolder(address)) return true;
  try {
    return underFolder(
      NodeURL.pathToFileURL(NodeFS.realpathSync.native(NodeURL.fileURLToPath(address))).href,
    );
  } catch {
    return true;
  }
};
// Approved hashes by path as last read or written, for checks outside a gated load.
const approvals = new Map<string, string>();
// The gated load running now: what it refused, with each hash (none when unreadable).
let checking:
  | { readonly workflow: string; readonly refused: Map<string, string | undefined> }
  | undefined;
// Holds a helper refused outside a gated load until a person approves it.
let holdLate: ((helper: string, workflow: string | undefined) => void) | undefined;
/** Holds `file` for `workflow` (the gated load running, or any) and refuses it. */
const refuse = (file: string, workflow: string | undefined, sha256?: string): never => {
  if (checking !== undefined && (workflow ?? checking.workflow) === checking.workflow) {
    checking.refused.set(file, sha256);
  } else holdLate?.(file, workflow);
  throw new Error(`${file} needs approval.`);
};
const bare = (url: string) => url.replace(/[?#].*$/s, "");
// No wait for a writer when a FIFO is opened (POSIX only; Windows has no FIFOs at a path).
const noWait = NodeFS.constants.O_NONBLOCK ?? 0;
/** `file`'s bytes, read synchronously only when it is a regular file: a FIFO would stop the server. */
const readRegularSync = (file: string) => {
  let fd: number | undefined;
  try {
    if (!NodeFS.statSync(file).isFile()) return undefined;
    fd = NodeFS.openSync(file, NodeFS.constants.O_RDONLY | noWait);
    return NodeFS.fstatSync(fd).isFile() ? NodeFS.readFileSync(fd) : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) NodeFS.closeSync(fd);
  }
};
/** Whether `file` exists but is not a regular file (a FIFO), following links. */
const oddFile = (file: string) => {
  try {
    return NodeFS.statSync(file, { throwIfNoEntry: false })?.isFile() === false;
  } catch {
    return false;
  }
};
/**
 * The package.json files Node may read to resolve `specifier` from `parent`, with the file it names
 * when it is a path. Node reads them with a blocking open, so a FIFO among them would stop the server.
 */
const packageFiles = (specifier: string, parent: string | undefined) => {
  const from = parent?.startsWith("file:") ? NodeURL.fileURLToPath(parent) : undefined;
  const candidate = specifier.startsWith("file:")
    ? NodeURL.fileURLToPath(bare(specifier))
    : NodePath.isAbsolute(specifier)
      ? specifier
      : from !== undefined && /^\.\.?(?:[\\/]|$)/.test(specifier)
        ? NodePath.resolve(NodePath.dirname(from), specifier)
        : undefined;
  const name =
    candidate === undefined && !/^(?:#|[A-Za-z][\w+.-]*:)/.test(specifier)
      ? specifier
          .split("/")
          .slice(0, specifier.startsWith("@") ? 2 : 1)
          .join("/")
      : undefined;
  const files = (): ReadonlyArray<string> =>
    [candidate, from].flatMap((start) => {
      if (start === undefined) return [];
      const found: Array<string> = [];
      for (let directory = NodePath.dirname(start); ; directory = NodePath.dirname(directory)) {
        found.push(NodePath.join(directory, "package.json"));
        if (name !== undefined)
          found.push(NodePath.join(directory, "node_modules", name, "package.json"));
        if (NodePath.dirname(directory) === directory) return found;
      }
    });
  return { candidate, files };
};
/** The `type` of the nearest package.json, as Node reads it for a `.js` or `.ts` file. */
const packageType = (file: string) => {
  for (let directory = NodePath.dirname(file); ; directory = NodePath.dirname(directory)) {
    // Node's getPackageScopeConfig stops at the package boundary, before `node_modules/package.json`.
    if (NodePath.basename(directory) === "node_modules") return undefined;
    const bytes = readRegularSync(NodePath.join(directory, "package.json"));
    if (bytes !== undefined) {
      try {
        const type: unknown = JSON.parse(new TextDecoder().decode(bytes)).type;
        return type === "module" || type === "commonjs" ? type : undefined;
      } catch {
        return undefined;
      }
    }
    if (NodePath.dirname(directory) === directory) return undefined;
  }
};
/**
 * The format Node would give `source` as `file`, so checked bytes are loaded without Node reading the
 * file again (a FIFO swapped in would block it). With no package type, ESM syntax decides, as in Node.
 */
const formatOf = (file: string, source: Uint8Array) => {
  const extension = NodePath.extname(file).toLowerCase();
  if (extension === ".json") return "json";
  const typescript = /^\.[cm]?ts$/.test(extension);
  const suffix = typescript ? "-typescript" : "";
  if (/^\.m[jt]s$/.test(extension)) return `module${suffix}`;
  if (/^\.c[jt]s$/.test(extension)) return `commonjs${suffix}`;
  const type = packageType(file);
  if (type !== undefined) return `${type}${suffix}`;
  try {
    // A hashbang is valid at the top of a file, not inside the function body it is tried in.
    const text = new TextDecoder().decode(source).replace(/^#!.*/, "");
    const code = typescript ? NodeModule.stripTypeScriptTypes(text) : text;
    // Compiled, never run: only a module's syntax fails as a CommonJS function body.
    // oxlint-disable-next-line no-new -- compiled only to see whether it throws.
    new NodeVM.Script(`(function (exports, require, module, __filename, __dirname) {${code}\n})`);
    return `commonjs${suffix}`;
  } catch {
    return `module${suffix}`;
  }
};
const textHash = (bytes: Uint8Array) =>
  NodeCrypto.createHash("sha256")
    .update(new TextEncoder().encode(new TextDecoder().decode(bytes)))
    .digest("hex");
let hooked = false;
const serveApproved = () => {
  if (hooked) return;
  hooked = true;
  // Loaded before these hooks: this module (its chunk, in a build) and the main entry.
  serverModule(import.meta.url);
  const main = process.argv[1];
  try {
    if (main !== undefined) serverModule(NodeURL.pathToFileURL(NodeFS.realpathSync(main)).href);
  } catch {
    // No main file to resolve: nothing to mark.
  }
  NodeModule.registerHooks({
    // Sent to the real path found at the check, not resolved again: resolving would follow a
    // symlink swapped in since. Loading from the real path keeps relative imports beside the target.
    resolve(specifier, context, next) {
      const address = addressIn(redirects, specifier);
      if (address !== undefined) {
        const query = specifier.startsWith("file:") ? specifier.slice(address.length) : "";
        return { url: redirects.get(address)! + query, shortCircuit: true };
      }
      const parent = context.parentURL === undefined ? undefined : bare(context.parentURL);
      const tracked = parent !== undefined && parents.has(parent);
      const { candidate, files } = packageFiles(specifier, parent);
      if (
        tracked ||
        (parent?.startsWith("file:") === true && inFolder(parent)) ||
        (candidate !== undefined && inFolder(NodeURL.pathToFileURL(candidate).href))
      ) {
        const odd = files().find(oddFile);
        if (odd !== undefined) return refuse(odd, tracked ? parents.get(parent) : undefined);
      }
      const resolved = next(specifier, context);
      const url = bare(resolved.url);
      if (url.startsWith("file:") && (tracked || inFolder(url))) {
        // Node reads these from disk itself, past the load hook, so checked bytes are not what runs.
        if (/\.(?:node|wasm)$/i.test(url)) {
          throw new Error(`${url}: a workflow cannot load a native addon or WebAssembly module.`);
        }
        helpers.set(
          url,
          (parent === undefined ? undefined : parents.get(parent)) ?? helpers.get(url),
        );
      } else if (
        parent !== undefined &&
        // A CommonJS module Node loaded is in its cache; one named by `createRequire` alone is not.
        (serverLoaded.has(parent) ||
          (parent.startsWith("file:") && commonJs[NodeURL.fileURLToPath(parent)] !== undefined))
      ) {
        // The server's own import of a file outside every workflows folder, which loads unchecked
        // had no workflow reached it first: a workflow reaching it does not hold it from the server.
        helpers.delete(url);
      }
      return resolved;
    },
    load(url, context, next) {
      const address = addressIn(serving, url);
      const served = address === undefined ? undefined : serving.get(address);
      if (served !== undefined) {
        const format = formatOf(NodeURL.fileURLToPath(address!), served);
        return { format, source: served, shortCircuit: true };
      }
      // A folder file reaches here without the resolve hook when a later hook resolved it.
      if (!helpers.has(bare(url)) && !(url.startsWith("file:") && inFolder(bare(url)))) {
        if (url.startsWith("file:")) serverLoaded.add(bare(url));
        return next(url, context);
      }
      const workflow = helpers.get(bare(url));
      const file = NodeURL.fileURLToPath(bare(url));
      // Unreadable, or not a regular file (refused unread), is not approved.
      const source = readRegularSync(file);
      const sha256 = source === undefined ? undefined : textHash(source);
      if (source === undefined || sha256 !== approvals.get(file))
        return refuse(file, workflow, sha256);
      parents.set(bare(url), workflow);
      return { format: formatOf(file, source), source, shortCircuit: true };
    },
  });
};

// Keys the hash sent for a file whose text is not shown, so a short secret cannot be guessed from it.
const unshownKey = NodeCrypto.randomBytes(32);
const unshownHash = (text: string) =>
  NodeCrypto.createHmac("sha256", unshownKey).update(text).digest("hex");

/** A test of real file addresses against the real path of `folder`, or the workflows folders. */
const inside = (folder: string | undefined) =>
  folder === undefined
    ? Promise.resolve(underFolder)
    : NodeFS.promises.realpath(folder).then((real) => {
        const key = caseKey(NodeURL.pathToFileURL(real).href + "/");
        return (address: string) => caseKey(address).startsWith(key);
      });

/**
 * Whether `handle` is the file at `at` itself, regular, with no other hard link, and inside. Checked
 * on the open file, so a link swapped in before the open is caught.
 */
const ownFile = async (
  handle: NodeFS.promises.FileHandle,
  at: string,
  within: (address: string) => boolean,
) => {
  const opened = await handle.stat({ bigint: true });
  const there = await NodeFS.promises.lstat(at, { bigint: true });
  const real = await NodeFS.promises.realpath(at);
  return (
    opened.isFile() &&
    opened.nlink === 1n &&
    there.isFile() &&
    there.dev === opened.dev &&
    there.ino === opened.ino &&
    within(NodeURL.pathToFileURL(real).href)
  );
};

/** `at` opened to read, without waiting, when it is a regular file before and after the open. */
const openRegular = async (at: string) => {
  if (!(await NodeFS.promises.stat(at)).isFile()) return undefined;
  const handle = await NodeFS.promises.open(at, NodeFS.constants.O_RDONLY | noWait);
  if ((await handle.stat()).isFile()) return handle;
  await handle.close();
  return undefined;
};

/** `file`'s text, links followed, read only when it is a regular file: a FIFO waits for a writer. */
export const readRegular = (file: string) =>
  Effect.tryPromise({
    try: async () => {
      const handle = await openRegular(file);
      if (handle === undefined) throw new Error(`${file} is not a regular file.`);
      try {
        return new TextDecoder().decode(await handle.readFile());
      } finally {
        await handle.close();
      }
    },
    catch: () => new WorkflowTrustError({ reason: "The file could not be read." }),
  });

/**
 * Reads `file` once: `source` is its text only when it is its own regular file inside `folder` (or a
 * workflows folder a load checked) before and after the read, so a planted link shows nothing.
 * Else `source` says where to read it. A non-regular file (a FIFO waits for a writer) is not read.
 */
export const readShown = Effect.fn("WorkflowTrust.readShown")(function* (
  file: string,
  folder?: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const real = yield* fileSystem.realPath(file);
  const read = yield* Effect.tryPromise({
    try: async () => {
      const handle = await openRegular(real);
      if (handle === undefined) return undefined;
      try {
        const bytes = await handle.readFile();
        return { bytes, own: await ownFile(handle, real, await inside(folder)) };
      } finally {
        await handle.close();
      }
    },
    catch: () => new WorkflowTrustError({ reason: "The file could not be read." }),
  });
  const text = read === undefined ? "" : new TextDecoder().decode(read.bytes);
  const shown = read?.own === true && (yield* fileSystem.realPath(file)) === real;
  return {
    text,
    inside: shown,
    source: shown
      ? text
      : `This file is outside the workflows folder or linked from elsewhere, so it is not shown here. Read ${real} on the server itself.`,
  };
});

export const LINKED = "This file links outside the workflows folder; edit it on the server.";

/**
 * Writes `text` to `file` in `folder` without following a link: a new file is created exclusively, and
 * one already there is changed only when it is the folder's own (as `readShown` would show it),
 * checked on the open file before it is emptied. Fails with `LINKED` when it is not.
 */
export const writeOwn = (file: string, folder: string, text: string) =>
  Effect.tryPromise({
    try: async () => {
      const there = await NodeFS.promises.lstat(file).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code === "ENOENT") return undefined;
        throw cause;
      });
      if (there === undefined) {
        await NodeFS.promises.writeFile(file, text, { flag: "wx" });
        return true;
      }
      if (!there.isFile()) return false;
      // Not truncated on open: only once it is known to be the folder's own file.
      const handle = await NodeFS.promises.open(file, NodeFS.constants.O_WRONLY | noWait);
      try {
        if (!(await ownFile(handle, file, await inside(folder)))) return false;
        await handle.truncate(0);
        await handle.writeFile(text);
        return true;
      } finally {
        await handle.close();
      }
    },
    catch: (cause) =>
      new WorkflowTrustError({ reason: cause instanceof Error ? cause.message : String(cause) }),
  }).pipe(
    Effect.flatMap((written) =>
      written ? Effect.void : Effect.fail(new WorkflowTrustError({ reason: LINKED })),
    ),
  );

/** What a file that is not approved loads as. Shaped like a failed load, so the runtime reports it. */
export interface Withheld {
  readonly problem: WorkflowDefinitionProblem;
  readonly definitions?: undefined;
  /** Each refused helper, its text left for the runtime to read (as `HelperSource`). */
  readonly helpers: Map<string, string | null | undefined>;
}

export class WorkflowTrust extends Context.Service<
  WorkflowTrust,
  {
    /**
     * `load` `file` when `source`, as the caller read it, is approved. While `load` runs, importing
     * `file` gets those bytes, so a write after the read cannot swap what runs. A change loses approval.
     * With `draftOf`, `file` is an unsaved draft of that workflow: its bytes count as approved, and a
     * helper it needs is held for that workflow.
     */
    readonly gated: <A>(
      file: string,
      source: string,
      load: (from: string) => Effect.Effect<A>,
      draftOf?: string,
    ) => Effect.Effect<A | Withheld>;
    /** Files held back since they were last looked at, as they are on disk now. */
    readonly pending: Effect.Effect<ReadonlyArray<PendingWorkflowFile>>;
    /** Approves a held-back file, only while its bytes still hash to `sha256`. */
    readonly approve: (file: string, sha256: string) => Effect.Effect<void, WorkflowTrustError>;
    /** Approves `source` as the file `name` in `directory`, for a save in the editor or a preset. */
    readonly record: (
      directory: string,
      name: string,
      source: string,
      from: TrustSource,
    ) => Effect.Effect<void>;
    /** Each file approved while it was held back, for the runtime to load it. */
    readonly approvals: Stream.Stream<string>;
  }
>()("t3/fork/workflowTrust/WorkflowTrust") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const digester = yield* Digest.Digest;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const audit = yield* AuditLog.AuditLog;
  const approved = yield* PubSub.unbounded<string>();
  /** Each held file, and the workflow files to load again once it is approved. */
  const held = new Map<string, Set<string>>();
  const hold = (file: string, workflow: string | undefined) => {
    const workflows = held.get(file) ?? new Set<string>();
    if (workflow !== undefined) workflows.add(workflow);
    held.set(file, workflows);
  };
  holdLate = hold;

  const hash = (bytes: Uint8Array) =>
    digester.digest(Digest.sha256, bytes).pipe(Effect.orDie, Effect.map(Hex.encode));
  // Approval covers the text as the runtime decodes it, so a BOM hashes the same everywhere.
  const hashSource = (source: string) => hash(new TextEncoder().encode(source));
  const approvalOf = (file: string) =>
    sql<{ readonly sha256: string }>`SELECT sha256 FROM workflow_trust WHERE path = ${file}`.pipe(
      Effect.map((rows) => rows[0]?.sha256),
    );
  const store = Effect.fn("WorkflowTrust.store")(function* (
    file: string,
    sha256: string,
    from: TrustSource,
  ) {
    const at = yield* Clock.currentTimeMillis;
    yield* sql`INSERT INTO workflow_trust (path, sha256, source, approved_at)
      VALUES (${file}, ${sha256}, ${from}, ${at})
      ON CONFLICT (path) DO UPDATE SET sha256 = excluded.sha256, source = excluded.source,
        approved_at = excluded.approved_at`;
    approvals.set(file, sha256);
    yield* audit.append({ kind: "workflow.approved", subject: file, detail: { sha256, from } });
    const workflows = held.get(file);
    if (held.delete(file)) yield* PubSub.publishAll(approved, workflows!);
  });

  const revoke = Effect.fn("WorkflowTrust.revoke")(function* (
    file: string,
    detail: AuditLog.AuditEventInput["detail"],
  ) {
    yield* sql`DELETE FROM workflow_trust WHERE path = ${file}`;
    approvals.delete(file);
    yield* audit.append({ kind: "workflow.approval_revoked", subject: file, detail });
  });

  const gated = <A>(
    file: string,
    source: string,
    load: (from: string) => Effect.Effect<A>,
    draftOf?: string,
  ) => {
    const workflow = draftOf ?? file;
    const withheld = (message: string): Withheld => ({
      problem: { message, file: path.basename(workflow) },
      helpers: new Map(),
    });
    return Effect.gen(function* () {
      const bytes = new TextEncoder().encode(source);
      const sha256 = yield* hash(bytes);
      // Read before anything is served, so a failed read leaves nothing behind.
      const rows = yield* sql<{
        readonly path: string;
        readonly sha256: string;
      }>`SELECT path, sha256 FROM workflow_trust`;
      const was = new Map(rows.map((row) => [row.path, row.sha256]));
      approvals.clear();
      for (const [at, sha] of was) approvals.set(at, sha);
      // Unresolved, it would not match the real addresses imports load from: not checked, so not run.
      // Native, as `inFolder` resolves imports, so 8.3 names are expanded on both sides.
      const realFolder = yield* Effect.tryPromise({
        try: () => NodeFS.promises.realpath(path.dirname(path.resolve(workflow))),
        catch: () => new WorkflowTrustError({ reason: "The workflows folder could not be found." }),
      });
      const folder = caseKey(NodeURL.pathToFileURL(realFolder).href + "/");
      // Every file in it is gated, so the server's own later imports from it would be refused.
      const own = yield* Effect.forEach(
        [NodeURL.fileURLToPath(import.meta.url), process.execPath],
        (at) => fileSystem.realPath(at).pipe(Effect.orElseSucceed(() => at)),
      );
      if (
        path.dirname(realFolder) === realFolder ||
        own.some((at) => caseKey(NodeURL.pathToFileURL(at).href).startsWith(folder))
      ) {
        return withheld(
          "Its folder is the top of a drive or holds the server's own files, so nothing in it runs as a workflow. Keep workflow files in a folder of their own.",
        );
      }
      folders.add(folder);
      const trusted = draftOf === undefined ? was.get(file) : sha256;
      if (trusted === sha256) {
        if (draftOf === undefined) held.delete(file);
        serveApproved();
        const resolved = path.resolve(file);
        // Gone since the read (an atomic save): load at its own address, as approved bytes still.
        const real = yield* fileSystem
          .realPath(resolved)
          .pipe(Effect.orElseSucceed(() => resolved));
        const address = NodeURL.pathToFileURL(resolved).href;
        const realAddress = NodeURL.pathToFileURL(real).href;
        const loadedFrom = NodeURL.fileURLToPath(realAddress);
        redirects.set(address, realAddress).set(realAddress, realAddress);
        serving.set(realAddress, bytes);
        parents.set(realAddress, workflow);
        delete commonJs[loadedFrom];
        const check = { workflow, refused: new Map<string, string | undefined>() };
        checking = check;
        const loaded = yield* load(file).pipe(
          Effect.exit,
          Effect.ensuring(
            Effect.sync(() => {
              if (checking === check) checking = undefined;
              redirects.delete(address);
              redirects.delete(realAddress);
              serving.delete(realAddress);
              delete commonJs[loadedFrom];
            }),
          ),
        );
        // However the load ended: a refused helper may surface as a failure or a defect.
        if (check.refused.size === 0) return yield* loaded;
        for (const [helper, now] of check.refused) {
          const prior = was.get(helper);
          // Unreadable (an editor's atomic save) is held, not revoked: the same bytes may come back.
          if (prior !== undefined && now !== undefined) {
            yield* revoke(helper, { approved: prior, now, by: workflow });
          }
          hold(helper, workflow);
        }
        const names = [...check.refused.keys()];
        return {
          ...withheld(
            draftOf === undefined
              ? NEEDS_APPROVAL
              : `It imports files that are new or changed, so it is not saved until you approve them in Workflows: ${names.join(", ")}`,
          ),
          helpers: new Map(names.map((helper) => [helper, undefined])),
        };
      }
      if (trusted !== undefined) yield* revoke(file, { approved: trusted, now: sha256 });
      hold(file, file);
      return withheld(NEEDS_APPROVAL);
    }).pipe(
      Effect.catch((cause) =>
        Effect.as(
          Effect.logWarning("Could not check a workflow file's approval", { file, cause }),
          withheld("Its approval could not be checked."),
        ),
      ),
    );
  };

  const pending = Effect.suspend(() =>
    Effect.forEach([...held.keys()], (file) =>
      Effect.gen(function* () {
        // A helper can resolve anywhere, through a link an agent planted too: a secret is not shown.
        const { text, inside, source } = yield* readShown(file);
        return [
          {
            name: path.basename(file),
            path: file,
            sha256: inside ? yield* hashSource(text) : unshownHash(text),
            source,
          },
        ];
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        // Kept while unreadable: an editor's atomic save briefly leaves no file to read.
        Effect.orElseSucceed(() => []),
      ),
    ).pipe(Effect.map((files) => files.flat())),
  );

  const approve = Effect.fn("WorkflowTrust.approve")(
    function* (file: string, sha256: string) {
      if (!held.has(file)) {
        return yield* new WorkflowTrustError({ reason: "That file is not waiting for approval." });
      }
      const text = yield* readRegular(file);
      const now = yield* hashSource(text);
      if (now !== sha256 && unshownHash(text) !== sha256) {
        return yield* new WorkflowTrustError({
          reason: "The file changed after it was shown. Review it again before approving.",
        });
      }
      yield* store(file, now, "user");
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const record = Effect.fn("WorkflowTrust.record")(function* (
    directory: string,
    name: string,
    source: string,
    from: TrustSource,
  ) {
    const file = path.join(directory, name);
    const sha256 = yield* hashSource(source);
    if ((yield* approvalOf(file)) === sha256) return;
    yield* store(file, sha256, from);
  }, Effect.orDie);

  return WorkflowTrust.of({
    gated,
    pending,
    approve,
    record,
    approvals: Stream.fromPubSub(approved),
  });
});

/**
 * Below the workflow runtime, which gates on it. It writes to the audit log ForkLayer builds:
 * layers memoize by reference, so `AuditLog.layerService` is one instance for both.
 */
export const layer = Layer.effect(WorkflowTrust, make).pipe(Layer.provide(AuditLog.layerService));

/**
 * Runtime hook: when a file in `directory` is approved, forget it was `seen` so `reload` loads it,
 * for as long as the calling scope lasts.
 */
export const onApproved = Effect.fn("WorkflowTrust.onApproved")(function* <E>(
  directory: string,
  seen: Map<string, unknown>,
  reload: Effect.Effect<unknown, E>,
) {
  const trust = yield* WorkflowTrust;
  const path = yield* Path.Path;
  yield* trust.approvals.pipe(
    Stream.filter((file) => path.dirname(file) === directory),
    Stream.runForEach((file) => {
      seen.delete(path.basename(file));
      return reload.pipe(
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Effect.logWarning("Reloading an approved workflow file failed", cause),
        ),
      );
    }),
    Effect.forkScoped,
  );
});
