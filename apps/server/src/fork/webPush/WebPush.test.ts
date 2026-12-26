// oxlint-disable-next-line effecttsgo/node-builtin-import -- decrypts what the server sent, as a browser would.
import * as NodeCrypto from "node:crypto";

import * as PlatformCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import type { ClientActivityLease } from "@t3tools/contracts/background";
import {
  AuthSessionId,
  ProjectId,
  RpcClientId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type MilestoneEvent, MilestoneId } from "@t3tools/contracts/milestones";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as MilestoneHub from "../../milestones/MilestoneHub.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as AuditLog from "../audit/AuditLog.ts";
import * as Notifications from "../notifications/Notifications.ts";
import { ServerSecretStore } from "../secrets/EncryptedSecretStore.ts";
import * as WebPush from "./WebPush.ts";

interface Pushed {
  readonly endpoint: string;
  readonly authorization: string | undefined;
  readonly body: Uint8Array;
}

/** A browser's side of a subscription: its keys, and decryption of what reaches it. */
const makeBrowser = (endpoint: string) => {
  const keys = NodeCrypto.createECDH("prime256v1");
  keys.generateKeys();
  const auth = NodeCrypto.randomBytes(16);
  const hkdf = (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number) =>
    Buffer.from(NodeCrypto.hkdfSync("sha256", ikm, salt, info, length));
  return {
    subscription: {
      endpoint,
      keys: { p256dh: keys.getPublicKey("base64url"), auth: auth.toString("base64url") },
    },
    decrypt: (body: Uint8Array): unknown => {
      const data = Buffer.from(body);
      const salt = data.subarray(0, 16);
      const senderKey = data.subarray(21, 21 + data[20]!);
      const sealed = data.subarray(21 + data[20]!);
      const ikm = hkdf(
        auth,
        keys.computeSecret(senderKey),
        Buffer.concat([Buffer.from("WebPush: info\0"), keys.getPublicKey(), senderKey]),
        32,
      );
      const decipher = NodeCrypto.createDecipheriv(
        "aes-128-gcm",
        hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16),
        hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12),
      );
      decipher.setAuthTag(sealed.subarray(sealed.length - 16));
      const padded = Buffer.concat([
        decipher.update(sealed.subarray(0, sealed.length - 16)),
        decipher.final(),
      ]);
      expect(padded.at(-1)).toBe(2);
      return JSON.parse(padded.subarray(0, -1).toString());
    },
  };
};

const lease = (focused: boolean): ClientActivityLease => ({
  sessionId: AuthSessionId.make("desk"),
  rpcClientId: RpcClientId.make(1),
  clientId: "desktop",
  clientKind: "desktop-renderer",
  visible: true,
  focused,
  recentlyInteracted: true,
  scopes: [],
  updatedAt: DateTime.makeUnsafe(0),
  expiresAt: DateTime.makeUnsafe(45_000),
});

const harness = Effect.gen(function* () {
  const pushed = yield* Queue.unbounded<Pushed>();
  // One item each time the driver reads focus, which it does for every push it weighs.
  const weighed = yield* Queue.unbounded<void>();
  const answer = { status: 201 };
  const leases: Array<ClientActivityLease> = [];
  const stored = new Map<string, Uint8Array>();
  const client = HttpClient.make((request) =>
    Effect.gen(function* () {
      if (request.body._tag !== "Uint8Array") throw new Error("expected an encrypted body");
      yield* Queue.offer(pushed, {
        endpoint: request.url,
        authorization: request.headers["authorization"],
        body: request.body.body,
      });
      return HttpClientResponse.fromWeb(request, new Response(null, { status: answer.status }));
    }),
  );
  const background = Layer.mock(BackgroundPolicy.BackgroundPolicy)({
    snapshot: Effect.map(Queue.offer(weighed, undefined), () => ({
      hostPower: {
        source: "unknown",
        idle: "unknown",
        idleSeconds: null,
        locked: "unknown",
        suspended: false,
        onBattery: "unknown",
        lowPowerMode: "unknown",
        thermalState: "unknown",
        stale: false,
        updatedAt: DateTime.makeUnsafe(0),
      },
      leases: [...leases],
      activeForegroundLeaseCount: 0,
      activeScopeKeys: [],
      shouldRunOpportunisticWork: true,
      updatedAt: DateTime.makeUnsafe(0),
    })),
  });
  const secrets = Layer.mock(ServerSecretStore)({
    get: (name) => Effect.sync(() => Option.fromUndefinedOr(stored.get(name))),
    set: (name, value) => Effect.sync(() => void stored.set(name, value)),
    remove: (name) => Effect.sync(() => void stored.delete(name)),
  });
  const layer = WebPush.layer.pipe(
    Layer.provideMerge(
      Layer.unwrap(
        WebPush.driver.pipe(Effect.map((driver) => Notifications.layerWithDrivers([driver]))),
      ),
    ),
    Layer.provideMerge(AuthSessions.layer),
    Layer.provideMerge(
      Layer.mergeAll(Layer.succeed(HttpClient.HttpClient, client), background, secrets),
    ),
    Layer.provideMerge(MilestoneHub.layer),
    Layer.provideMerge(AuditLog.layerService),
    // The in-memory database runs every migration, so auth and projection tables exist too.
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provideMerge(PlatformCrypto.layer),
  );
  return { pushed, weighed, answer, leases, stored, layer };
});

const session = (id: string) =>
  Effect.gen(function* () {
    const sessions = yield* AuthSessions.AuthSessionRepository;
    yield* sessions.create({
      sessionId: AuthSessionId.make(id),
      subject: "browser",
      scopes: [],
      method: "browser-session-cookie",
      client: {
        label: null,
        ipAddress: null,
        userAgent: null,
        deviceType: "mobile",
        os: null,
        browser: null,
      },
      issuedAt: DateTime.makeUnsafe(0),
      expiresAt: DateTime.makeUnsafe(Date.parse("2100-01-01T00:00:00.000Z")),
    });
    return id;
  });

const revoke = (id: string) =>
  Effect.flatMap(AuthSessions.AuthSessionRepository, (sessions) =>
    sessions.revoke({ sessionId: AuthSessionId.make(id), revokedAt: DateTime.makeUnsafe(1) }),
  );

const needsInput = (requestId: string): MilestoneEvent => ({
  id: MilestoneId.make(`thread.needs_input:${requestId}`),
  occurredAt: "2026-11-28T00:00:00.000Z",
  projectId: ProjectId.make("project-1"),
  threadId: ThreadId.make("thread-1"),
  parentThreadId: null,
  actor: { type: "agent" },
  isSubagentChild: false,
  type: "thread.needs_input",
  requestId: RuntimeRequestId.make(requestId),
  kind: "approval",
});

const PHONE = "https://web.push.apple.com/QGuQyavXutnMsoQUc0dq";
const LAPTOP = "https://fcm.googleapis.com/fcm/send/laptop";

it.effect("a needs-input event still waiting after 5 s pushes once, carrying no message text", () =>
  Effect.gen(function* () {
    const { pushed, layer } = yield* harness;
    yield* Effect.gen(function* () {
      const webPush = yield* WebPush.WebPush;
      const hub = yield* MilestoneHub.MilestoneHub;
      const sql = yield* SqlClient.SqlClient;
      const status = yield* webPush.setEnabled(true);
      expect(status.enabled).toBe(true);
      expect(status.publicKey).toMatch(/^B[\w-]{86}$/);

      const phone = makeBrowser(PHONE);
      expect(yield* webPush.subscribe(yield* session("phone"), phone.subscription)).toBe(true);
      // The thread's title and the request's text exist, and must not reach the push.
      yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests ${sql.insert({
        runtime_request_id: "req-1",
        thread_id: "thread-1",
        node_id: "node-1",
        kind: "command",
        status: "pending",
        created_at: "2026-11-28T00:00:00.000Z",
        payload_json: JSON.stringify({ command: "rm -rf secret-project" }),
      })}`;
      yield* hub.publish(needsInput("req-1"));
      yield* TestClock.adjust("4 seconds");
      expect(yield* Queue.size(pushed)).toBe(0);
      yield* TestClock.adjust("1 second");

      const push = yield* Queue.take(pushed);
      expect(push.endpoint).toBe(PHONE);
      expect(push.authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
      expect(phone.decrypt(push.body)).toEqual({
        title: "Needs approval",
        threadId: "thread-1",
        kind: "thread.needs_input",
      });
      yield* TestClock.adjust("1 hour");
      expect(yield* Queue.size(pushed)).toBe(0);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a request answered within the waiting threshold pushes nothing", () =>
  Effect.gen(function* () {
    const { pushed, layer } = yield* harness;
    yield* Effect.gen(function* () {
      const webPush = yield* WebPush.WebPush;
      const notifications = yield* Notifications.Notifications;
      const hub = yield* MilestoneHub.MilestoneHub;
      yield* webPush.setEnabled(true);
      yield* webPush.subscribe(yield* session("phone"), makeBrowser(PHONE).subscription);
      // No pending row: the request was answered (or is gone) when the push came due.
      yield* hub.publish(needsInput("answered"));
      yield* TestClock.adjust("5 seconds");
      yield* notifications.alert({ id: "after", title: "Later", body: "x", threadId: "thread-2" });
      // Delivered in order, so the needs-input message was already handled when this arrives.
      expect(yield* Queue.take(pushed)).toMatchObject({ endpoint: PHONE });
      expect(yield* Queue.size(pushed)).toBe(0);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("pushes go to every live device; revoking a device stops delivery to it", () =>
  Effect.gen(function* () {
    const { pushed, layer } = yield* harness;
    yield* Effect.gen(function* () {
      const webPush = yield* WebPush.WebPush;
      const notifications = yield* Notifications.Notifications;
      const sql = yield* SqlClient.SqlClient;
      yield* webPush.setEnabled(true);
      yield* webPush.subscribe(yield* session("phone"), makeBrowser(PHONE).subscription);
      yield* webPush.subscribe(yield* session("laptop"), makeBrowser(LAPTOP).subscription);

      yield* notifications.alert({ id: "one", title: "One", body: "x", threadId: "thread-1" });
      const first = [yield* Queue.take(pushed), yield* Queue.take(pushed)];
      expect(first.map((push) => push.endpoint).toSorted()).toEqual([LAPTOP, PHONE].toSorted());

      yield* revoke("phone");
      yield* notifications.alert({ id: "two", title: "Two", body: "x", threadId: "thread-2" });
      expect((yield* Queue.take(pushed)).endpoint).toBe(LAPTOP);
      expect(yield* Queue.size(pushed)).toBe(0);
      const left = yield* sql<{ readonly endpoint: string }>`SELECT endpoint
          FROM web_push_subscriptions`;
      expect(left.map((row) => row.endpoint)).toEqual([LAPTOP]);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "a focused, used CMDeck window suppresses pushes, and one thread waits out its cooldown",
  () =>
    Effect.gen(function* () {
      const { pushed, weighed, leases, layer } = yield* harness;
      yield* Effect.gen(function* () {
        const webPush = yield* WebPush.WebPush;
        const notifications = yield* Notifications.Notifications;
        const phone = makeBrowser(PHONE);
        yield* webPush.setEnabled(true);
        yield* webPush.subscribe(yield* session("phone"), phone.subscription);
        // Alerts all push as "CMDeck alert"; the thread id tells them apart.
        const threadOf = (push: Pushed) =>
          (phone.decrypt(push.body) as { readonly threadId: string }).threadId;

        leases.push(lease(true));
        yield* notifications.alert({ id: "seen", title: "Seen", body: "x", threadId: "thread-1" });
        yield* Queue.take(weighed);
        leases.splice(0, 1, lease(false));
        yield* notifications.alert({
          id: "first",
          title: "First",
          body: "x",
          threadId: "thread-1",
        });
        yield* Queue.take(weighed);
        expect(threadOf(yield* Queue.take(pushed))).toBe("thread-1");
        yield* notifications.alert({
          id: "again",
          title: "Again",
          body: "x",
          threadId: "thread-1",
        });
        yield* Queue.take(weighed);
        yield* notifications.alert({
          id: "other",
          title: "Other",
          body: "x",
          threadId: "thread-2",
        });
        yield* Queue.take(weighed);
        expect(threadOf(yield* Queue.take(pushed))).toBe("thread-2");
        // "Seen" while focused and "Again" inside thread-1's cooldown were dropped, not retried.
        yield* TestClock.adjust("1 hour");
        expect(yield* Queue.size(pushed)).toBe(0);
        // Dropped, not delivered, so they leave the channel's hourly limit alone.
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{ readonly dedupe_id: string; readonly delivered: number }>`
          SELECT dedupe_id, delivered_at IS NOT NULL AS delivered FROM notification_outbox
          ORDER BY dedupe_id`;
        expect(rows).toEqual([
          { dedupe_id: "alert:again", delivered: 0 },
          { dedupe_id: "alert:first", delivered: 1 },
          { dedupe_id: "alert:other", delivered: 1 },
          { dedupe_id: "alert:seen", delivered: 0 },
        ]);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("refuses endpoints that are not push services, and subscriptions while off", () =>
  Effect.gen(function* () {
    const { layer } = yield* harness;
    yield* Effect.gen(function* () {
      const webPush = yield* WebPush.WebPush;
      const id = yield* session("phone");
      expect(yield* webPush.subscribe(id, makeBrowser(PHONE).subscription)).toBe(false);
      yield* webPush.setEnabled(true);
      for (const endpoint of [
        "https://192.168.1.10/push",
        "https://fcm.googleapis.com.evil.example/x",
        "https://fcm.googleapis.com:8443/x",
        "http://fcm.googleapis.com/x",
      ]) {
        expect(yield* webPush.subscribe(id, makeBrowser(endpoint).subscription)).toBe(false);
      }
      expect(yield* webPush.subscribe(id, makeBrowser(PHONE).subscription)).toBe(true);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("turning Web Push off forgets every device and keeps the keys; removing drops them", () =>
  Effect.gen(function* () {
    const { pushed, stored, layer } = yield* harness;
    yield* Effect.gen(function* () {
      const webPush = yield* WebPush.WebPush;
      const notifications = yield* Notifications.Notifications;
      const sql = yield* SqlClient.SqlClient;
      const { publicKey } = yield* webPush.setEnabled(true);
      yield* webPush.subscribe(yield* session("phone"), makeBrowser(PHONE).subscription);

      expect(yield* webPush.setEnabled(false)).toEqual({ enabled: false, publicKey: null });
      yield* notifications.alert({ id: "off", title: "Off", body: "x", threadId: "thread-1" });
      yield* TestClock.adjust("1 hour");
      expect(yield* Queue.size(pushed)).toBe(0);
      expect(yield* sql`SELECT endpoint FROM web_push_subscriptions`).toEqual([]);

      // Back on: same keys, so nothing a device holds goes stale, but each subscribes again.
      expect((yield* webPush.setEnabled(true)).publicKey).toBe(publicKey);
      const [channel] = yield* notifications.listChannels;
      yield* notifications.removeChannel(channel!.id);
      expect(stored.size).toBe(0);
      expect(yield* webPush.status).toEqual({ enabled: false, publicKey: null });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a subscription the push service no longer knows is dropped", () =>
  Effect.gen(function* () {
    const { pushed, answer, layer } = yield* harness;
    yield* Effect.gen(function* () {
      const webPush = yield* WebPush.WebPush;
      const notifications = yield* Notifications.Notifications;
      const sql = yield* SqlClient.SqlClient;
      yield* webPush.setEnabled(true);
      yield* webPush.subscribe(yield* session("phone"), makeBrowser(PHONE).subscription);
      answer.status = 410;
      yield* notifications.alert({ id: "gone", title: "Gone", body: "x", threadId: "thread-1" });
      yield* Queue.take(pushed);
      yield* TestClock.adjust("1 hour");
      expect(yield* sql`SELECT endpoint FROM web_push_subscriptions`).toEqual([]);
      expect(yield* Queue.size(pushed)).toBe(0);
    }).pipe(Effect.provide(layer));
  }),
);

it("the payload is the title, thread id and kind, and never the body", () => {
  const payload = WebPush.pushPayload({
    dedupeId: "milestone:1",
    kind: "thread.needs_input",
    title: "Needs input",
    body: "The agent asked: deploy prod with key sk-live-123?",
    projectId: "project-1",
    threadId: "thread-1",
  });
  expect(JSON.parse(payload)).toEqual({
    title: "Needs input",
    threadId: "thread-1",
    kind: "thread.needs_input",
  });
  expect(payload).not.toContain("deploy");
  expect(payload).not.toContain("project-1");
});

it("an alert's title, which can name a thread, is replaced with a generic one", () => {
  const payload = WebPush.pushPayload({
    dedupeId: "alert:1",
    kind: "alert",
    title: "Not responding: Turn in “Private project name”",
    body: "",
    projectId: null,
    threadId: "thread-1",
  });
  expect(JSON.parse(payload)).toEqual({
    title: "CMDeck alert",
    threadId: "thread-1",
    kind: "alert",
  });
  expect(payload).not.toContain("Private");
});
