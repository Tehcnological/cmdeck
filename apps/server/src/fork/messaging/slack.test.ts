import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  httpCall,
  isSlackAppToken,
  isSlackBotToken,
  makeSlackAdapter,
  slackSecret,
  type SlackTransport,
} from "./slack.ts";

// Built from parts so no literal token sits in the source.
const BOT = ["xoxb", "1", "2", "B".repeat(24)].join("-");
const APP = ["xapp", "1", "A1", "C".repeat(40)].join("-");

const fakeTransport = (frames: ReadonlyArray<unknown>) => {
  const calls: Array<{
    readonly method: string;
    readonly token: string;
    readonly params: unknown;
  }> = [];
  const acks: Array<string> = [];
  const transport: SlackTransport = {
    call: (method, token, params) =>
      Effect.sync(() => {
        calls.push({ method, token, params });
        return method === "apps.connections.open"
          ? { ok: true, url: "wss://socket.invalid/link" }
          : { ok: true, ts: "100.9" };
      }),
    open: () =>
      Effect.succeed({
        pull: Effect.succeed(frames.map((frame) => JSON.stringify(frame))),
        send: (frame: string) => Effect.sync(() => void acks.push(frame)),
      }),
  };
  return { calls, acks, transport };
};

it.effect("receive acks envelopes and skips the bot's own posts, edits and other events", () =>
  Effect.gen(function* () {
    const message = (event: Record<string, unknown>) => ({
      envelope_id: `env-${String(event.text)}`,
      type: "events_api",
      payload: {
        event: {
          type: "message",
          user: "U1",
          channel: "D1",
          channel_type: "im",
          ts: "1.1",
          ...event,
        },
      },
    });
    const { calls, acks, transport } = fakeTransport([
      { type: "hello" },
      message({ text: "a &lt;b&gt; &amp; c" }),
      message({ text: "mine", bot_id: "B1" }),
      message({ text: "edited", subtype: "message_changed" }),
      { envelope_id: "env-x", type: "events_api", payload: { event: { type: "reaction_added" } } },
    ]);
    const adapter = makeSlackAdapter(transport, slackSecret(APP, BOT), {});
    const { events } = yield* adapter.receive(null);
    expect(calls.map((call) => [call.method, call.token])).toEqual([
      ["auth.test", BOT],
      ["apps.connections.open", APP],
    ]);
    expect(acks.map((ack) => JSON.parse(ack).envelope_id)).toEqual([
      "env-a &lt;b&gt; &amp; c",
      "env-mine",
      "env-edited",
      "env-x",
    ]);
    expect(events).toEqual([
      {
        type: "text",
        chatId: "D1",
        senderId: "U1",
        senderName: "U1",
        isPrivate: true,
        text: "a <b> & c",
      },
    ]);
  }),
);

it.effect("send escapes markup, threads replies and carries buttons; edit and acknowledge", () =>
  Effect.gen(function* () {
    const { calls, transport } = fakeTransport([]);
    const adapter = makeSlackAdapter(transport, slackSecret(APP, BOT), {});
    const sent = yield* adapter.send({
      chatId: "D1:2.1",
      text: "<!channel> & co",
      buttons: [[{ label: "x".repeat(100), data: "ok:t" }]],
    });
    expect(sent).toEqual({ messageId: "100.9" });
    const params = calls[0]?.params as {
      channel: string;
      thread_ts: string;
      text: string;
      blocks: ReadonlyArray<{
        elements?: ReadonlyArray<{ value: string; text: { text: string } }>;
      }>;
    };
    expect(params.channel).toBe("D1");
    expect(params.thread_ts).toBe("2.1");
    expect(params.text).toBe("&lt;!channel&gt; &amp; co");
    expect(params.blocks[1]?.elements?.[0]?.value).toBe("ok:t");
    expect(params.blocks[1]?.elements?.[0]?.text.text).toHaveLength(75);

    yield* adapter.edit("D1:2.1", "100.9", "done");
    yield* adapter.acknowledge("U1|D1:2.1", "Bound.");
    yield* adapter.acknowledge("U1|D1");
    expect(calls.slice(1)).toMatchObject([
      { method: "chat.update", params: { channel: "D1", ts: "100.9", text: "done" } },
      {
        method: "chat.postEphemeral",
        params: { channel: "D1", thread_ts: "2.1", user: "U1", text: "Bound." },
      },
    ]);
    expect((calls[1]!.params as { blocks: ReadonlyArray<unknown> }).blocks).toHaveLength(1);
    expect(adapter.isThreadChat?.("D1:2.1")).toBe(true);
    expect(adapter.isThreadChat?.("D1")).toBe(false);
  }),
);

it.effect("the HTTP transport sends the token as a bearer header and keeps it out of errors", () =>
  Effect.gen(function* () {
    const seen: Array<{ readonly url: string; readonly auth: string | undefined }> = [];
    const client = HttpClient.make((request) => {
      seen.push({ url: request.url, auth: request.headers.authorization });
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, Response.json({ ok: false, error: "invalid_auth" })),
      );
    });
    const error = yield* httpCall(client)("auth.test", BOT, {}).pipe(
      Effect.as(null),
      Effect.catch(Effect.succeed),
    );
    expect(seen).toEqual([{ url: "https://slack.com/api/auth.test", auth: `Bearer ${BOT}` }]);
    expect(error?.reason).toBe("Slack: invalid_auth");
    expect(error?.message).not.toContain(BOT);
  }),
);

it("accepts only bot and app-level token shapes", () => {
  expect(isSlackBotToken(BOT)).toBe(true);
  expect(isSlackAppToken(APP)).toBe(true);
  expect(isSlackBotToken(APP)).toBe(false);
  expect(isSlackAppToken(BOT)).toBe(false);
  expect(isSlackBotToken(`${BOT}\n${APP}`)).toBe(false);
});
