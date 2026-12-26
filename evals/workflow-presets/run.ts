#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- an eval script, not server code: it parses CLI flags and writes report files.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { proxyConfig } from "../shared/proxy.ts";
import { cases, type Case } from "./cases.ts";
import { grade, type Answer } from "./grade.ts";
import { requestFor, taskRunner } from "./presets.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", multiple: true },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "3" },
    concurrency: { type: "string", default: "4" },
    reasoning: { type: "string", default: "medium" },
  },
});
if (!values.out) throw new Error("Use --out <directory> [--model <id>] [--case <id>].");
const outDirectory = values.out;
const models = values.model ?? ["gpt-6.1-terra", "gpt-6-luna"];
const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;
if (selected.length === 0) throw new Error(`No case named ${values.case?.join(", ")}.`);
const proxy = proxyConfig();
const preset = taskRunner();

const decodeResponse = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      output: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
      usage: Schema.optional(Schema.Struct({ total_tokens: Schema.optional(Schema.Number) })),
    }),
  ),
);
const encodeRow = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeAnswer = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const runSample = Effect.fn("evaluateWorkflowPresets.sample")(function* (
  entry: Case,
  model: string,
) {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.retryTransient({
      retryOn: "errors-and-responses",
      schedule: Schedule.exponential("2 seconds"),
      times: 4,
    }),
  );
  const { input, schema } = requestFor(entry, preset);
  const response = yield* HttpClientRequest.post(`${proxy.url}/responses`).pipe(
    HttpClientRequest.setHeaders(proxy.headers),
    HttpClientRequest.bodyJson({
      model,
      input,
      text: { format: { type: "json_schema", name: "result", schema, strict: true } },
      reasoning: { effort: values.reasoning },
      store: false,
    }),
    Effect.flatMap(client.execute),
  );
  const text = yield* response.text;
  if (response.status !== 200)
    return yield* Effect.die(new Error(`Model API ${response.status}: ${text}`));
  const decoded = decodeResponse(text);
  const reply = decoded.output
    .filter((item) => item.type === "message")
    .flatMap((item) => (item.content as Array<{ text?: string }>).map((part) => part.text ?? ""))
    .join("");
  const answer = decodeAnswer(reply) as Answer;
  return { ...grade(entry, answer), answer, tokens: decoded.usage?.total_tokens ?? 0 };
});

const sampleSafely = (entry: Case, model: string, sample: number) =>
  runSample(entry, model).pipe(
    Effect.map((result) => ({ case: entry.id, model, sample, ...result })),
    Effect.catchCause((cause) =>
      Effect.succeed({ case: entry.id, model, sample, error: String(cause) }),
    ),
  );

const summary = await Effect.runPromise(
  Effect.gen(function* () {
    NodeFS.mkdirSync(outDirectory, { recursive: true });
    const jobs = models.flatMap((model) =>
      selected.flatMap((entry) =>
        Array.from({ length: Number(values.samples) }, (_, n) => ({ model, entry, n })),
      ),
    );
    const rows = yield* Effect.forEach(
      jobs,
      ({ model, entry, n }) => sampleSafely(entry, model, n),
      { concurrency: Number(values.concurrency) },
    );
    NodeFS.writeFileSync(
      NodePath.join(outDirectory, "results.ndjson"),
      rows.map((row) => encodeRow(row)).join("\n") + "\n",
    );
    const lines = ["| model | case | passed | errors |", "|---|---|---|---|"];
    for (const model of models) {
      for (const entry of selected) {
        const own = rows.filter((row) => row.model === model && row.case === entry.id);
        const passes = own.filter((row) => "pass" in row && row.pass).length;
        const errors = own.filter((row) => "error" in row).length;
        // A case fails when half or more of its samples fail; an error is a failed sample.
        lines.push(
          `| ${model} | ${entry.id} | ${passes}/${own.length}${passes > own.length / 2 ? "" : " FAIL"} | ${errors} |`,
        );
      }
    }
    const report = lines.join("\n") + "\n";
    NodeFS.writeFileSync(NodePath.join(outDirectory, "summary.md"), report);
    return report;
  }).pipe(Effect.provide(FetchHttpClient.layer)),
);
process.stdout.write(summary);
