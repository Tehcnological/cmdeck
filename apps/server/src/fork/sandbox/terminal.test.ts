import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { SandboxError } from "@t3tools/contracts/fork";
import { DEFAULT_TERMINAL_ID } from "@t3tools/contracts/terminal";
import { AgentScope, type AgentScopeShape } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { PtyExitEvent, PtyProcess } from "@t3tools/shared/PtyAdapter";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProcessRunner from "../../processRunner.ts";
import { makeWithOptions } from "../../terminal/Manager.ts";

const node = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const services = Layer.mergeAll(node, ProcessRunner.layer.pipe(Layer.provide(node)));

const fakePty = (): PtyProcess => {
  const exitListeners = new Set<(event: PtyExitEvent) => void>();
  return {
    pid: 42,
    write: () => {},
    resize: () => {},
    kill: () => {
      for (const listener of exitListeners) listener({ exitCode: 0, signal: null });
    },
    onData: () => () => {},
    onExit: (listener) => {
      exitListeners.add(listener);
      return () => exitListeners.delete(listener);
    },
  };
};

/** Opens a terminal whose launch goes through `scope`, as a sandboxed thread's does. */
const openThrough = (scope: AgentScopeShape) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "cmdeck-sandbox-terminal-" });
    const manager = yield* makeWithOptions({
      logsDir: path.join(cwd, "logs"),
      env: { PATH: "/usr/bin" },
      shellResolver: () => "local-shell",
      ptyAdapter: { spawn: () => Effect.sync(fakePty) },
    }).pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(SpawnExecutableResolution, (command) =>
        command === "local-shell" ? command : undefined,
      ),
      Effect.provideService(AgentScope, scope),
    );
    const input = { cwd, threadId: "thread-1", terminalId: DEFAULT_TERMINAL_ID };
    return { manager, input, snapshot: yield* manager.open(input) };
  });

it.layer(services, { excludeTestServices: true })("sandboxed terminals", (it) => {
  it.effect("a container that cannot start fails the terminal with the reason", () =>
    Effect.gen(function* () {
      const detail = "Docker is installed, but its engine is not running.";
      const { snapshot } = yield* openThrough({
        ...AgentScope.defaultValue(),
        wrap: () => Effect.die(new SandboxError({ detail })),
      });
      expect(snapshot).toMatchObject({ status: "error", error: detail });
    }),
  );

  it.effect("closing the terminal removes its container", () =>
    Effect.gen(function* () {
      const stopped = yield* Deferred.make<string>();
      const { manager, input, snapshot } = yield* openThrough({
        ...AgentScope.defaultValue(),
        wrap: ({ command, args }) => Effect.succeed({ command, args, unit: "cmdeck-terminal-1" }),
        stop: (unit) => Deferred.succeed(stopped, unit).pipe(Effect.asVoid),
      });
      expect(snapshot.status).toBe("running");
      yield* manager.close(input);
      expect(yield* Deferred.await(stopped).pipe(Effect.timeout("10 seconds"))).toBe(
        "cmdeck-terminal-1",
      );
    }),
  );
});
