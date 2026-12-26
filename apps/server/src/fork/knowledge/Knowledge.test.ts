// oxlint-disable effecttsgo/node-builtin-import -- directory junctions need node:fs symlink types.
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it, vi } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { InferenceServerId } from "@t3tools/contracts/inference";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as McpServer from "effect/ai/McpServer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { asAgentIn, threads } from "../memory/memory.testkit.ts";
import { chunkText } from "./chunker.ts";
import { readText, refusalFor, resolveSourcePath } from "./files.ts";
import { parseIgnore } from "./ignore.ts";
import { Knowledge } from "./Knowledge.ts";
import { layerKnowledgeTest, layerKnowledgeToolsTest } from "./knowledge.testkit.ts";
import { renderHits } from "./mcpTools.ts";

const PROJECT = ProjectId.make("project-app");

/** A temporary folder with `files` written into `<root>/library`, and helpers to change it. */
const makeLibrary = Effect.fn("makeLibrary")(function* (
  files: Record<string, string | Uint8Array>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-knowledge-" });
  const library = path.join(root, "library");
  const write = Effect.fn("write")(function* (relPath: string, content: string | Uint8Array) {
    const file = path.join(library, relPath);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* typeof content === "string"
      ? fs.writeFileString(file, content)
      : fs.writeFile(file, content);
  });
  for (const [relPath, content] of Object.entries(files)) yield* write(relPath, content);
  return { root, library, write, path, fs };
});

/** Adds the source, waits out the run it starts, then indexes once more in this fiber. */
const addAndIndex = Effect.fn("addAndIndex")(function* (library: string) {
  const knowledge = yield* Knowledge;
  const source = yield* knowledge.addSource({ projectId: PROJECT, kind: "folder", path: library });
  yield* knowledge.cancel(source.id);
  yield* knowledge.indexNow(source.id);
  return source.id;
});

/** A directory junction on Windows (no privilege needed), a plain symlink elsewhere. */
const dirLink = (target: string, link: string) =>
  Effect.promise(() => NodeFS.promises.symlink(target, link, "junction"));

const indexedPaths = (sourceId: string) =>
  SqlClient.SqlClient.pipe(
    Effect.flatMap(
      (sql) => sql<{ readonly relPath: string }>`SELECT rel_path AS "relPath" FROM knowledge_files
        WHERE source_id = ${sourceId} AND hash != '' ORDER BY rel_path`,
    ),
    Effect.map((rows) => rows.map((row) => row.relPath)),
  );

describe("knowledge indexer", () => {
  it.effect("re-indexes only changed files and drops deleted ones", () =>
    Effect.gen(function* () {
      const { root, library, write, path, fs } = yield* makeLibrary({
        "alpha.md": "# Alpha\n\nDeploys go through the release train.",
        "beta.md": "Beta notes about caching.",
        "gamma.md": "Gamma will be deleted.",
      });
      yield* Effect.gen(function* () {
        const knowledge = yield* Knowledge;
        const sourceId = yield* addAndIndex(library);
        expect(yield* indexedPaths(sourceId)).toEqual(["alpha.md", "beta.md", "gamma.md"]);
        expect(yield* knowledge.indexNow(sourceId)).toEqual({
          indexed: 0,
          unchanged: 3,
          removed: 0,
        });

        yield* write("beta.md", "Beta now covers the cache eviction policy.");
        // Touched with a new mtime but the same bytes: the hash keeps its chunks.
        const later = 4_102_444_800; // 2100-01-01, in seconds
        yield* fs.utimes(path.join(library, "alpha.md"), later, later);
        yield* fs.utimes(path.join(library, "beta.md"), later, later);
        yield* fs.remove(path.join(library, "gamma.md"));

        expect(yield* knowledge.indexNow(sourceId)).toEqual({
          indexed: 1,
          unchanged: 1,
          removed: 1,
        });
        expect(yield* indexedPaths(sourceId)).toEqual(["alpha.md", "beta.md"]);
        expect(yield* knowledge.search({ projectId: PROJECT, query: "gamma", limit: 5 })).toEqual(
          [],
        );
        const hits = yield* knowledge.search({ projectId: PROJECT, query: "eviction", limit: 5 });
        expect(hits.map((hit) => path.basename(hit.path))).toEqual(["beta.md"]);
        expect(hits[0]!.path).toContain(path.join("library", "beta.md"));
        expect(hits[0]!.lineStart).toBe(1);
      }).pipe(Effect.provide(layerKnowledgeTest({ root })));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("respects .gitignore, the default excludes and skips binaries", () =>
    Effect.gen(function* () {
      const { root, library } = yield* makeLibrary({
        ".gitignore": "drafts/\n*.log\n!.env\n!id_rsa\n",
        "notes/ok.md": "Keep me.",
        "drafts/wip.md": "Ignored by .gitignore.",
        "app.log": "Ignored by .gitignore.",
        ".env": "TOKEN=1",
        ".env.local": "TOKEN=2",
        "server.pem": "-----BEGIN-----",
        id_rsa: "private key",
        "deploy.key": "key",
        "cert.p12": "p12",
        "my-credentials.txt": "user:pass",
        "vault.kdbx": "kdbx",
        "bitwarden_export.json": "{}",
        ".ssh/config": "Host *",
        ".aws/config": "[default]",
        "node_modules/pkg/readme.md": "vendored",
        "image.bin": new Uint8Array([1, 0, 2, 3]),
      });
      yield* Effect.gen(function* () {
        const knowledge = yield* Knowledge;
        const sourceId = yield* addAndIndex(library);
        expect(yield* indexedPaths(sourceId)).toEqual([".gitignore", "notes/ok.md"]);
        const [source] = yield* knowledge.list(PROJECT);
        expect(source).toMatchObject({ state: "ready", files: 3, skipped: 1 });
      }).pipe(Effect.provide(layerKnowledgeTest({ root })));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect.skipIf(!symlinksSupported)("never follows a symlink out of the source", () =>
    Effect.gen(function* () {
      const { root, library, path, fs } = yield* makeLibrary({ "inside.md": "inside" });
      yield* fs.makeDirectory(path.join(root, "outside"));
      yield* fs.writeFileString(path.join(root, "outside", "secret.md"), "outside");
      yield* fs.symlink(path.join(root, "outside"), path.join(library, "linked"));
      yield* fs.symlink(path.join(root, "outside", "secret.md"), path.join(library, "file.md"));
      yield* Effect.gen(function* () {
        expect(yield* indexedPaths(yield* addAndIndex(library))).toEqual(["inside.md"]);
      }).pipe(Effect.provide(layerKnowledgeTest({ root })));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("refuses a source folder swapped for a link and keeps its index", () =>
    Effect.gen(function* () {
      const { root, library, path, fs } = yield* makeLibrary({ "inside.md": "inside" });
      yield* fs.makeDirectory(path.join(root, "outside"));
      yield* fs.writeFileString(path.join(root, "outside", "secret.md"), "outside");
      yield* Effect.gen(function* () {
        const knowledge = yield* Knowledge;
        const sourceId = yield* addAndIndex(library);
        yield* fs.rename(library, path.join(root, "moved"));
        yield* dirLink(path.join(root, "outside"), library);
        expect((yield* knowledge.indexNow(sourceId).pipe(Effect.flip)).message).toContain("link");
        expect(yield* indexedPaths(sourceId)).toEqual(["inside.md"]);
        const env = { platform: yield* HostProcess.Platform, home: path.join(root, "home") };
        expect(
          yield* Effect.promise(() => readText(env, path.join(library, "secret.md"))),
        ).toBeNull();
      }).pipe(Effect.provide(layerKnowledgeTest({ root })));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("keeps the index when the source folder cannot be listed", () =>
    Effect.gen(function* () {
      const { root, library, fs } = yield* makeLibrary({ "kept.md": "kept" });
      yield* Effect.gen(function* () {
        const knowledge = yield* Knowledge;
        const sourceId = yield* addAndIndex(library);
        yield* fs.remove(library, { recursive: true });
        yield* fs.writeFileString(library, "now a file");
        yield* knowledge.indexNow(sourceId).pipe(Effect.flip);
        expect(yield* indexedPaths(sourceId)).toEqual(["kept.md"]);
      }).pipe(Effect.provide(layerKnowledgeTest({ root })));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("creates no notes folder through a link out of the project", () =>
    Effect.gen(function* () {
      const { root, path, fs } = yield* makeLibrary({});
      yield* fs.makeDirectory(path.join(root, PROJECT), { recursive: true });
      yield* fs.makeDirectory(path.join(root, "outside"));
      yield* dirLink(path.join(root, "outside"), path.join(root, PROJECT, "linked"));
      yield* Effect.gen(function* () {
        const knowledge = yield* Knowledge;
        const refused = yield* knowledge
          .addSource({ projectId: PROJECT, kind: "notes", path: "linked/new-notes" })
          .pipe(Effect.flip);
        expect(refused.message).toContain("inside the project");
        expect(yield* fs.exists(path.join(root, "outside", "new-notes"))).toBe(false);
      }).pipe(Effect.provide(layerKnowledgeTest({ root })));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  for (const linkType of ["junction", "dir"] as const) {
    it.effect.skipIf(linkType === "dir" && !symlinksSupported)(
      `makes no notes folders below a checked folder that becomes a ${linkType} before mkdir`,
      () =>
        Effect.gen(function* () {
          const { root, path, fs } = yield* makeLibrary({});
          const env = { platform: yield* HostProcess.Platform, home: path.join(root, "home") };
          const project = path.join(root, "project");
          const notes = path.join(project, "notes");
          const outside = path.join(root, "outside");
          yield* fs.makeDirectory(notes, { recursive: true });
          yield* fs.makeDirectory(outside);
          const resolve = (notesPath: string) =>
            Effect.promise(() =>
              resolveSourcePath({ env, projectRoot: project, kind: "notes", path: notesPath }),
            );
          const mkdir = NodeFS.promises.mkdir;
          {
            using spy = vi
              .spyOn(NodeFS.promises, "mkdir")
              .mockImplementationOnce(async (dir, options) => {
                await NodeFS.promises.rename(notes, `${notes}-moved`);
                await NodeFS.promises.symlink(outside, notes, linkType);
                return mkdir(dir, options);
              });
            expect((yield* resolve("notes/a/b"))._tag).toBe("Refused");
            expect(spy).toHaveBeenCalled();
          }
          expect(yield* fs.exists(path.join(outside, "a", "b"))).toBe(false);
          yield* Effect.promise(() => NodeFS.promises.unlink(notes));
          yield* fs.rename(`${notes}-moved`, notes);
          const caseless = ["win32", "darwin"].includes(env.platform);
          const projectReal = yield* Effect.promise(() => NodeFS.promises.realpath(project));
          expect(yield* resolve(caseless ? "NOTES/a/b" : "notes/a/b")).toEqual({
            _tag: "Ok",
            path: path.join(projectReal, "notes", "a", "b"),
          });
        }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    );
  }

  it.effect("reads nothing outside the source when a folder becomes a link during the open", () =>
    Effect.gen(function* () {
      const { root, library, path, fs } = yield* makeLibrary({ "sub/note.md": "inside" });
      const env = { platform: yield* HostProcess.Platform, home: path.join(root, "home") };
      const sub = path.join(library, "sub");
      const note = path.join(sub, "note.md");
      yield* fs.makeDirectory(path.join(root, "outside"));
      yield* fs.writeFileString(path.join(root, "outside", "note.md"), "outside");
      const open = NodeFS.promises.open;
      // Swapped back too: the path then resolves to itself again but names another file.
      for (const swapBack of [false, true]) {
        using spy = vi
          .spyOn(NodeFS.promises, "open")
          .mockImplementationOnce(async (file, flags) => {
            await NodeFS.promises.rename(sub, `${sub}-moved`);
            await NodeFS.promises.symlink(path.join(root, "outside"), sub, "junction");
            const handle = await open(file, flags);
            if (swapBack) {
              await NodeFS.promises.unlink(sub);
              await NodeFS.promises.rename(`${sub}-moved`, sub);
            }
            return handle;
          });
        expect(yield* Effect.promise(() => readText(env, note))).toBeNull();
        expect(spy).toHaveBeenCalled();
        if (!swapBack) {
          yield* Effect.promise(() => NodeFS.promises.unlink(sub));
          yield* fs.rename(`${sub}-moved`, sub);
        }
      }
      expect((yield* Effect.promise(() => readText(env, note)))?.text).toBe("inside");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect.skipIf(!["win32", "darwin"].includes(HostProcess.Platform.defaultValue()))(
    "keeps indexing a source after a case-only rename",
    () =>
      Effect.gen(function* () {
        const { root, library, write, path, fs } = yield* makeLibrary({ "a.md": "alpha" });
        yield* Effect.gen(function* () {
          const knowledge = yield* Knowledge;
          const sourceId = yield* addAndIndex(library);
          yield* fs.rename(library, path.join(root, "LIBRARY"));
          yield* write("b.md", "beta");
          yield* knowledge.indexNow(sourceId);
          expect(yield* indexedPaths(sourceId)).toEqual(["a.md", "b.md"]);
        }).pipe(Effect.provide(layerKnowledgeTest({ root })));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("keeps a subfolder's index when only that subfolder cannot be listed", () =>
    Effect.gen(function* () {
      const { root, library, write, path } = yield* makeLibrary({
        "a.md": "alpha",
        "sub/b.md": "beta",
      });
      yield* Effect.gen(function* () {
        const knowledge = yield* Knowledge;
        const sourceId = yield* addAndIndex(library);
        yield* write("c.md", "gamma");
        const readdir = NodeFS.promises.readdir;
        using _denied = vi
          .spyOn(NodeFS.promises, "readdir")
          .mockImplementation(((dir: NodeFS.PathLike, options: never) =>
            String(dir).endsWith(path.join("library", "sub"))
              ? Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" }))
              : readdir(dir, options)) as typeof readdir);
        yield* knowledge.indexNow(sourceId);
        expect(yield* indexedPaths(sourceId)).toEqual(["a.md", "c.md", "sub/b.md"]);
      }).pipe(Effect.provide(layerKnowledgeTest({ root })));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("adds one notes folder when two are added at once", () =>
    Effect.gen(function* () {
      const { root, path, fs } = yield* makeLibrary({});
      yield* fs.makeDirectory(path.join(root, PROJECT), { recursive: true });
      // Each call draws its id between the notes check and the insert: hold both there.
      const bothChecked = yield* Deferred.make<void>();
      let drawn = 0;
      const base = SecureRandom.make((size) => crypto.getRandomValues(new Uint8Array(size)));
      const random = {
        ...base,
        uuidV4: (() =>
          Effect.suspend(() =>
            ++drawn === 2 ? Deferred.succeed(bothChecked, undefined) : Effect.void,
          ).pipe(
            Effect.andThen(Deferred.await(bothChecked)),
            Effect.andThen(base.uuidV4()),
          )) as typeof base.uuidV4,
      };
      yield* Effect.gen(function* () {
        const knowledge = yield* Knowledge;
        const results = yield* Effect.forEach(
          ["notes-a", "notes-b"],
          (notes) =>
            Effect.result(knowledge.addSource({ projectId: PROJECT, kind: "notes", path: notes })),
          { concurrency: "unbounded" },
        );
        expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
        const sql = yield* SqlClient.SqlClient;
        expect(yield* sql`SELECT id FROM knowledge_sources WHERE kind = 'notes'`).toHaveLength(1);
      }).pipe(Effect.provide(layerKnowledgeTest({ root, random })));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("stops climbing when the project folder can no longer be found", () =>
    Effect.gen(function* () {
      const { root, path, fs } = yield* makeLibrary({});
      yield* fs.makeDirectory(path.join(root, PROJECT), { recursive: true });
      yield* Effect.gen(function* () {
        const knowledge = yield* Knowledge;
        const lstat = NodeFS.promises.lstat;
        let calls = 0;
        // An unreachable share: nothing up to its root can be found. Bounded so a regression ends.
        using _gone = vi
          .spyOn(NodeFS.promises, "lstat")
          .mockImplementation(((file: NodeFS.PathLike) =>
            ++calls > 100
              ? lstat(file)
              : Promise.reject(
                  Object.assign(new Error("gone"), { code: "ENOENT" }),
                )) as typeof lstat);
        const refused = yield* knowledge
          .addSource({ projectId: PROJECT, kind: "notes", path: "notes" })
          .pipe(Effect.flip);
        expect(refused.message).toContain("inside the project");
        expect(calls).toBeLessThan(100);
      }).pipe(Effect.provide(layerKnowledgeTest({ root })));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("refuses roots, home, secret folders and notes outside the project", () =>
    Effect.gen(function* () {
      const { root, library, path, fs } = yield* makeLibrary({ "a.md": "a" });
      yield* fs.makeDirectory(path.join(root, PROJECT));
      const home = path.join(root, "home", "me");
      const env = { platform: yield* HostProcess.Platform, home };
      expect(refusalFor(env, path.parse(root).root)).toContain("root");
      expect(refusalFor(env, home)).toContain("home folder");
      expect(refusalFor(env, path.join(root, "home"))).toContain("home folder");
      expect(refusalFor(env, path.join(home, ".ssh"))).toContain("never indexed");
      expect(refusalFor(env, path.join(home, "docs"))).toBeNull();
      yield* fs.makeDirectory(path.join(library, ".aws"));
      yield* Effect.gen(function* () {
        const knowledge = yield* Knowledge;
        const refused = (kind: "folder" | "notes", target: string) =>
          knowledge.addSource({ projectId: PROJECT, kind, path: target }).pipe(Effect.flip);
        expect((yield* refused("folder", path.join(library, ".aws"))).message).toContain(
          "never indexed",
        );
        expect((yield* refused("notes", library)).message).toContain("inside the project");
        expect((yield* refused("folder", path.join(library, "missing"))).message).toContain(
          "Nothing exists",
        );
        const notes = yield* knowledge.addSource({
          projectId: PROJECT,
          kind: "notes",
          path: "notes",
        });
        expect(notes.path).toContain(path.join(PROJECT, "notes"));
        expect((yield* refused("notes", "more-notes")).message).toContain("already has");
        yield* knowledge.removeSource(notes.id);
        expect(yield* knowledge.list(PROJECT)).toEqual([]);
      }).pipe(Effect.provide(layerKnowledgeTest({ root })));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

// Each word votes for one concept, so a paraphrase lands near the chunk it means.
const CONCEPTS = [
  ["dependency", "dependencies", "package", "packages", "pnpm", "install"],
  ["deploy", "release", "ship", "production"],
];
const fakeEmbedder = (inputs: Array<string>) =>
  HttpClient.make((request) => {
    const body =
      request.body._tag === "Uint8Array"
        ? (JSON.parse(new TextDecoder().decode(request.body.body)) as { input: Array<string> })
        : { input: [] };
    inputs.push(...body.input);
    const embed = (text: string) =>
      CONCEPTS.map(
        (words) =>
          0.01 +
          (text.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => words.includes(w)).length,
      );
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        Response.json({
          data: body.input.map((text, index) => ({ index, embedding: embed(text) })),
        }),
      ),
    );
  });

const EMBED_SERVER = InferenceServerId.make("local");
const withEmbedder = (root: string, embedder: HttpClient.HttpClient) => ({
  root,
  embedder,
  settings: {
    inferenceServers: {
      [EMBED_SERVER]: { baseUrl: "http://127.0.0.1:1234/v1", apiKey: "", enabled: true },
    },
    cmdeck: { memoryEmbedder: { serverId: EMBED_SERVER, model: "nomic-embed" } },
  },
});

describe("knowledge search with the memory embedder", () => {
  it.effect("finds a chunk by meaning with the embedder memory uses", () =>
    Effect.gen(function* () {
      const { root, library } = yield* makeLibrary({
        "setup.md": "Add packages with pnpm install, never npm.",
        "ops.md": "Ship to production from main.",
      });
      const inputs: Array<string> = [];
      yield* Effect.gen(function* () {
        const knowledge = yield* Knowledge;
        yield* addAndIndex(library);
        const hits = yield* knowledge.search({
          projectId: PROJECT,
          query: "How do I add a dependency?",
          limit: 1,
        });
        expect(hits.map((hit) => hit.path)).toEqual([expect.stringMatching(/setup\.md$/)]);
        expect(inputs[0]).toBe("How do I add a dependency?");
        expect(inputs).toHaveLength(3);
      }).pipe(Effect.provide(layerKnowledgeTest(withEmbedder(root, fakeEmbedder(inputs)))));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("stores no vector for a chunk replaced while it was embedded", () =>
    Effect.gen(function* () {
      const { root, library, write } = yield* makeLibrary({ "a.md": "Ship to production." });
      const called = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const inner = fakeEmbedder([]);
      const gated = HttpClient.make((request) =>
        Deferred.succeed(called, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(inner.execute(request)),
        ),
      );
      yield* Effect.gen(function* () {
        const knowledge = yield* Knowledge;
        const sourceId = yield* addAndIndex(library);
        const searching = yield* knowledge
          .search({ projectId: PROJECT, query: "deploy", limit: 1 })
          .pipe(Effect.forkChild);
        yield* Deferred.await(called);
        // The new chunk takes the freed rowid of the one being embedded.
        yield* write("a.md", "Add packages with pnpm install.");
        yield* knowledge.indexNow(sourceId);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(searching);
        const sql = yield* SqlClient.SqlClient;
        expect(yield* sql`SELECT chunk_seq FROM knowledge_vectors`).toEqual([]);
      }).pipe(Effect.provide(layerKnowledgeTest(withEmbedder(root, gated))));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("knowledge_search", () => {
  it.effect("returns fenced, cited excerpts from the caller's project only", () =>
    Effect.gen(function* () {
      const { root, library } = yield* makeLibrary({
        "runbook.md": "Restart the queue worker with `make restart`. Ask $skill and @file nothing.",
      });
      yield* Effect.gen(function* () {
        yield* addAndIndex(library);
        const call = (threadId: (typeof threads)[keyof typeof threads]["id"]) =>
          McpServer.McpServer.pipe(
            Effect.flatMap((server) =>
              server.callTool({ name: "knowledge_search", arguments: { query: "queue worker" } }),
            ),
            asAgentIn(threadId),
          );
        const own = (yield* call(threads.main.id)).structuredContent as {
          results: ReadonlyArray<{ path: string; line: number; excerpt: string }>;
        };
        expect(own.results).toHaveLength(1);
        expect(own.results[0]!.path).toMatch(/runbook\.md$/);
        expect(own.results[0]!.line).toBe(1);
        expect(own.results[0]!.excerpt.startsWith("```text\n")).toBe(true);
        expect(own.results[0]!.excerpt).not.toContain(" $skill");
        expect(own.results[0]!.excerpt).not.toContain(" @file");
        const other = (yield* call(threads.other.id)).structuredContent as {
          results: ReadonlyArray<unknown>;
        };
        expect(other.results).toEqual([]);
      }).pipe(Effect.provide(layerKnowledgeToolsTest({ root })));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it("fences each excerpt past its backticks and caps the whole answer", () => {
    const hits = Array.from({ length: 20 }, (_, index) => ({
      sourceId: "s",
      kind: "folder" as const,
      path: `/docs/${index}.md`,
      lineStart: 1,
      content: "````\n".concat("x".repeat(5_000)),
    }));
    const rendered = renderHits(hits);
    expect(rendered[0]!.excerpt.startsWith("`````text\n")).toBe(true);
    expect(
      rendered.reduce((total, hit) => total + hit.excerpt.length + hit.path.length, 0),
    ).toBeLessThanOrEqual(40_000);
  });

  it("counts the fences of a long backtick run against the cap", () => {
    const hit = (content: string) => ({
      sourceId: "s",
      kind: "folder" as const,
      path: "/docs/a.md",
      lineStart: 1,
      content,
    });
    const rendered = renderHits([hit("`".repeat(50_000)), hit("plain text")]);
    expect(
      rendered.reduce((total, entry) => total + entry.excerpt.length + entry.path.length, 0),
    ).toBeLessThanOrEqual(40_000);
    expect(rendered.at(-1)!.excerpt).toContain("plain text");
  });
});

describe("ignore rules and chunks", () => {
  it("matches gitignore anchoring, folders and negation", () => {
    const rules = parseIgnore("/top.md\nbuild/\n*.tmp\n!keep.tmp\ndocs/**/draft.md\n");
    expect(rules.ignores("top.md", false)).toBe(true);
    expect(rules.ignores("sub/top.md", false)).toBe(false);
    expect(rules.ignores("a/build/x.md", false)).toBe(true);
    expect(rules.ignores("a/build", false)).toBe(false);
    expect(rules.ignores("x.tmp", false)).toBe(true);
    expect(rules.ignores("keep.tmp", false)).toBe(false);
    expect(rules.ignores("docs/a/b/draft.md", false)).toBe(true);
  });

  it("splits long text into chunks that start on their own lines", () => {
    const paragraphs = Array.from({ length: 6 }, (_, index) =>
      Array.from({ length: 200 }, () => `word${index}`).join(" "),
    );
    const chunks = chunkText(paragraphs.join("\n\n"), 400);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]!.lineStart).toBe(1);
    expect(chunks.map((chunk) => chunk.lineStart)).toEqual(
      chunks.map((chunk) => chunk.lineStart).toSorted((left, right) => left - right),
    );
    expect(chunks.at(-1)!.lineStart).toBeGreaterThan(1);
  });

  it("cites each chunk's own line when chunks start with the same word", () => {
    const paragraph = "Heading one two three four five six seven eight nine";
    const chunks = chunkText(Array.from({ length: 4 }, () => paragraph).join("\n\n"), 15);
    expect(chunks.map((chunk) => chunk.lineStart)).toEqual([1, 3, 5, 7]);
  });
});
