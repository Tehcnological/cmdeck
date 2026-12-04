// @effect-diagnostics nodeBuiltinImport:off -- module hooks run synchronously, outside Effect.
// Fork-only. A workflow file runs in the server with its rights, so it is imported only once a
// person approved its exact bytes (WI-1.06). Approved code is not sandboxed: approval is the boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

import {
  type PendingWorkflowFile,
  type WorkflowDefinitionProblem,
  WORKFLOW_NEEDS_APPROVAL,
  WorkflowTrustError,
} from "@t3tools/contracts";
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
// Workflow folders by real address: a file in one is checked whoever imports it (a `data:` module).
const folders = new Set<string>();
// Approved hashes by path as last read or written, for checks outside a gated load.
const approvals = new Map<string, string>();
// The gated load running now: what it refused, with each hash (none when unreadable).
let checking:
  | { readonly workflow: string; readonly refused: Map<string, string | undefined> }
  | undefined;
// Holds a helper refused outside a gated load until a person approves it.
let holdLate: ((helper: string, workflow: string | undefined) => void) | undefined;
const bare = (url: string) => url.replace(/[?#].*$/s, "");
const textHash = (bytes: Uint8Array) =>
  NodeCrypto.createHash("sha256")
    .update(new TextEncoder().encode(new TextDecoder().decode(bytes)))
    .digest("hex");
let hooked = false;
const serveApproved = () => {
  if (hooked) return;
  hooked = true;
  NodeModule.registerHooks({
    // Sent to the real path found at the check, not resolved again: resolving would follow a
    // symlink swapped in since. Loading from the real path keeps relative imports beside the target.
    resolve(specifier, context, next) {
      const address = addressIn(redirects, specifier);
      if (address !== undefined) {
        const query = specifier.startsWith("file:") ? specifier.slice(address.length) : "";
        return { url: redirects.get(address)! + query, shortCircuit: true };
      }
      const resolved = next(specifier, context);
      const url = bare(resolved.url);
      const parent = context.parentURL === undefined ? undefined : bare(context.parentURL);
      if (
        url.startsWith("file:") &&
        ((parent !== undefined && parents.has(parent)) ||
          [...folders].some((folder) => url.startsWith(folder)))
      ) {
        // Node reads these from disk itself, past the load hook, so checked bytes are not what runs.
        if (/\.(?:node|wasm)$/i.test(url)) {
          throw new Error(`${url}: a workflow cannot load a native addon or WebAssembly module.`);
        }
        helpers.set(
          url,
          (parent === undefined ? undefined : parents.get(parent)) ?? helpers.get(url),
        );
      }
      return resolved;
    },
    load(url, context, next) {
      const address = addressIn(serving, url);
      const served = address === undefined ? undefined : serving.get(address);
      if (served !== undefined) return { ...next(url, context), source: served };
      if (!helpers.has(bare(url))) return next(url, context);
      const workflow = helpers.get(bare(url));
      const file = NodeURL.fileURLToPath(bare(url));
      let source: Uint8Array | undefined;
      let sha256: string | undefined;
      try {
        source = NodeFS.readFileSync(file);
        sha256 = textHash(source);
      } catch {
        // Unreadable is not approved.
      }
      if (source === undefined || sha256 !== approvals.get(file)) {
        if (checking !== undefined && (workflow ?? checking.workflow) === checking.workflow) {
          checking.refused.set(file, sha256);
        } else holdLate?.(file, workflow);
        throw new Error(`${file} needs approval.`);
      }
      parents.set(bare(url), workflow);
      return { ...next(url, context), source };
    },
  });
};

// Keys the hash sent for a file whose text is not shown, so a short secret cannot be guessed from it.
const unshownKey = NodeCrypto.randomBytes(32);
const unshownHash = (text: string) =>
  NodeCrypto.createHmac("sha256", unshownKey).update(text).digest("hex");

// Windows paths ignore case, and Node keeps the case a path was asked for.
const caseKey = (address: string) =>
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Node's module hooks run outside Effect.
  process.platform === "win32" ? address.toLowerCase() : address;

/**
 * Whether the open `fd` is the file at `at` itself, with no other hard link, inside one of `folders`
 * (real folder addresses). Checked on the open file, so a link swapped in before the open is caught.
 */
const ownFile = (fd: number, at: string, folders: ReadonlyArray<string>) => {
  const opened = NodeFS.fstatSync(fd, { bigint: true });
  const there = NodeFS.lstatSync(at, { bigint: true });
  const address = caseKey(NodeURL.pathToFileURL(NodeFS.realpathSync.native(at)).href);
  return (
    opened.isFile() &&
    opened.nlink === 1n &&
    there.isFile() &&
    there.dev === opened.dev &&
    there.ino === opened.ino &&
    folders.some((folder) => address.startsWith(caseKey(folder)))
  );
};

/**
 * Reads `file` once. Its `source` is that text only when the file is its own and inside `folder` (or,
 * without one, a workflows folder a load checked): its real path is inside before and after the read,
 * that path is no link, and no other hard link reaches it. A link an agent planted would otherwise show
 * any file on the server. Else `source` says where to read it instead.
 */
export const readShown = Effect.fn("WorkflowTrust.readShown")(function* (
  file: string,
  folder?: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const real = yield* fileSystem.realPath(file);
  const within =
    folder === undefined
      ? [...folders]
      : [NodeURL.pathToFileURL(yield* fileSystem.realPath(folder)).href + "/"];
  const { bytes, own } = yield* Effect.try({
    try: () => {
      const fd = NodeFS.openSync(real, "r");
      try {
        const bytes = NodeFS.readFileSync(fd);
        return { bytes, own: ownFile(fd, real, within) };
      } finally {
        NodeFS.closeSync(fd);
      }
    },
    catch: () => new WorkflowTrustError({ reason: "The file could not be read." }),
  });
  const text = new TextDecoder().decode(bytes);
  const inside = own && (yield* fileSystem.realPath(file)) === real;
  return {
    text,
    inside,
    source: inside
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
  Effect.try({
    try: () => {
      let fd: number;
      let created = true;
      try {
        fd = NodeFS.openSync(file, "wx");
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
        fd = NodeFS.openSync(file, "r+");
        created = false;
      }
      try {
        if (!created) {
          const within = [NodeURL.pathToFileURL(NodeFS.realpathSync.native(folder)).href + "/"];
          if (!ownFile(fd, file, within)) return false;
          NodeFS.ftruncateSync(fd);
        }
        NodeFS.writeFileSync(fd, text);
        return true;
      } finally {
        NodeFS.closeSync(fd);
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
  readonly helpers: ReadonlyArray<string>;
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
  const read = (file: string) =>
    fileSystem.readFile(file).pipe(Effect.map((bytes) => new TextDecoder().decode(bytes)));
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
      helpers: [],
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
      const folder = path.dirname(path.resolve(workflow));
      const realFolder = yield* fileSystem
        .realPath(folder)
        .pipe(Effect.orElseSucceed(() => folder));
      folders.add(NodeURL.pathToFileURL(realFolder).href + "/");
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
          helpers: names,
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
      const text = yield* read(file);
      const now = yield* hashSource(text);
      if (now !== sha256 && unshownHash(text) !== sha256) {
        return yield* new WorkflowTrustError({
          reason: "The file changed after it was shown. Review it again before approving.",
        });
      }
      yield* store(file, now, "user");
    },
    Effect.catchTags({
      PlatformError: () =>
        Effect.fail(new WorkflowTrustError({ reason: "The file could not be read." })),
      SqlError: Effect.die,
    }),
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
