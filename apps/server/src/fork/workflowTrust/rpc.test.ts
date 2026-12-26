import { assert, it } from "@effect/vitest";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { clientRpcRequiredScopes } from "@t3tools/contracts/clientRpcPermissions";
import { CMDECK_WS_METHODS } from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { handlers } from "./rpc.ts";

it.effect("Start in Settings starts the run through Workflows.start, as the agent tool does", () =>
  Effect.gen(function* () {
    const started: Array<unknown> = [];
    const startWith = (service: typeof Workflows.Workflows.Service) =>
      Effect.flatMap(handlers, (rpc) => rpc[CMDECK_WS_METHODS.workflowStart](input)).pipe(
        Effect.provideService(Workflows.Workflows, service),
      );
    const input = {
      workflow: "code-review",
      input: { project: "acme", url: "https://github.com/acme/app/pull/5" },
      idempotencyKey: "settings-1",
    };
    const result = yield* startWith({
      ...Workflows.disabled,
      start: (workflow, payload, options) =>
        Effect.sync(() => {
          started.push([workflow, payload, options]);
          return { runId: "run-9" };
        }),
    });
    assert.deepStrictEqual(result, { runId: "run-9" });
    assert.deepStrictEqual(started, [
      ["code-review", input.input, { idempotencyKey: "settings-1" }],
    ]);

    // What the server refuses, such as input that does not fit, comes back as its reason.
    const refused = yield* Effect.flip(startWith(Workflows.disabled));
    assert.strictEqual(refused._tag, "WorkflowTrustError");
    assert.include(refused.message, "defines no workflows yet");
  }),
);

it("starting a run needs full access on the server and in the client", () => {
  assert.strictEqual(
    RpcAuthorization.RPC_REQUIRED_SCOPES[CMDECK_WS_METHODS.workflowStart],
    AuthTerminalOperateScope,
  );
  assert.deepStrictEqual(clientRpcRequiredScopes(CMDECK_WS_METHODS.workflowStart, {}), [
    AuthTerminalOperateScope,
  ]);
});
