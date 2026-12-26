import { expect, it } from "@effect/vitest";
import { EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, vi } from "vite-plus/test";

import { ServerActivation } from "../serverActivation.ts";
import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

afterEach(() => vi.unstubAllEnvs());

const failingLaunchLayer = makeScheduledTaskServiceLayer({
  decorateLaunch: (real) => ({
    ...real,
    launch: () => Effect.die("synthetic dispatch failure"),
    isNonGitProject: () => Effect.succeed(false),
  }),
});

const decodeInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);
const input = {
  commandId: "interval-duration",
  title: "Interval review",
  prompt: "Review the open pull requests.",
  enabled: true,
  projectId: "project-interval-duration",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
};

it.effect.each([
  {
    zone: "America/New_York",
    from: "2026-03-08T06:30:00.000Z",
    everyMs: 7_200_000,
    expected: "2026-03-08T08:30:00.000Z",
  },
  {
    zone: "America/New_York",
    from: "2026-11-01T05:30:00.000Z",
    everyMs: 7_200_000,
    expected: "2026-11-01T07:30:00.000Z",
  },
] as const)("persists elapsed interval $zone from $from", ({ zone, from, everyMs, expected }) =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", zone);
    yield* TestClock.setTime(Date.parse(from));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeInput({ ...input, schedule: { type: "interval", everyMs } });
      const created = yield* service.upsert(decoded);
      expect(created.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);

      const paused = yield* service.setEnabled({ id: created.task.id, enabled: false });
      expect(paused.task.nextRunAt).toBeNull();
      const resumed = yield* service.setEnabled({ id: created.task.id, enabled: true });
      expect(resumed.task.nextRunAt).toBe(expected);

      // Exercise completion rescheduling without starting any provider process.
      const completed = yield* service.runNow({ id: created.task.id });
      expect(completed.task.lastRunStatus).toBe("failed");
      expect(completed.threadId).toBeNull();
      expect(completed.task.runCount).toBe(1);
      expect(completed.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);
    }).pipe(Effect.provide(failingLaunchLayer));
  }).pipe(
    // Keep the real scheduler parked while exercising finite service actions.
    Effect.provideService(ServerActivation, Effect.never),
  ),
);

it.effect("keeps an interval edited during Run now", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const layer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        launch: (request) =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(makeStubLaunchResult(ThreadId.make("thread:manual-interval"), request)),
          ),
        isNonGitProject: () => Effect.succeed(false),
      }),
    });

    yield* TestClock.setTime(Date.parse("2026-07-01T12:00:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const original = yield* decodeInput({
        ...input,
        schedule: { type: "interval", everyMs: 10 * 60_000 },
      });
      const { task } = yield* service.upsert(original);
      yield* TestClock.adjust("10 seconds");
      const manual = yield* service.runNow({ id: task.id }).pipe(Effect.forkChild);
      yield* Deferred.await(entered);

      yield* TestClock.adjust("1 minute");
      const edited = yield* service.upsert({
        ...original,
        id: task.id,
        schedule: { type: "interval", everyMs: 4 * 60_000 },
      });
      expect(edited.task.nextRunAt).toBe("2026-07-01T12:05:10.000Z");

      yield* TestClock.adjust("2 minutes");
      yield* Deferred.succeed(release, undefined);
      const completed = yield* Fiber.join(manual);
      expect(completed.task.lastRunStatus).toBe("succeeded");
      expect(completed.task.nextRunAt).toBe(edited.task.nextRunAt);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(edited.task.nextRunAt);

      // A regular manual run still starts a fresh interval when no schedule edit intervened.
      yield* TestClock.adjust("30 seconds");
      const unchanged = yield* service.runNow({ id: task.id });
      expect(unchanged.task.nextRunAt).toBe("2026-07-01T12:07:40.000Z");
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provideService(ServerActivation, Effect.never)),
);

it.effect.each([
  { from: "2026-03-07T23:30:00.000Z", expected: "2026-03-08T13:00:00.000Z" },
  { from: "2026-10-31T23:30:00.000Z", expected: "2026-11-01T14:00:00.000Z" },
] as const)("keeps fixed-time schedules on the local calendar from $from", ({ from, expected }) =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", "America/New_York");
    yield* TestClock.setTime(Date.parse(from));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeInput({
        ...input,
        schedule: { type: "fixed_time", timeOfDay: "09:00" },
      });
      const created = yield* service.upsert(decoded);
      expect(created.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);
    }).pipe(Effect.provide(failingLaunchLayer));
  }).pipe(Effect.provideService(ServerActivation, Effect.never)),
);

// Each launch takes two minutes, so a manual run can start before the run time and end after it.
const slowLaunchLayer = makeScheduledTaskServiceLayer({
  decorateLaunch: (real) => ({
    ...real,
    launch: () => TestClock.adjust("2 minutes").pipe(Effect.andThen(Effect.die("synthetic"))),
    isNonGitProject: () => Effect.succeed(false),
  }),
});

it.effect("a task turned on while its interrupted Run now is recorded keeps its next run", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const duringRelease = yield* Ref.make<Effect.Effect<unknown>>(Effect.void);
    const layer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        launch: () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
        isNonGitProject: () => Effect.succeed(false),
      }),
    }).pipe(
      Layer.provide(
        Layer.succeed(
          ScheduledTaskService.ScheduledTaskWebhookOrigin,
          Ref.getAndSet(duringRelease, Effect.void).pipe(
            Effect.flatten,
            Effect.as({ relayHookBaseUrl: null }),
          ),
        ),
      ),
    );

    yield* TestClock.setTime(Date.parse("2026-07-01T12:00:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decodeInput({
          ...input,
          enabled: false,
          schedule: { type: "interval", everyMs: 10 * 60_000 },
        }),
      );
      const manual = yield* service.runNow({ id: task.id }).pipe(Effect.forkChild);
      yield* Deferred.await(entered);
      yield* Ref.set(
        duringRelease,
        service.setEnabled({ id: task.id, enabled: true }).pipe(Effect.orDie),
      );
      yield* Fiber.interrupt(manual);

      const [after] = (yield* service.list()).tasks;
      expect(after).toMatchObject({
        enabled: true,
        lastRunStatus: "failed",
        nextRunAt: "2026-07-01T12:10:00.000Z",
      });
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provideService(ServerActivation, Effect.never)),
);

it.effect("runs a one-time schedule once and rejects past times", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:59:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeInput({
        ...input,
        schedule: { type: "once", runAt: "2026-11-01T03:00:00-05:00" },
      });
      const created = yield* service.upsert(decoded);
      expect(created.task.schedule).toEqual({ type: "once", runAt: "2026-11-01T08:00:00.000Z" });
      expect(created.task.nextRunAt).toBe("2026-11-01T08:00:00.000Z");

      // A manual run that starts before the time keeps the scheduled run, even if it ends after.
      const early = yield* service.runNow({ id: created.task.id });
      expect(early.task.nextRunAt).toBe("2026-11-01T08:00:00.000Z");

      const due = yield* service.runNow({ id: created.task.id });
      expect(due.task.nextRunAt).toBeNull();
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBeNull();

      yield* service.setEnabled({ id: created.task.id, enabled: false });
      const resumed = yield* service
        .setEnabled({ id: created.task.id, enabled: true })
        .pipe(Effect.flip);
      expect(resumed.message).toBe("The run time has passed. Pick a time in the future.");

      const past = yield* service
        .upsert({ ...decoded, commandId: undefined, title: "Late" })
        .pipe(Effect.flip);
      expect(past.message).toBe("The run time has passed. Pick a time in the future.");
    }).pipe(Effect.provide(slowLaunchLayer));
  }).pipe(Effect.provideService(ServerActivation, Effect.never)),
);

// CMDeck gates runs only with approved check scripts; an inline gate script is kept, never run.
it.effect(
  "skips timed runs of an imported gate script without running it until it is removed",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
      const launched = yield* Deferred.make<void>();
      const gatedLayer = makeScheduledTaskServiceLayer({
        decorateLaunch: (real) => ({
          ...real,
          launch: () =>
            Deferred.succeed(launched, undefined).pipe(Effect.andThen(Effect.die("synthetic"))),
          isNonGitProject: () => Effect.succeed(false),
        }),
        processRunner: {
          run: () => Effect.die("an inline gate script was executed"),
        },
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const schedule = { type: "interval", everyMs: 60_000 };
        const { task } = yield* service.upsert(yield* decodeInput({ ...input, schedule }));
        // As a database imported from T3 Code holds it.
        yield* sql`UPDATE scheduled_tasks SET gate_script = 'test -f ready'`;
        const skipped = yield* Effect.forkChild(
          service.subscribeList().pipe(
            Stream.filter(({ tasks }) => tasks[0]?.nextRunAt !== task.nextRunAt),
            Stream.runHead,
          ),
        );
        yield* Effect.yieldNow;
        yield* TestClock.adjust("66 seconds");
        yield* Fiber.join(skipped);
        expect(yield* Deferred.isDone(launched)).toBe(false);
        expect((yield* service.list()).tasks[0]).toMatchObject({
          enabled: true,
          gateScript: "test -f ready",
          lastRunStatus: "failed",
          lastRunError: ScheduledTaskService.UNSUPPORTED_GATE_SCRIPT_ERROR,
        });

        // A save that leaves the gate out keeps it; only an explicit null removes it.
        yield* service.upsert(yield* decodeInput({ ...input, id: task.id, schedule }));
        expect((yield* service.list()).tasks[0]?.gateScript).toBe("test -f ready");
        yield* service.upsert(
          yield* decodeInput({ ...input, id: task.id, gateScript: null, schedule }),
        );
        expect((yield* service.list()).tasks[0]?.gateScript).toBeUndefined();
        yield* TestClock.adjust("60 seconds");
        yield* Deferred.await(launched);
      }).pipe(Effect.provide(gatedLayer));
    }),
);

it.effect("refuses a new inline gate script but keeps a stored one and Run now", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const schedule = { type: "interval", everyMs: 60_000 };
      const refused = yield* service
        .upsert(yield* decodeInput({ ...input, gateScript: "true", schedule }))
        .pipe(Effect.flip);
      expect(refused.message).toContain("approved check script");
      expect((yield* service.list()).tasks).toHaveLength(0);

      const { task } = yield* service.upsert(yield* decodeInput({ ...input, schedule }));
      yield* sql`UPDATE scheduled_tasks SET gate_script = 'test -f ready'`;
      // Resending the stored command, as an older client's round trip does, is not a new gate.
      yield* service.upsert(
        yield* decodeInput({ ...input, id: task.id, gateScript: "test -f ready", schedule }),
      );
      const changed = yield* service
        .upsert(yield* decodeInput({ ...input, id: task.id, gateScript: "true", schedule }))
        .pipe(Effect.flip);
      expect(changed.message).toContain("approved check script");
      expect((yield* service.list()).tasks[0]?.gateScript).toBe("test -f ready");

      // Run now is an explicit request and dispatches without the gate, as upstream does.
      const ran = yield* service.runNow({ id: task.id });
      expect(ran.task.runCount).toBe(1);
      expect(ran.task.lastRunError).not.toBe(ScheduledTaskService.UNSUPPORTED_GATE_SCRIPT_ERROR);
    }).pipe(Effect.provide(failingLaunchLayer));
  }).pipe(Effect.provideService(ServerActivation, Effect.never)),
);
