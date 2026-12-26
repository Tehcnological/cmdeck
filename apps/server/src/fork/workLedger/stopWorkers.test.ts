import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { STOP_WORKERS_SETTLE_MS, stopWorkers } from "./stopWorkers.ts";
import type * as WorkLedger from "./WorkLedger.ts";

const conductor = ThreadId.make("thread-conductor");
const ledger = { list: () => Effect.succeed([]) } as unknown as WorkLedger.WorkLedger["Service"];
const random = {
  uuidV4: () => Effect.succeed("00000000-0000-4000-8000-000000000000"),
} as unknown as SecureRandom.SecureRandom["Service"];

/** A conductor with one delegated task, running while `running` holds, updated on `updated`. */
const fakeThreads = Effect.gen(function* () {
  const running = yield* Ref.make(true);
  const stopDispatched = yield* Deferred.make<void>();
  const updated = yield* Deferred.make<void>();
  const threads = {
    dispatch: () => Deferred.succeed(stopDispatched, undefined),
    getThreadEventSequence: () => Effect.succeed(7),
    getThreadRecords: () =>
      Ref.get(running).pipe(
        Effect.map((active) => ({
          subagents: [
            {
              origin: "app_owned",
              childThreadId: ThreadId.make("thread-worker"),
              status: active ? "running" : "cancelled",
            },
          ],
        })),
      ),
    streamStoredEventsFrom: () => Stream.fromEffect(Deferred.await(updated)),
  } as unknown as ThreadManagement.ThreadManagementService["Service"];
  return { threads, running, stopDispatched, updated };
});

describe("stopWorkers", () => {
  it.effect("returns once the conductor's delegated tasks have settled", () =>
    Effect.gen(function* () {
      const { threads, running, stopDispatched, updated } = yield* fakeThreads;
      const fiber = yield* stopWorkers(ledger, threads, random, conductor).pipe(Effect.forkChild);
      yield* Deferred.await(stopDispatched);
      for (let turn = 0; turn < 10; turn++) yield* Effect.yieldNow;
      // Archiving now would be refused: the task is still running.
      expect(fiber.pollUnsafe()).toBeUndefined();
      yield* Ref.set(running, false);
      yield* Deferred.succeed(updated, undefined);
      expect(yield* Fiber.join(fiber)).toEqual({ stopped: 0 });
    }),
  );

  it.effect("says so when a task is still running after the wait", () =>
    Effect.gen(function* () {
      const { threads } = yield* fakeThreads;
      const fiber = yield* stopWorkers(ledger, threads, random, conductor).pipe(
        Effect.flip,
        Effect.forkChild,
      );
      yield* TestClock.adjust(STOP_WORKERS_SETTLE_MS);
      const error = yield* Fiber.join(fiber);
      expect(error.reason).toContain("still stopping");
    }),
  );
});
