// oxlint-disable effecttsgo/node-builtin-import -- fixtures write temp folders and run a stand-in HTTP server.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import * as ClaudeAdapter from "../../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ClaudeProjectTrust from "../../provider/ClaudeProjectTrust.ts";

/**
 * Runs a real Claude Code CLI, so it is local only: set CMDECK_REAL_CLAUDE to the path of a
 * `claude` binary. The CLI gets its own config folder, a dummy key and a local fake API, so it
 * reads no account and sends nothing out.
 */
const cli = process.env.CMDECK_REAL_CLAUDE;
const settings = Schema.decodeSync(ClaudeSettings)({ binaryPath: cli ?? "" });

// One root with a `.git`, so Claude Code's search of parent folders stops inside it.
const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cmdeck-rc-")));
NodeFS.mkdirSync(NodePath.join(root, ".git"));
afterAll(() => NodeFS.rmSync(root, { recursive: true, force: true }));

const writeConfig = (folder: string, name: string) => {
  const files = {
    [`skills/${name}-skill/SKILL.md`]: `---\nname: ${name}-skill\ndescription: test\n---\nBody.\n`,
    [`commands/${name}-cmd.md`]: "---\ndescription: test\n---\nBody.\n",
    [`agents/${name}-agent.md`]: `---\nname: ${name}-agent\ndescription: test\n---\nBody.\n`,
  };
  for (const [file, text] of Object.entries(files)) {
    const target = NodePath.join(folder, ".claude", file);
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
    NodeFS.writeFileSync(target, text);
  }
};

const sse = (response: NodeHttp.ServerResponse, block: object, delta: object, stop: string) => {
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg",
        type: "message",
        role: "assistant",
        model: "claude-test",
        content: [],
        stop_reason: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 1 } },
    { type: "message_stop" },
  ];
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events)
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
};

/** A fake Messages API: asks once to read `file`, then ends the turn. */
const fakeApi = (file: string) =>
  Effect.acquireRelease(
    Effect.callback<NodeHttp.Server & { readonly url: string }>((resume) => {
      const server = NodeHttp.createServer((request, response) => {
        let body = "";
        request.on("data", (chunk) => (body += chunk));
        request.on("end", () => {
          const parsed = JSON.parse(body === "" ? "{}" : body) as {
            readonly stream?: boolean;
            readonly tools?: ReadonlyArray<unknown>;
            readonly messages?: unknown;
          };
          if (!request.url?.includes("/v1/messages") || parsed.stream !== true) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
              JSON.stringify({
                id: "msg",
                type: "message",
                role: "assistant",
                model: "claude-test",
                content: [{ type: "text", text: "ok" }],
                stop_reason: "end_turn",
                usage: { input_tokens: 1, output_tokens: 1 },
              }),
            );
            return;
          }
          const answered = JSON.stringify(parsed.messages ?? []).includes("tool_result");
          if (answered || (parsed.tools ?? []).length === 0) {
            sse(
              response,
              { type: "text", text: "" },
              { type: "text_delta", text: "done" },
              "end_turn",
            );
            return;
          }
          sse(
            response,
            { type: "tool_use", id: "toolu_read", name: "Read", input: {} },
            { type: "input_json_delta", partial_json: JSON.stringify({ file_path: file }) },
            "tool_use",
          );
        });
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        resume(Effect.succeed(Object.assign(server, { url: `http://127.0.0.1:${port}` })));
      });
    }),
    (server) => Effect.sync(() => server.close()),
  );

const layer = ClaudeProjectTrust.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerConfig.layerTest(root, NodePath.join(root, "state"))),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.layer(layer)("a real Claude Code session of an untrusted project", (it) => {
  it.effect.skipIf(cli === undefined)(
    "loads none of the project's skills, commands or subagents and still reads its folders",
    () =>
      Effect.gen(function* () {
        const project = NodePath.join(root, "project");
        const extra = NodePath.join(root, "extra");
        writeConfig(project, "project");
        writeConfig(extra, "extra");
        NodeFS.writeFileSync(NodePath.join(extra, "notes.txt"), "extra folder content\n");
        const trust = yield* ClaudeProjectTrust.ClaudeProjectTrust;
        const untrusted = yield* trust.forSession({
          projectId: ProjectId.make("project:real-claude"),
          cwd: project,
          session: "real-claude",
          fullAccess: false,
        });
        assert.isNotNull(untrusted);
        if (untrusted === null) return;
        const api = yield* fakeApi(NodePath.join(extra, "notes.txt"));
        const options = ClaudeAdapter.makeClaudeQueryOptions({
          modelSelection: {
            instanceId: ProviderInstanceId.make(ClaudeAdapter.CLAUDE_PROVIDER),
            model: "claude-sonnet-4-6",
          },
          // Each run has a config folder of its own, so the session id is free.
          nativeThreadId: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b",
          resume: false,
          cwd: project,
          workspace: {
            folders: [{ name: "extra", path: extra, isGitRepository: false }],
            extraRoots: [extra],
          },
          settings,
          permissionMode: "default",
          projectConfigRoot: untrusted.projectConfigRoot,
          environment: {
            ...Object.fromEntries(
              Object.entries(process.env).filter(
                ([name]) => !name.startsWith("CLAUDE") && !name.startsWith("ANTHROPIC"),
              ),
            ),
            CLAUDE_CONFIG_DIR: NodePath.join(root, "claude-config"),
            ANTHROPIC_API_KEY: "sk-ant-test",
            ANTHROPIC_BASE_URL: api.url,
            DISABLE_TELEMETRY: "1",
            DISABLE_AUTOUPDATER: "1",
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          },
        });
        const seen = yield* Effect.promise(async () => {
          const loaded: Array<string> = [];
          const results: Array<{ readonly error: boolean; readonly text: string }> = [];
          for await (const message of ClaudeSdk.query({
            prompt: "Read the notes.",
            options: { ...options, maxTurns: 3 } as ClaudeSdk.Options,
          })) {
            if (message.type === "system" && message.subtype === "init") {
              loaded.push(...message.skills, ...message.slash_commands, ...(message.agents ?? []));
            }
            if (message.type === "user" && Array.isArray(message.message.content)) {
              for (const part of message.message.content) {
                if (part.type === "tool_result") {
                  results.push({
                    error: part.is_error === true,
                    text: JSON.stringify(part.content),
                  });
                }
              }
            }
            if (message.type === "result") break;
          }
          return { loaded, results };
        });
        assert.isNotEmpty(seen.loaded);
        for (const name of ["project", "extra"]) {
          for (const kind of ["skill", "cmd", "agent"]) {
            assert.notInclude(seen.loaded, `${name}-${kind}`);
          }
        }
        // The thread's other folder is reached through settings, not --add-dir.
        assert.deepEqual(
          seen.results.map((result) => result.error),
          [false],
        );
        assert.include(seen.results[0]?.text ?? "", "extra folder content");
      }).pipe(Effect.scoped),
  );
});
