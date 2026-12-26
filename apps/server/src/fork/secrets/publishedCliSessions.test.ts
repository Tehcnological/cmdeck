import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SessionStore from "../../auth/SessionStore.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as PublishedCliSessions from "./publishedCliSessions.ts";

const sessionStore = SessionStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(
    Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("test-environment")),
    }),
  ),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-published-cli-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("the session list marks only the sessions published for the CLI", () =>
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const cli = yield* sessions.issue({ subject: "cli" });
    const other = yield* sessions.issue({ subject: "cli" });
    PublishedCliSessions.add(cli.sessionId);
    yield* Effect.addFinalizer(() => Effect.sync(() => PublishedCliSessions.remove(cli.sessionId)));

    const listed = new Map((yield* sessions.listActive()).map((row) => [row.sessionId, row]));
    assert.strictEqual(listed.get(cli.sessionId)?.publishedForCli, true);
    // Same subject: only the server's own record of what it published counts.
    assert.isTrue(listed.has(other.sessionId));
    assert.notProperty(listed.get(other.sessionId), "publishedForCli");

    PublishedCliSessions.remove(cli.sessionId);
    const after = (yield* sessions.listActive()).find((row) => row.sessionId === cli.sessionId);
    assert.notProperty(after, "publishedForCli");
  }).pipe(Effect.scoped, Effect.provide(sessionStore)),
);
