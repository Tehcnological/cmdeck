import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as PendingUploadOwners from "../../assets/PendingUploadOwners.ts";
import { createPendingAttachmentId } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as HandoffGit from "./HandoffGit.ts";
import * as HandoffImport from "./HandoffImport.ts";

const layerWith = (git: Partial<HandoffGit.HandoffGit["Service"]>) =>
  Layer.merge(HandoffImport.layer, PendingUploadOwners.layer).pipe(
    Layer.provideMerge(Layer.mock(HandoffGit.HandoffGit)(git)),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-handoff-import-" })),
    Layer.provideMerge(NodeServices.layer),
  );

it.effect("checks bundle ownership before looking up the upload", () =>
  Effect.gen(function* () {
    const handoffs = yield* HandoffImport.HandoffImport;
    const owners = yield* PendingUploadOwners.PendingUploadOwners;
    const attachmentId = createPendingAttachmentId("bundle");
    yield* owners.record(attachmentId, "client:sender");

    const failure = yield* handoffs
      .applyBundle({
        projectId: ProjectId.make("project-1"),
        repoRoot: "/unused",
        handoffId: "handoff",
        uploadOwner: "client:other",
        fenced: false,
        bundle: { attachmentId, branch: null, tip: "", snapshot: "" },
      })
      .pipe(Effect.flip);

    expect(failure).toMatchObject({
      code: "invalid_request",
      message: "Only the caller that prepared a pending upload can import it.",
    });
    expect(owners.owns(attachmentId, "client:sender")).toBe(true);
  }).pipe(
    Effect.provide(
      Layer.merge(HandoffImport.layer, PendingUploadOwners.layer).pipe(
        Layer.provide(HandoffGit.layer.pipe(Layer.provide(VcsProcess.layer))),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-handoff-import-" })),
        Layer.provide(NodeServices.layer),
      ),
    ),
  ),
);

it.effect("concurrent moves of one branch get separate checkouts", () => {
  const arrived: Array<string> = [];
  const both = Deferred.makeUnsafe<void>();
  return Effect.gen(function* () {
    const handoffs = yield* HandoffImport.HandoffImport;
    const owners = yield* PendingUploadOwners.PendingUploadOwners;
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const importOne = Effect.fnUntraced(function* (handoffId: string) {
      const attachmentId = createPendingAttachmentId("bundle");
      yield* fileSystem.writeFileString(`${config.attachmentsDir}/${attachmentId}.bundle`, "");
      yield* owners.record(attachmentId, "client:sender");
      return yield* handoffs.applyBundle({
        projectId: ProjectId.make("project-1"),
        repoRoot: "/repo",
        handoffId,
        uploadOwner: "client:sender",
        fenced: false,
        bundle: { attachmentId, branch: "main", tip: "", snapshot: "" },
      });
    });

    const [first, second] = yield* Effect.all([importOne("first"), importOne("second")], {
      concurrency: "unbounded",
    });

    expect(arrived).toHaveLength(2);
    expect(first.worktreePath).not.toBe(second.worktreePath);
  }).pipe(
    Effect.provide(
      layerWith({
        // Neither checkout exists on disk until both moves have chosen where theirs goes.
        apply: (input) =>
          Effect.gen(function* () {
            arrived.push(input.worktreePath);
            if (arrived.length === 2) yield* Deferred.succeed(both, undefined);
            yield* Deferred.await(both);
            return { branch: input.branch, undo: Effect.void };
          }),
      }),
    ),
  );
});
