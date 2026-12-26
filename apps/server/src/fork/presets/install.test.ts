import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { WorkflowPresetStatus } from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { WorkflowDefinitions } from "../../workflows/WorkflowRuntime.ts";
import { WorkflowTrust } from "../workflowTrust/WorkflowTrust.ts";
import { BACKUP_FOLDER, makeWorkflowPresets, presetState, sha256 } from "./install.ts";
import { replacedMeanwhile } from "./replacing.ts";
import * as WorkflowPresetsTestkit from "./install.testkit.ts";
import { PRESETS } from "./manifest.ts";

const V1 = "export default [];\n// v1\n";
const V2 = "export default [];\n// v2\n";
const EDITED = "export default [];\n// mine\n";

const trust = WorkflowTrust.of({
  gated: (file, _source, load) => load(file),
  pending: Effect.succeed([]),
  approve: () => Effect.void,
  record: () => Effect.void,
  approvals: Stream.empty,
});

/**
 * A workflows folder on disk and one presets record; `shipping(source)` is CMDeck shipping `source`
 * as the preset `flow`. `refuse.next` makes saves fail as the runtime's checks would;
 * `refuse.editFirst` lands another client's edit just before the next save takes its lock.
 */
const setup = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-presets-" });
  const at = (name: string) => path.join(directory, name);
  const refuse = { next: false, editFirst: undefined as string | undefined };
  const definitions = WorkflowDefinitions.of({
    read: Effect.gen(function* () {
      const names = (yield* fileSystem.readDirectory(directory)).filter((name) =>
        name.endsWith(".ts"),
      );
      const files = yield* Effect.forEach(names, (name) =>
        Effect.map(fileSystem.readFileString(at(name)), (source) => ({
          name,
          source,
          workflows: [],
          problems: [],
        })),
      );
      return { directory, single: false, files, problems: [], revision: 0, problem: null };
    }).pipe(Effect.orDie),
    save: (name, source, replacing) =>
      Effect.gen(function* () {
        if (refuse.editFirst !== undefined) {
          yield* fileSystem.writeFileString(at(name), refuse.editFirst);
          refuse.editFirst = undefined;
        }
        if (refuse.next) return { changed: false, problems: [{ message: "Broken." }] };
        const moved = yield* replacedMeanwhile(fileSystem, at(name), name, replacing);
        if (moved !== undefined) return { changed: false, problems: [moved] };
        yield* fileSystem.writeFileString(at(name), source);
        return { changed: true, problems: [] };
      }).pipe(Effect.orDie),
    remove: () => Effect.succeed({ changed: false, problems: [] }),
  });
  const { sql } = yield* WorkflowPresetsTestkit.make(trust, definitions);
  const shipping = (source: string) =>
    makeWorkflowPresets({ trust, definitions, sql, fileSystem, path }, [
      { id: "flow", name: "flow.ts", title: "Flow", source },
    ]);
  const backups = fileSystem
    .readDirectory(path.join(directory, BACKUP_FOLDER))
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  return { fileSystem, path, directory, at, refuse, shipping, backups };
});

const stateOf = Effect.map(
  (status: { readonly presets: ReadonlyArray<WorkflowPresetStatus> }) => status.presets[0],
);

it("names each state from the installed text, the bundled text and the recorded hash", () => {
  assert.equal(presetState(undefined, V2, null), "missing");
  assert.equal(presetState(V2, V2, null), "current");
  assert.equal(presetState(V1, V2, null), "unknown");
  assert.equal(presetState(V1, V2, sha256(V1)), "outdated");
  assert.equal(presetState(EDITED, V2, sha256(V1)), "modified");
});

it.effect("an unmodified older preset updates after review, with the old file backed up", () =>
  Effect.gen(function* () {
    const { shipping, fileSystem, path, directory, at, backups } = yield* setup;
    assert.equal((yield* stateOf(shipping(V1).status()))?.state, "missing");
    yield* shipping(V1).install("flow");
    assert.equal((yield* stateOf(shipping(V1).status()))?.state, "current");

    const v2 = shipping(V2);
    assert.equal((yield* stateOf(v2.status()))?.state, "outdated");
    // Reviewing writes nothing.
    const { review } = yield* v2.status("flow");
    assert.include(review?.patch ?? "", "-// v1");
    assert.include(review?.patch ?? "", "+// v2");
    assert.equal(yield* fileSystem.readFileString(at("flow.ts")), V1);
    assert.deepEqual(yield* backups, []);

    const updated = yield* v2.update("flow", review!.sha256, "update");
    assert.equal(yield* fileSystem.readFileString(at("flow.ts")), V2);
    assert.equal(path.dirname(updated.backup!), path.join(directory, BACKUP_FOLDER));
    assert.equal(yield* fileSystem.readFileString(updated.backup!), V1);
    assert.equal((yield* stateOf(v2.status()))?.state, "current");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "a file edited since CMDeck wrote it is modified, and Keep mine holds until the next version",
  () =>
    Effect.gen(function* () {
      const { shipping, fileSystem, at, backups } = yield* setup;
      yield* shipping(V1).install("flow");
      yield* fileSystem.writeFileString(at("flow.ts"), EDITED);
      const v2 = shipping(V2);
      assert.deepEqual(yield* stateOf(v2.status()), {
        id: "flow",
        name: "flow.ts",
        title: "Flow",
        state: "modified",
        kept: false,
      });

      const { review } = yield* v2.status("flow");
      yield* v2.update("flow", review!.sha256, "keep");
      assert.isTrue((yield* stateOf(v2.status()))?.kept);
      assert.equal(yield* fileSystem.readFileString(at("flow.ts")), EDITED);
      assert.deepEqual(yield* backups, []);

      // A newer bundled version is offered again.
      const v3 = shipping("export default [];\n// v3\n");
      assert.deepEqual(yield* stateOf(v3.status()), {
        id: "flow",
        name: "flow.ts",
        title: "Flow",
        state: "modified",
        kept: false,
      });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("an install from before hashes were recorded is unknown until it matches a version", () =>
  Effect.gen(function* () {
    const { shipping, fileSystem, at } = yield* setup;
    yield* fileSystem.writeFileString(at("flow.ts"), V1);
    assert.equal((yield* stateOf(shipping(V2).status()))?.state, "unknown");
    // Seen matching the bundled version once, it is CMDeck's from then on.
    assert.equal((yield* stateOf(shipping(V1).status()))?.state, "current");
    assert.equal((yield* stateOf(shipping(V2).status()))?.state, "outdated");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("nothing is written without the reviewed bytes, and a refused save keeps no backup", () =>
  Effect.gen(function* () {
    const { shipping, fileSystem, at, refuse, backups } = yield* setup;
    yield* fileSystem.writeFileString(at("flow.ts"), V1);
    const v2 = shipping(V2);
    const { review } = yield* v2.status("flow");

    // The file changed after it was shown.
    yield* fileSystem.writeFileString(at("flow.ts"), EDITED);
    const stale = yield* Effect.flip(v2.update("flow", review!.sha256, "update"));
    assert.include(stale.message, "changed after it was shown");
    assert.equal(yield* fileSystem.readFileString(at("flow.ts")), EDITED);
    assert.deepEqual(yield* backups, []);

    // Another client saves between the hash check and the update's write: its edit is kept.
    const shown = yield* v2.status("flow");
    refuse.editFirst = V1;
    const raced = yield* Effect.flip(v2.update("flow", shown.review!.sha256, "update"));
    assert.include(raced.message, "changed after it was shown");
    assert.equal(yield* fileSystem.readFileString(at("flow.ts")), V1);
    assert.deepEqual(yield* backups, []);
    yield* fileSystem.writeFileString(at("flow.ts"), EDITED);

    refuse.next = true;
    const again = yield* v2.status("flow");
    const refused = yield* Effect.flip(v2.update("flow", again.review!.sha256, "update"));
    assert.include(refused.message, "Broken.");
    assert.equal(yield* fileSystem.readFileString(at("flow.ts")), EDITED);
    assert.deepEqual(yield* backups, []);

    // Missing and current files have nothing to review or replace.
    yield* fileSystem.remove(at("flow.ts"));
    assert.equal((yield* stateOf(v2.status()))?.state, "missing");
    assert.include((yield* Effect.flip(v2.status("flow"))).message, "not installed");
    yield* fileSystem.writeFileString(at("flow.ts"), V2);
    assert.include(
      (yield* Effect.flip(v2.update("flow", sha256(V2), "update"))).message,
      "already",
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it("each preset carries only the shared steps it calls", () => {
  for (const preset of PRESETS) {
    for (const [, name] of preset.source.matchAll(/^const (preset[A-Z]\w*) =/gm)) {
      const uses = preset.source.split(new RegExp(`\\b${name}\\b`)).length - 1;
      assert.isAbove(uses, 1, `${preset.id} defines ${name} without calling it`);
    }
    assert.equal(
      preset.source.includes('from "node:child_process"'),
      /\bexec\(/.test(preset.source),
      `${preset.id} imports exec only when it runs commands`,
    );
  }
});
