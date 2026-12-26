// oxlint-disable effecttsgo/node-builtin-import -- directory junctions need node:fs symlink types.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as Sqlite from "../../persistence/Sqlite.ts";
import * as AuditLog from "../audit/AuditLog.ts";
import * as WorkflowTrust from "./WorkflowTrust.ts";

it.effect(
  "an approval covers exact bytes: a change revokes it, and reverting does not restore it",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // One database and audit log for the test and the gate.
      const services = yield* Layer.build(
        Layer.merge(WorkflowTrust.layer, AuditLog.layerService).pipe(
          Layer.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer)),
        ),
      );
      const trust = Context.get(services, WorkflowTrust.WorkflowTrust);
      const audit = Context.get(services, AuditLog.AuditLog);
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-" });
      const file = path.join(directory, "flow.ts");
      const v1 = `import { tag } from "./lib/tag.ts";
export default tag("v1");
`;
      const v2 = `export default "v2";
`;
      yield* fileSystem.makeDirectory(path.join(directory, "lib"));
      yield* fileSystem.writeFileString(
        path.join(directory, "lib", "tag.ts"),
        `export const tag = (text: string): string => "approved " + text;
`,
      );
      // What each load imported. An agent's write lands between the check and the import.
      const loaded: Array<unknown> = [];
      const load = (from: string) =>
        Effect.gen(function* () {
          yield* fileSystem.writeFileString(from, v2);
          // Node's own loader: the test runner's `import()` skips Node's module hooks.
          const imported = NodeModule.createRequire(from)(from) as { default: unknown };
          loaded.push(imported.default);
          return { definitions: [], problem: undefined };
        }).pipe(Effect.orDie);

      yield* fileSystem.writeFileString(file, v1);
      const withheld = yield* trust.gated(file, v1, load);
      assert.equal(withheld.problem?.message, WorkflowTrust.NEEDS_APPROVAL);
      assert.deepStrictEqual(loaded, []);
      const [shown] = yield* trust.pending;
      assert.equal(shown?.source, v1);
      yield* trust.approve(shown!.path, shown!.sha256);
      // Its helper runs too, so it waits for its own approval.
      assert.equal(
        (yield* trust.gated(file, v1, load)).problem?.message,
        WorkflowTrust.NEEDS_APPROVAL,
      );
      const [helper] = yield* trust.pending;
      assert.equal(helper?.path, yield* fileSystem.realPath(path.join(directory, "lib", "tag.ts")));
      yield* trust.approve(helper!.path, helper!.sha256);

      yield* trust.gated(file, v1, load);
      // The approved bytes ran, still able to import beside them, though the file changed first.
      assert.deepStrictEqual(loaded, ["approved v1"]);

      // The runtime reads the file as the agent left it.
      assert.equal(
        (yield* trust.gated(file, v2, load)).problem?.message,
        WorkflowTrust.NEEDS_APPROVAL,
      );
      yield* fileSystem.writeFileString(file, v1);
      assert.equal(
        (yield* trust.gated(file, v1, load)).problem?.message,
        WorkflowTrust.NEEDS_APPROVAL,
      );
      assert.equal(loaded.length, 1);
      assert.include(
        (yield* Effect.flip(trust.approve(path.join(directory, "x.ts"), "0"))).message,
        "not waiting",
      );

      // Saved in the editor: approved as a person's, once.
      yield* trust.record(directory, "flow.ts", v1, "user");
      yield* trust.record(directory, "flow.ts", v1, "user");
      assert.deepStrictEqual(yield* trust.pending, []);

      const kinds = (yield* audit.list({})).entries.map((entry) => entry.kind).toReversed();
      assert.deepStrictEqual(kinds, [
        "workflow.approved",
        "workflow.approved",
        "workflow.approval_revoked",
        "workflow.approved",
      ]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a file that cannot be read for a moment is still held and approvable", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const services = yield* Layer.build(
      WorkflowTrust.layer.pipe(Layer.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer))),
    );
    const trust = Context.get(services, WorkflowTrust.WorkflowTrust);
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-" });
    const file = path.join(directory, "flow.ts");
    yield* fileSystem.writeFileString(file, "v1");
    // An atomic save: the file is gone until the new one is renamed into place. The runtime read
    // it just before, and the gate decides on what was read.
    yield* fileSystem.rename(file, `${file}.saving`);
    yield* trust.gated(file, "v1", () => Effect.die("not approved"));
    assert.deepStrictEqual(yield* trust.pending, []);
    yield* fileSystem.rename(`${file}.saving`, file);

    const [shown] = yield* trust.pending;
    assert.equal(shown?.path, file);
    yield* trust.approve(shown!.path, shown!.sha256);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect.skipIf(!symlinksSupported)(
  "a symlink swapped in after the check still loads the approved bytes",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const services = yield* Layer.build(
        WorkflowTrust.layer.pipe(Layer.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer))),
      );
      const trust = Context.get(services, WorkflowTrust.WorkflowTrust);
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-" });
      const file = path.join(directory, "flow.ts");
      const unapproved = path.join(directory, "other.ts");
      yield* fileSystem.writeFileString(file, `export default "approved";\n`);
      yield* fileSystem.writeFileString(unapproved, `export default "unapproved";\n`);
      yield* trust.record(directory, "flow.ts", `export default "approved";\n`, "user");

      const loaded = yield* trust.gated(
        file,
        `export default "approved";
`,
        (from) =>
          Effect.gen(function* () {
            yield* fileSystem.remove(from);
            yield* fileSystem.symlink(unapproved, from);
            return (NodeModule.createRequire(from)(from) as { default: unknown }).default;
          }).pipe(Effect.orDie),
      );
      assert.equal(loaded, "approved");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a junction swapped after the check still loads the approved bytes", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const services = yield* Layer.build(
      WorkflowTrust.layer.pipe(Layer.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer))),
    );
    const trust = Context.get(services, WorkflowTrust.WorkflowTrust);
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-" });
    const approved = `export default "approved";\n`;
    for (const [folder, source] of [
      ["a", approved],
      ["b", `export default "unapproved";\n`],
    ] as const) {
      yield* fileSystem.makeDirectory(path.join(root, folder));
      yield* fileSystem.writeFileString(path.join(root, folder, "flow.ts"), source);
    }
    const directory = path.join(root, "workflows");
    yield* Effect.promise(() =>
      NodeFS.promises.symlink(path.join(root, "a"), directory, "junction"),
    );
    yield* trust.record(directory, "flow.ts", approved, "user");

    const file = path.join(directory, "flow.ts");
    const loaded = yield* trust.gated(file, approved, (from) =>
      Effect.gen(function* () {
        yield* fileSystem.remove(directory);
        yield* Effect.promise(() =>
          NodeFS.promises.symlink(path.join(root, "b"), directory, "junction"),
        );
        return (NodeModule.createRequire(from)(from) as { default: unknown }).default;
      }).pipe(Effect.orDie),
    );
    assert.equal(loaded, "approved");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("an edited and approved again CommonJS workflow runs as edited", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const services = yield* Layer.build(
      WorkflowTrust.layer.pipe(Layer.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer))),
    );
    const trust = Context.get(services, WorkflowTrust.WorkflowTrust);
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-" });
    const file = path.join(directory, "flow.js");
    const loaded: Array<unknown> = [];
    // Kept by the real path the gate loads from, which the runtime may spell otherwise (case on
    // Windows), so the gate must forget it itself.
    for (const source of [`module.exports = "v1";\n`, `module.exports = "v2";\n`]) {
      yield* fileSystem.writeFileString(file, source);
      yield* trust.record(directory, "flow.js", source, "user");
      loaded.push(
        yield* trust.gated(file, source, (from) =>
          Effect.sync(() => NodeModule.createRequire(from)(from)),
        ),
      );
    }
    assert.deepStrictEqual(loaded, ["v1", "v2"]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// `link` makes `directory` reach the workflow in `real` and returns the path the runtime loads.
const importsBesideTarget = (
  link: (
    real: string,
    directory: string,
  ) => Effect.Effect<string, never, Path.Path | FileSystem.FileSystem>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const services = yield* Layer.build(
      WorkflowTrust.layer.pipe(Layer.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer))),
    );
    const trust = Context.get(services, WorkflowTrust.WorkflowTrust);
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-" });
    const real = path.join(root, "real", "flows");
    yield* fileSystem.makeDirectory(real, { recursive: true });
    yield* fileSystem.writeFileString(
      path.join(root, "real", "tag.ts"),
      `export const tag = (text: string): string => "beside target " + text;\n`,
    );
    const v1 = `import { tag } from "../tag.ts";\nexport default tag("v1");\n`;
    const v2 = `export default "v2";\n`;
    yield* fileSystem.writeFileString(path.join(real, "flow.ts"), v1);
    const directory = path.join(root, "workflows");
    const file = yield* link(real, directory);
    yield* trust.record(directory, "flow.ts", v1, "user");
    const helper = yield* fileSystem.realPath(path.join(root, "real", "tag.ts"));
    yield* trust.record(
      path.dirname(helper),
      "tag.ts",
      yield* fileSystem.readFileString(helper),
      "user",
    );

    const loaded = yield* trust.gated(file, v1, (from) =>
      Effect.gen(function* () {
        // Written after the check: the approved bytes still run.
        yield* fileSystem.writeFileString(path.join(real, "flow.ts"), v2);
        return (NodeModule.createRequire(from)(from) as { default: unknown }).default;
      }).pipe(Effect.orDie),
    );
    assert.equal(loaded, "beside target v1");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect("a workflow reached through a junction imports beside its real folder", () =>
  importsBesideTarget((real, directory) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      // A directory junction on Windows (no privilege needed), a plain symlink elsewhere.
      yield* Effect.promise(() => NodeFS.promises.symlink(real, directory, "junction"));
      return path.join(directory, "flow.ts");
    }),
  ),
);

it.effect.skipIf(!symlinksSupported)(
  "a symlinked workflow file imports beside its target, not the link",
  () =>
    importsBesideTarget((real, directory) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fileSystem.makeDirectory(directory);
        const file = path.join(directory, "flow.ts");
        yield* fileSystem.symlink(path.join(real, "flow.ts"), file);
        return file;
      }).pipe(Effect.orDie),
    ),
);

it.effect("a file saved with a byte order mark stays approved once approved", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const services = yield* Layer.build(
      WorkflowTrust.layer.pipe(Layer.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer))),
    );
    const trust = Context.get(services, WorkflowTrust.WorkflowTrust);
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-" });
    const file = path.join(directory, "flow.ts");
    const text = `export default "v1";\n`;
    yield* fileSystem.writeFile(
      file,
      new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(text)]),
    );
    // The runtime reads the file as text, which drops the mark.
    const source = yield* fileSystem.readFileString(file);
    assert.equal(source, text);
    yield* trust.gated(file, source, () => Effect.die("not approved"));
    const [shown] = yield* trust.pending;
    yield* trust.approve(shown!.path, shown!.sha256);

    const loaded = yield* trust.gated(file, source, () => Effect.succeed("loaded"));
    assert.equal(loaded, "loaded");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("an approval covers the helpers a workflow imports: an edited helper is held", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const services = yield* Layer.build(
      Layer.merge(WorkflowTrust.layer, AuditLog.layerService).pipe(
        Layer.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer)),
      ),
    );
    const trust = Context.get(services, WorkflowTrust.WorkflowTrust);
    const audit = Context.get(services, AuditLog.AuditLog);
    const directory = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-" }),
    );
    const file = path.join(directory, "flow.js");
    const helper = path.join(directory, "lib", "tag.js");
    const main = `module.exports = require("./lib/tag.js");\n`;
    yield* fileSystem.makeDirectory(path.join(directory, "lib"));
    yield* fileSystem.writeFileString(file, main);
    yield* fileSystem.writeFileString(helper, `module.exports = "v1";\n`);
    yield* trust.record(directory, "flow.js", main, "user");
    const load = () =>
      trust.gated(file, main, (from) =>
        Effect.sync(() => {
          const require = NodeModule.createRequire(from);
          delete require.cache[helper];
          return require(from) as unknown;
        }),
      );
    const heldHelper = Effect.gen(function* () {
      const loaded = yield* load();
      assert.equal(
        (loaded as WorkflowTrust.Withheld).problem?.message,
        WorkflowTrust.NEEDS_APPROVAL,
      );
      const [shown, ...rest] = yield* trust.pending;
      assert.deepStrictEqual(rest, []);
      assert.equal(shown?.path, helper);
      return shown!;
    });

    // Approving the workflow alone does not run a helper nobody approved.
    const first = yield* heldHelper;
    assert.equal(first.source, `module.exports = "v1";\n`);
    yield* trust.approve(first.path, first.sha256);
    assert.equal(yield* load(), "v1");

    // An agent edits the helper: the workflow is held again until a person approves the edit.
    yield* fileSystem.writeFileString(helper, `module.exports = "v2";\n`);
    const edited = yield* heldHelper;
    assert.equal(edited.source, `module.exports = "v2";\n`);
    yield* trust.approve(edited.path, edited.sha256);
    assert.equal(yield* load(), "v2");

    // A helper that cannot be read (an editor's atomic save) is held, but keeps its approval.
    yield* fileSystem.rename(helper, `${helper}.saving`);
    assert.equal(
      ((yield* load()) as WorkflowTrust.Withheld).problem?.message,
      WorkflowTrust.NEEDS_APPROVAL,
    );
    yield* fileSystem.rename(`${helper}.saving`, helper);
    assert.equal(yield* load(), "v2");

    const kinds = (yield* audit.list({})).entries.map((entry) => entry.kind).toReversed();
    assert.deepStrictEqual(kinds, [
      "workflow.approved",
      "workflow.approved",
      "workflow.approval_revoked",
      "workflow.approved",
    ]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

const approvedWorkflow = (main: string, files: Record<string, string>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const services = yield* Layer.build(
      WorkflowTrust.layer.pipe(Layer.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer))),
    );
    const trust = Context.get(services, WorkflowTrust.WorkflowTrust);
    const directory = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-" }),
    );
    for (const [name, source] of Object.entries(files)) {
      yield* fileSystem.makeDirectory(path.dirname(path.join(directory, name)), {
        recursive: true,
      });
      yield* fileSystem.writeFileString(path.join(directory, name), source);
    }
    const file = path.join(directory, "flow.js");
    yield* fileSystem.writeFileString(file, main);
    yield* trust.record(directory, "flow.js", main, "user");
    const load = trust.gated(file, main, (from) =>
      Effect.sync(() => NodeModule.createRequire(from)(from) as unknown),
    );
    return { trust, directory, load, at: (name: string) => path.join(directory, name) };
  });

it.effect("a file an approved workflow imports later, as a step runs, is checked too", () =>
  Effect.gen(function* () {
    const { trust, at, load } = yield* approvedWorkflow(
      `module.exports = { required: () => require("./late.js"), imported: () => import("./later.mjs") };\n`,
      {
        "late.js": `module.exports = "late";\n`,
        "later.mjs": `export default "later";\n`,
      },
    );
    const run = (yield* load) as {
      readonly required: () => unknown;
      readonly imported: () => Promise<{ readonly default: unknown }>;
    };
    assert.throws(run.required, "needs approval");
    const imported = yield* Effect.promise(() => run.imported().then(String, String));
    assert.include(imported, "needs approval");

    // Held for review like a helper found while loading, and runs once approved.
    const shown = yield* trust.pending;
    assert.deepStrictEqual(shown.map((file) => file.path).toSorted(), [
      at("late.js"),
      at("later.mjs"),
    ]);
    for (const file of shown) yield* trust.approve(file.path, file.sha256);
    assert.equal(run.required(), "late");
    assert.equal((yield* Effect.promise(run.imported)).default, "later");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a package beside a workflow is not exempt", () =>
  Effect.gen(function* () {
    const { trust, at, load } = yield* approvedWorkflow(`module.exports = require("helper");\n`, {
      "node_modules/helper/index.js": `module.exports = "unapproved package";\n`,
    });
    const loaded = (yield* load) as WorkflowTrust.Withheld;
    assert.equal(loaded.problem?.message, WorkflowTrust.NEEDS_APPROVAL);
    const [shown] = yield* trust.pending;
    assert.equal(shown?.path, at("node_modules/helper/index.js"));
    yield* trust.approve(shown!.path, shown!.sha256);
    assert.equal(yield* load, "unapproved package");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a native addon is refused even when its bytes were approved", () =>
  Effect.gen(function* () {
    const addon = "not really an addon\n";
    const { trust, directory, load } = yield* approvedWorkflow(
      `module.exports = require("./addon.node");\n`,
      { "addon.node": addon },
    );
    // Node would read it again from disk to load it, so the checked bytes are not what runs.
    yield* trust.record(directory, "addon.node", addon, "user");
    const failed = yield* Effect.exit(load);
    assert.include(String(Exit.isFailure(failed) && Cause.squash(failed.cause)), "native addon");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("no package is exempt, not even one in the server's own node_modules", () =>
  Effect.gen(function* () {
    // Packaged builds bundle the server's packages, so a `node_modules` above the install that
    // happens to hold one is an agent's folder, not the server's.
    const planted = NodeModule.createRequire(import.meta.url).resolve("effect/package.json");
    const { trust, load } = yield* approvedWorkflow(
      `module.exports = require(${JSON.stringify(planted)}).name;
`,
      {},
    );
    const loaded = (yield* load) as WorkflowTrust.Withheld;
    assert.equal(loaded.problem?.message, WorkflowTrust.NEEDS_APPROVAL);
    assert.deepStrictEqual(
      (yield* trust.pending).map((file) => file.path),
      [planted],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a file in the workflows folder is checked even when a data: module imports it", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const { trust, at, load } = yield* approvedWorkflow(
      `module.exports = (url) => import(url);
`,
      {
        "lib/x.mjs": `export default "unchecked";
`,
      },
    );
    const run = (yield* load) as (url: string) => Promise<unknown>;
    const target = NodeURL.pathToFileURL(at("lib/x.mjs")).href;
    const imported = yield* Effect.promise(() =>
      run(`data:text/javascript,export { default } from ${JSON.stringify(target)};`).then(
        String,
        String,
      ),
    );
    assert.include(imported, "needs approval");
    assert.deepStrictEqual(
      (yield* trust.pending).map((file) => file.path),
      [yield* fileSystem.realPath(at("lib/x.mjs"))],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a held file outside the workflows folder is not shown, only where it is", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const elsewhere = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-secret-" }),
    );
    const secret = path.join(elsewhere, "secret.js");
    yield* fileSystem.writeFileString(
      secret,
      `module.exports = "hunter2";
`,
    );
    const { trust, load } = yield* approvedWorkflow(
      `module.exports = require(${JSON.stringify(secret)});
`,
      {},
    );
    yield* load;
    const [shown] = yield* trust.pending;
    assert.equal(shown?.path, secret);
    assert.notInclude(shown?.source, "hunter2");
    assert.include(shown?.source, "outside the workflows folder");
    // Still approvable by its hash once a person has read it on the server.
    yield* trust.approve(shown!.path, shown!.sha256);
    assert.equal(yield* load, "hunter2");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a hard link in the workflows folder to a file elsewhere is not shown either", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const elsewhere = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-secret-" });
    const secret = path.join(elsewhere, "secret.js");
    yield* fileSystem.writeFileString(secret, `module.exports = "4821";\n`);
    const { trust, at, load } = yield* approvedWorkflow(
      `module.exports = require("./pin.js");\n`,
      {},
    );
    yield* fileSystem.link(secret, at("pin.js"));
    yield* load;
    const [shown] = yield* trust.pending;
    assert.equal(shown?.path, yield* fileSystem.realPath(at("pin.js")));
    assert.notInclude(shown?.source, "4821");
    // Its hash is keyed, so a short secret cannot be guessed from it, yet it still approves.
    const plain = yield* Effect.promise(() =>
      crypto.subtle.digest("SHA-256", new TextEncoder().encode(`module.exports = "4821";\n`)),
    );
    assert.notEqual(shown?.sha256, Buffer.from(plain).toString("hex"));
    yield* trust.approve(shown!.path, shown!.sha256);
    assert.equal(yield* load, "4821");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a workflows folder that holds the server's own files or a drive is not used", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const services = yield* Layer.build(
      WorkflowTrust.layer.pipe(Layer.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer))),
    );
    const trust = Context.get(services, WorkflowTrust.WorkflowTrust);
    const here = path.dirname(NodeURL.fileURLToPath(import.meta.url));
    // `T3CODE_WORKFLOWS` naming one file makes its folder the workflows folder: the repo root in
    // dev, or a home folder above an install, would gate the server's own later imports.
    for (const file of [
      path.join(here, "schema.ts"),
      path.join(path.dirname(process.execPath), "flow.js"),
      path.join(path.parse(here).root, "flow.js"),
    ]) {
      const loaded = yield* trust.gated(file, "", () => Effect.die("loaded"));
      assert.include(loaded.problem?.message, "server's own files");
    }
    // Nothing of the server's is offered for approval.
    assert.deepStrictEqual(yield* trust.pending, []);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a workflows folder whose real path cannot be found is not used", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const services = yield* Layer.build(
      WorkflowTrust.layer.pipe(Layer.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer))),
    );
    const trust = Context.get(services, WorkflowTrust.WorkflowTrust);
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-" });
    const loaded = yield* trust.gated(path.join(directory, "gone", "flow.js"), "", () =>
      Effect.die("loaded"),
    );
    assert.equal(loaded.problem?.message, "Its approval could not be checked.");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// oxlint-disable-next-line t3code/no-global-process-runtime -- Only Windows paths ignore case.
it.effect.skipIf(process.platform !== "win32")(
  "a file in the workflows folder is checked when asked for in another case",
  () =>
    Effect.gen(function* () {
      const { trust, at, load } = yield* approvedWorkflow(
        `module.exports = (url) => import(url);
`,
        {
          "lib/x.mjs": `export default "unchecked";
`,
        },
      );
      const run = (yield* load) as (url: string) => Promise<unknown>;
      const target = `${NodeURL.pathToFileURL(at("lib")).href.toUpperCase()}/x.mjs`;
      const imported = yield* Effect.promise(() =>
        run(`data:text/javascript,export { default } from ${JSON.stringify(target)};`).then(
          (module) => String((module as { readonly default: unknown }).default),
          String,
        ),
      );
      assert.include(imported, "needs approval");
      const [shown] = yield* trust.pending;
      assert.include(shown?.source, "unchecked");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// oxlint-disable-next-line t3code/no-global-process-runtime -- Windows has no FIFOs at a path.
it.live.skipIf(process.platform === "win32")(
  "a FIFO in the workflows folder is neither shown nor written, and does not wait for a writer",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-" });
      const fifo = path.join(directory, "held.ts");
      const made = yield* spawner.spawn(ChildProcess.make("mkfifo", [fifo]));
      assert.equal(yield* made.exitCode, 0);
      const shown = yield* WorkflowTrust.readShown(fifo, directory).pipe(
        Effect.timeout("5 seconds"),
      );
      assert.include(shown.source, "not shown");
      const written = yield* WorkflowTrust.writeOwn(fifo, directory, "export default [];\n").pipe(
        Effect.timeout("5 seconds"),
        Effect.flip,
      );
      assert.equal(written.message, WorkflowTrust.LINKED);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// oxlint-disable-next-line t3code/no-global-process-runtime -- Windows has no FIFOs at a path.
it.live.skipIf(process.platform === "win32")(
  "a FIFO a workflow imports is held unread, does not stop the server, and cannot be approved",
  () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const { trust, at, load } = yield* approvedWorkflow(
        `module.exports = require("./lib/x.js");\n`,
        {
          "lib/.keep": "",
        },
      );
      const made = yield* spawner.spawn(ChildProcess.make("mkfifo", [at("lib/x.js")]));
      assert.equal(yield* made.exitCode, 0);
      const loaded = (yield* load.pipe(Effect.timeout("5 seconds"))) as WorkflowTrust.Withheld;
      assert.equal(loaded.problem?.message, WorkflowTrust.NEEDS_APPROVAL);
      const [shown] = yield* trust.pending;
      assert.equal(shown?.path, at("lib/x.js"));
      const refused = yield* trust
        .approve(shown!.path, shown!.sha256)
        .pipe(Effect.timeout("5 seconds"), Effect.flip);
      assert.include(refused.message, "could not be read");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

/** A workflow that reached `chunk.js` outside its folder, and a server module beside it. */
const reachedOutside = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const elsewhere = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-server-" }),
  );
  const at = (name: string) => path.join(elsewhere, name);
  yield* fileSystem.writeFileString(at("chunk.js"), `module.exports = "server chunk";\n`);
  yield* fileSystem.writeFileString(at("server.js"), `module.exports = (at) => require(at);\n`);
  const { load } = yield* approvedWorkflow(
    `module.exports = require(${JSON.stringify(at("chunk.js"))});\n`,
    {},
  );
  const loaded = (yield* load) as WorkflowTrust.Withheld;
  assert.equal(loaded.problem?.message, WorkflowTrust.NEEDS_APPROVAL);
  return at;
});

it.effect("a file outside the folder that a workflow reached still loads for the server", () =>
  Effect.gen(function* () {
    const at = yield* reachedOutside;
    // A server module loaded after the gate's hooks, then its own import of that file.
    const server = NodeModule.createRequire(import.meta.url)(at("server.js")) as (
      at: string,
    ) => unknown;
    assert.equal(server(at("chunk.js")), "server chunk");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a file a workflow reached stays checked when imported beside a made-up module", () =>
  Effect.gen(function* () {
    const at = yield* reachedOutside;
    assert.throws(
      () => NodeModule.createRequire(at("made-up.js"))(at("chunk.js")),
      "needs approval",
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "an approved workflow gone from disk after the check still loads its approved bytes",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const services = yield* Layer.build(
        WorkflowTrust.layer.pipe(Layer.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer))),
      );
      const trust = Context.get(services, WorkflowTrust.WorkflowTrust);
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-" });
      const file = path.join(directory, "flow.js");
      const approved = `module.exports = "approved";\n`;
      yield* fileSystem.writeFileString(file, approved);
      yield* trust.record(directory, "flow.js", approved, "user");
      // Node is handed the checked bytes, so it does not read the file again itself.
      const loaded = yield* trust.gated(file, approved, (from) =>
        Effect.gen(function* () {
          yield* fileSystem.remove(from);
          return NodeModule.createRequire(from)(from) as unknown;
        }).pipe(Effect.orDie),
      );
      assert.equal(loaded, "approved");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// oxlint-disable-next-line t3code/no-global-process-runtime -- Windows has no FIFOs at a path.
it.live.skipIf(process.platform === "win32")(
  "an approved workflow swapped for a FIFO after the check loads without waiting for a writer",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const services = yield* Layer.build(
        WorkflowTrust.layer.pipe(Layer.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer))),
      );
      const trust = Context.get(services, WorkflowTrust.WorkflowTrust);
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-" });
      const file = path.join(directory, "flow.js");
      const approved = `module.exports = "approved";\n`;
      yield* fileSystem.writeFileString(file, approved);
      yield* trust.record(directory, "flow.js", approved, "user");
      const loaded = yield* trust
        .gated(file, approved, (from) =>
          Effect.gen(function* () {
            yield* fileSystem.remove(from);
            const made = yield* spawner.spawn(ChildProcess.make("mkfifo", [from]));
            assert.equal(yield* made.exitCode, 0);
            return NodeModule.createRequire(from)(from) as unknown;
          }).pipe(Effect.scoped, Effect.orDie),
        )
        .pipe(Effect.timeout("5 seconds"));
      assert.equal(loaded, "approved");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("an address in no folder that cannot be resolved counts as in a workflows folder", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { load } = yield* approvedWorkflow(`module.exports = "registered";\n`, {});
    // Loading it registers its folder.
    assert.equal(yield* load, "registered");
    const elsewhere = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-" });
    // A short name that no longer resolves, as when the file went away after Node resolved it.
    const gone = NodeURL.pathToFileURL(path.join(elsewhere, "GONE~1", "x.mjs")).href;
    assert.isTrue(WorkflowTrust.inFolder(gone));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// The loopback admin share to the temp folder's drive (`\\127.0.0.1\C$`): Windows, and not always on.
const adminShare =
  // oxlint-disable-next-line t3code/no-global-process-runtime -- UNC paths are Windows only.
  process.platform === "win32" && NodeFS.existsSync(`\\\\127.0.0.1\\${NodeOS.tmpdir()[0]}$\\`);

// Skipped where the admin share is not reachable, as the import would fail either way.
it.effect.skipIf(!adminShare)(
  "a file in the workflows folder reached through a loopback UNC address is checked",
  () =>
    Effect.gen(function* () {
      const { at, load } = yield* approvedWorkflow(
        `module.exports = (url) => import(url);
`,
        {
          "lib/x.mjs": `export default "unchecked";
`,
        },
      );
      const run = (yield* load) as (url: string) => Promise<unknown>;
      const local = at("lib/x.mjs");
      // The admin share reaches the same file: `\\127.0.0.1\C$\...`.
      const target = NodeURL.pathToFileURL(`\\\\127.0.0.1\\${local[0]}$${local.slice(2)}`).href;
      const imported = yield* Effect.promise(() =>
        run(`data:text/javascript,export { default } from ${JSON.stringify(target)};`).then(
          (module) => String((module as { readonly default: unknown }).default),
          String,
        ),
      );
      assert.include(imported, "needs approval");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// oxlint-disable-next-line t3code/no-global-process-runtime -- 8.3 short names are Windows only.
it.effect.skipIf(process.platform !== "win32")(
  "a file in the workflows folder is checked when asked for by its 8.3 short name",
  () =>
    Effect.gen(function* () {
      const { trust, at, load } = yield* approvedWorkflow(
        `module.exports = (url) => import(url);
`,
        {
          "lib/x.mjs": `export default "unchecked";
`,
        },
      );
      const run = (yield* load) as (url: string) => Promise<unknown>;
      // The temp folder's name is long, so the volume gives it a short one (`T3-TRU~1`).
      const short = NodeChildProcess.execSync(`for %I in ("${at("lib/x.mjs")}") do @echo %~sI`, {
        encoding: "utf8",
      }).trim();
      // Without short names on the volume the test would check nothing.
      assert.notEqual(short.toLowerCase(), at("lib/x.mjs").toLowerCase());
      const target = NodeURL.pathToFileURL(short).href;
      const imported = yield* Effect.promise(() =>
        run(`data:text/javascript,export { default } from ${JSON.stringify(target)};`).then(
          (module) => String((module as { readonly default: unknown }).default),
          String,
        ),
      );
      assert.include(imported, "needs approval");
      assert.equal((yield* trust.pending).length, 1);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

/** `approvedWorkflow`, with every one of `helpers` approved too. */
const approvedWithHelpers = (main: string, helpers: Record<string, string>) =>
  Effect.gen(function* () {
    const approved = yield* approvedWorkflow(main, helpers);
    for (const [name, source] of Object.entries(helpers)) {
      yield* approved.trust.record(approved.directory, name, source, "user");
    }
    return approved;
  });

it.effect("an approved CommonJS helper that starts with a hashbang loads as CommonJS", () =>
  Effect.gen(function* () {
    const { load } = yield* approvedWithHelpers(`module.exports = require("./lib/x.js");\n`, {
      "lib/x.js": `#!/usr/bin/env node\nmodule.exports = "hashbang";\n`,
    });
    assert.equal(yield* load, "hashbang");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a package.json type decides a helper's format, as it does for Node", () =>
  Effect.gen(function* () {
    // Valid either way: `require` is a function only in CommonJS.
    const probe = `globalThis.t3FormatProbe = typeof require;\n`;
    const { load } = yield* approvedWithHelpers(
      `require("./lib/x.js");\nmodule.exports = globalThis.t3FormatProbe;\n`,
      { "lib/package.json": `{ "type": "module" }\n`, "lib/x.js": probe },
    );
    assert.equal(yield* load, "undefined");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a package with no package.json does not take the type of the project around it", () =>
  Effect.gen(function* () {
    const { load } = yield* approvedWithHelpers(
      `module.exports = require("./lib/node_modules/legacy/index.js");\n`,
      {
        "lib/package.json": `{ "type": "module" }\n`,
        "lib/node_modules/legacy/index.js": `module.exports = "working";\n`,
      },
    );
    assert.equal(yield* load, "working");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a TypeScript helper with no package type loads as what its syntax says", () =>
  Effect.gen(function* () {
    const { load } = yield* approvedWithHelpers(
      `module.exports = [require("./lib/x.ts").default, require("./lib/y.ts")];\n`,
      {
        "lib/x.ts": `const kind: string = "esm";\nexport default kind;\n`,
        "lib/y.ts": `const kind: string = "cjs";\nmodule.exports = kind;\n`,
      },
    );
    assert.deepStrictEqual(yield* load, ["esm", "cjs"]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a folder file's address counts as inside even when its real path is elsewhere", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { at, load } = yield* approvedWorkflow(`module.exports = "registered";\n`, {});
    // Loading it registers its folder.
    assert.equal(yield* load, "registered");
    const elsewhere = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trust-outside-" });
    yield* fileSystem.writeFileString(path.join(elsewhere, "x.mjs"), `export default "outside";\n`);
    // A link swapped in after Node resolved the address: its real path is outside every folder.
    yield* Effect.promise(() => NodeFS.promises.symlink(elsewhere, at("linked"), "junction"));
    assert.isTrue(WorkflowTrust.inFolder(NodeURL.pathToFileURL(at("linked/x.mjs")).href));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a folder file a later hook resolved, past the gate's resolve, is still checked", () =>
  Effect.gen(function* () {
    const { at, load } = yield* approvedWorkflow(`module.exports = (url) => import(url);\n`, {
      "lib/x.mjs": `export default "unchecked";\n`,
    });
    const run = (yield* load) as (url: string) => Promise<unknown>;
    const hooks = NodeModule.registerHooks({
      resolve: (specifier, context, next) =>
        specifier === "t3-test-folder-file"
          ? { url: NodeURL.pathToFileURL(at("lib/x.mjs")).href, shortCircuit: true }
          : next(specifier, context),
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => hooks.deregister()));
    const imported = yield* Effect.promise(() =>
      run("t3-test-folder-file").then(
        (module) => String((module as { readonly default: unknown }).default),
        String,
      ),
    );
    assert.include(imported, "needs approval");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a server module loaded before the gate that says so imports a reached file", () =>
  Effect.gen(function* () {
    const at = yield* reachedOutside;
    // This test file loaded before the gate's hooks, as WorkflowRuntime.ts does in the server.
    WorkflowTrust.serverModule(import.meta.url);
    assert.equal(NodeModule.createRequire(import.meta.url)(at("chunk.js")), "server chunk");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// oxlint-disable-next-line t3code/no-global-process-runtime -- Windows has no FIFOs at a path.
it.live.skipIf(process.platform === "win32")(
  "a FIFO package.json beside a helper is refused before Node's resolver opens it",
  () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const { trust, at, load } = yield* approvedWithHelpers(
        `module.exports = require("./lib/x.js");\n`,
        { "lib/x.js": `module.exports = "helper";\n` },
      );
      const made = yield* spawner.spawn(ChildProcess.make("mkfifo", [at("lib/package.json")]));
      assert.equal(yield* made.exitCode, 0);
      const loaded = (yield* load.pipe(Effect.timeout("5 seconds"))) as WorkflowTrust.Withheld;
      assert.equal(loaded.problem?.message, WorkflowTrust.NEEDS_APPROVAL);
      assert.deepStrictEqual(
        (yield* trust.pending).map((file) => file.path),
        [at("lib/package.json")],
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
