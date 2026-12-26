import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type MilestoneEvent, MilestoneId } from "@t3tools/contracts/milestones";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as MilestoneHub from "../../milestones/MilestoneHub.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as AuditLog from "../audit/AuditLog.ts";
import * as Notifications from "./Notifications.ts";

// Built from parts so no literal token sits in the source.
const fakeToken = ["gh", "p_", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("");

interface Sent {
  readonly channelId: string;
  readonly message: Notifications.NotificationMessage;
}

/**
 * A channel that reports each attempt, takes `delay` to answer, fails while `failing` is set and
 * skips while `skipping` is set.
 */
const fakeChannel = Effect.gen(function* () {
  const sent = yield* Queue.unbounded<Sent>();
  const failing = yield* Ref.make(false);
  const skipping = yield* Ref.make(false);
  const delay = yield* Ref.make(Duration.zero);
  const driver: Notifications.NotificationChannelDriver = {
    kind: "fake",
    send: (channel, message) =>
      Queue.offer(sent, { channelId: channel.id, message }).pipe(
        Effect.andThen(Ref.get(delay)),
        Effect.flatMap(Effect.sleep),
        Effect.andThen(Ref.get(failing)),
        Effect.flatMap((fail) =>
          fail
            ? Effect.fail(
                new Notifications.NotificationDeliveryError({
                  reason: `rejected token ${fakeToken}`,
                }),
              )
            : Ref.get(skipping).pipe(
                Effect.map((skip) => (skip ? ("skipped" as const) : undefined)),
              ),
        ),
      ),
  };
  return { sent, failing, skipping, delay, driver };
});

const run = <A, E>(
  body: (
    fake: Effect.Success<typeof fakeChannel>,
  ) => Effect.Effect<
    A,
    E,
    | Notifications.Notifications
    | MilestoneHub.MilestoneHub
    | AuditLog.AuditLog
    | SqlClient.SqlClient
  >,
) =>
  Effect.gen(function* () {
    const fake = yield* fakeChannel;
    return yield* body(fake).pipe(
      Effect.provide(
        Notifications.layerWithDrivers([fake.driver]).pipe(
          Layer.provideMerge(MilestoneHub.layer),
          Layer.provideMerge(AuditLog.layerService),
          // The in-memory database runs every migration, so ForkSchema creates the tables.
          Layer.provideMerge(Sqlite.layerMemory),
          Layer.provideMerge(NodeCrypto.layer),
        ),
      ),
    );
  });

const runSettled = (id: string): MilestoneEvent => ({
  id: MilestoneId.make(`thread.run_settled:${id}`),
  occurredAt: "2026-11-27T00:00:00.000Z",
  projectId: ProjectId.make("project-1"),
  threadId: ThreadId.make("thread-1"),
  parentThreadId: null,
  actor: { type: "agent" },
  isSubagentChild: false,
  type: "thread.run_settled",
  runId: RunId.make(id),
  outcome: "completed",
});

it.effect("a milestone published twice is one outbox row per channel", () =>
  run(({ sent }) =>
    Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      const hub = yield* MilestoneHub.MilestoneHub;
      const sql = yield* SqlClient.SqlClient;
      const first = yield* notifications.addChannel({ kind: "fake", name: "One" });
      const second = yield* notifications.addChannel({ kind: "fake", name: "Two" });

      const event = runSettled("run-1");
      yield* hub.publish(event);
      yield* hub.publish(event);
      const deliveries = [yield* Queue.take(sent), yield* Queue.take(sent)];
      expect(deliveries.map((delivery) => delivery.channelId).toSorted()).toEqual(
        [first, second].toSorted(),
      );
      expect(deliveries[0]?.message).toMatchObject({
        dedupeId: event.id,
        kind: "thread.run_settled",
        title: "Run completed",
      });

      // Below the hub's own dedupe: an alert repeated by id is also one row per channel.
      yield* notifications.alert({ id: "same", title: "Check", body: "once" });
      yield* notifications.alert({ id: "same", title: "Check", body: "once" });
      const rows = yield* sql<{ readonly dedupe_id: string; readonly n: number }>`
        SELECT dedupe_id, COUNT(*) AS n FROM notification_outbox GROUP BY dedupe_id
        ORDER BY dedupe_id`;
      expect(rows).toEqual([
        { dedupe_id: "alert:same", n: 2 },
        { dedupe_id: event.id, n: 2 },
      ]);
    }),
  ),
);

it.effect("drops milestones the suppression seam marks quiet", () =>
  run(({ sent }) =>
    Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      const hub = yield* MilestoneHub.MilestoneHub;
      const sql = yield* SqlClient.SqlClient;
      yield* notifications.addChannel({ kind: "fake", name: "Phone" });
      yield* hub.publish(runSettled("quiet"));
      yield* hub.publish(runSettled("loud"));
      // Milestones are handled in order, so the quiet one was already dropped.
      expect((yield* Queue.take(sent)).message.dedupeId).toBe("thread.run_settled:loud");
      const [rows] = yield* sql<{ readonly n: number }>`
        SELECT COUNT(*) AS n FROM notification_outbox`;
      expect(rows?.n).toBe(1);
    }),
  ).pipe(
    Effect.provideService(Notifications.NotificationSuppression, {
      suppress: (event) => Effect.succeed(event.id === "thread.run_settled:quiet"),
    }),
  ),
);

const runEnded = (id: string, outcome: "completed" | "skipped"): MilestoneEvent => ({
  id: MilestoneId.make(`workflow.run_ended:${id}`),
  occurredAt: "2026-11-28T00:00:00.000Z",
  projectId: null,
  threadId: null,
  parentThreadId: null,
  actor: { type: "system" },
  isSubagentChild: false,
  type: "workflow.run_ended",
  workflowRunId: id,
  workflow: "ops-mission-control",
  runTitle: "Incident opened: Disk full",
  parentWorkflowRunId: null,
  outcome,
  detail: null,
});

it.effect("does not notify about a skipped workflow run", () =>
  run(({ sent }) =>
    Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      const hub = yield* MilestoneHub.MilestoneHub;
      yield* notifications.addChannel({ kind: "fake", name: "Phone" });
      yield* hub.publish(runEnded("coalesced", "skipped"));
      yield* hub.publish(runEnded("opened", "completed"));
      // Milestones are handled in order, so the skipped one was already dropped.
      expect((yield* Queue.take(sent)).message).toMatchObject({
        dedupeId: "workflow.run_ended:opened",
        title: "Workflow completed",
        body: "Incident opened: Disk full",
      });
    }),
  ),
);

it.effect("a failing channel retries with backoff and records each failure", () =>
  run(({ sent, failing }) =>
    Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      const audit = yield* AuditLog.AuditLog;
      yield* Ref.set(failing, true);
      const channelId = yield* notifications.addChannel({ kind: "fake", name: "Flaky" });
      yield* notifications.alert({ id: "a1", title: "Disk", body: "almost full" });

      yield* Queue.take(sent);
      // Retries are due 30 s after the first failure, then 60 s after the second.
      yield* TestClock.adjust("29 seconds");
      expect(yield* Queue.size(sent)).toBe(0);
      yield* TestClock.adjust("1 second");
      yield* Queue.take(sent);
      expect((yield* notifications.listChannels)[0]).toMatchObject({
        id: channelId,
        lastError: "rejected token [redacted]",
      });

      yield* Ref.set(failing, false);
      yield* TestClock.adjust("59 seconds");
      expect(yield* Queue.size(sent)).toBe(0);
      yield* TestClock.adjust("1 second");
      yield* Queue.take(sent);

      const failures = (yield* audit.list({})).entries.filter(
        (entry) => entry.kind === "notification.delivery_failed",
      );
      expect(failures.map((entry) => entry.detail)).toEqual([
        { messageId: "alert:a1", attempt: 2, error: "rejected token [redacted]", gaveUp: false },
        { messageId: "alert:a1", attempt: 1, error: "rejected token [redacted]", gaveUp: false },
      ]);
    }),
  ),
);

it.effect("a retry is due after the failed attempt ends, not when its batch began", () =>
  run(({ sent, failing, delay }) =>
    Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      yield* Ref.set(failing, true);
      yield* Ref.set(delay, Duration.seconds(10));
      yield* notifications.addChannel({ kind: "fake", name: "Slow" });
      yield* notifications.alert({ id: "slow", title: "Disk", body: "almost full" });

      yield* Queue.take(sent);
      yield* TestClock.adjust("10 seconds");
      yield* TestClock.adjust("29 seconds");
      expect(yield* Queue.size(sent)).toBe(0);
      yield* TestClock.adjust("1 second");
      expect((yield* Queue.take(sent)).message.dedupeId).toBe("alert:slow");
    }),
  ),
);

it.effect("does not send to a channel disabled while its batch is running", () =>
  run(({ sent, failing, delay }) =>
    Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      yield* Ref.set(failing, true);
      const channelId = yield* notifications.addChannel({ kind: "fake", name: "Phone" });
      // Keeps the worker running once the first channel is disabled.
      yield* notifications.addChannel({ kind: "fake", name: "Idle", rules: { kinds: [] } });
      yield* notifications.alert({ id: "a1", title: "One", body: "first" });
      yield* notifications.alert({ id: "a2", title: "Two", body: "second" });
      yield* Queue.take(sent);
      yield* Queue.take(sent);

      // Both retries fall due together, so one batch holds them.
      yield* Ref.set(failing, false);
      yield* Ref.set(delay, Duration.seconds(10));
      yield* TestClock.adjust("30 seconds");
      expect((yield* Queue.take(sent)).message.dedupeId).toBe("alert:a1");
      yield* notifications.setChannelEnabled({ channelId, enabled: false });
      yield* TestClock.adjust("10 seconds");
      expect(yield* Queue.size(sent)).toBe(0);

      yield* notifications.setChannelEnabled({ channelId, enabled: true });
      expect((yield* Queue.take(sent)).message.dedupeId).toBe("alert:a2");
    }),
  ),
);

it.effect("drops a held message whose next attempt falls in quiet hours", () =>
  run(({ sent }) =>
    Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      const sql = yield* SqlClient.SqlClient;
      const parts = DateTime.toParts(
        DateTime.makeZonedUnsafe(yield* Clock.currentTimeMillis, {
          timeZone: DateTime.zoneMakeLocal(),
        }),
      );
      const minute = parts.hour * 60 + parts.minute;
      // Quiet from 30 to 90 minutes from now: the rate-limited second alert is due in the middle.
      yield* notifications.addChannel({
        kind: "fake",
        name: "Phone",
        rateLimitPerHour: 1,
        rules: {
          quietHours: { startMinute: (minute + 30) % 1440, endMinute: (minute + 90) % 1440 },
        },
      });
      yield* notifications.alert({ id: "first", title: "One", body: "first" });
      yield* notifications.alert({ id: "held", title: "Two", body: "second" });
      expect((yield* Queue.take(sent)).message.dedupeId).toBe("alert:first");

      yield* TestClock.adjust("1 hour");
      yield* TestClock.adjust("2 hours");
      expect(yield* Queue.size(sent)).toBe(0);
      const rows = yield* sql<{ readonly delivered: number; readonly dropped: number }>`
        SELECT delivered_at IS NOT NULL AS delivered, failed_at IS NOT NULL AS dropped
        FROM notification_outbox WHERE dedupe_id = 'alert:held'`;
      expect(rows).toEqual([{ delivered: 0, dropped: 1 }]);
    }),
  ),
);

it.effect("a message the channel skips does not count toward its hourly limit", () =>
  run(({ sent, skipping }) =>
    Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      const sql = yield* SqlClient.SqlClient;
      yield* notifications.addChannel({ kind: "fake", name: "Phone", rateLimitPerHour: 1 });
      yield* Ref.set(skipping, true);
      yield* notifications.alert({ id: "skipped", title: "One", body: "first" });
      yield* Queue.take(sent);
      yield* Ref.set(skipping, false);
      yield* notifications.alert({ id: "sent", title: "Two", body: "second" });
      expect((yield* Queue.take(sent)).message.dedupeId).toBe("alert:sent");

      const rows = yield* sql<{
        readonly dedupe_id: string;
        readonly delivered: number;
        readonly dropped: number;
      }>`SELECT dedupe_id, delivered_at IS NOT NULL AS delivered, failed_at IS NOT NULL AS dropped
        FROM notification_outbox ORDER BY dedupe_id`;
      expect(rows).toEqual([
        { dedupe_id: "alert:sent", delivered: 1, dropped: 0 },
        { dedupe_id: "alert:skipped", delivered: 0, dropped: 1 },
      ]);
    }),
  ),
);

it.effect("redacts bodies before they reach a channel or the open app", () =>
  run(({ sent }) =>
    Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      yield* notifications.addChannel({ kind: "fake", name: "Phone" });
      const inApp = yield* Effect.scoped(
        Effect.gen(function* () {
          const next = yield* Stream.toPull(yield* notifications.subscribeAlerts);
          yield* notifications.alert({ title: "Leak", body: `token ${fakeToken} in output` });
          return yield* next;
        }),
      );
      expect(inApp[0]?.body).toBe("token [redacted] in output");
      expect((yield* Queue.take(sent)).message.body).toBe("token [redacted] in output");
    }),
  ),
);

it.effect("tells a channel about approvals already waiting when it starts", () =>
  run(({ sent }) =>
    Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      const sql = yield* SqlClient.SqlClient;
      const thread = (id: string, payload: object) =>
        sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
          thread_id: id,
          project_id: "project-1",
          title: `Title of ${id}`,
          default_provider: "codex",
          runtime_mode: "full-access",
          interaction_mode: "default",
          created_at: "2026-11-27T00:00:00.000Z",
          updated_at: "2026-11-27T00:00:00.000Z",
          payload_json: JSON.stringify(payload),
        })}`;
      const request = (id: string, threadId: string, status: string) =>
        sql`INSERT INTO orchestration_v2_projection_runtime_requests ${sql.insert({
          runtime_request_id: id,
          thread_id: threadId,
          node_id: "node-1",
          kind: "command",
          status,
          created_at: "2026-11-27T00:00:00.000Z",
          payload_json: "{}",
        })}`;
      yield* thread("thread-main", { lineage: { relationshipToParent: null } });
      yield* thread("thread-sub", {
        lineage: { relationshipToParent: "subagent", parentThreadId: "thread-main" },
      });
      yield* request("waiting", "thread-main", "pending");
      yield* request("answered", "thread-main", "resolved");
      yield* request("sub-waiting", "thread-sub", "pending");

      yield* notifications.addChannel({ kind: "fake", name: "Phone" });
      expect((yield* Queue.take(sent)).message).toMatchObject({
        dedupeId: "thread.needs_input:waiting",
        title: "Needs approval",
        body: "Title of thread-main",
      });
      // Disabled and enabled again, the worker reconciles again but the outbox key holds.
      const [channel] = yield* notifications.listChannels;
      yield* notifications.setChannelEnabled({ channelId: channel!.id, enabled: false });
      yield* notifications.setChannelEnabled({ channelId: channel!.id, enabled: true });
      const [rows] = yield* sql<{ readonly n: number }>`
        SELECT COUNT(*) AS n FROM notification_outbox`;
      expect(rows?.n).toBe(1);
    }),
  ),
);
