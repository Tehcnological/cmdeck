import type { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type DecisionsError,
  type SkillProposal,
  type SkillProposalApproveInput,
  SkillProposalsError,
  type SkillProposalsList,
  type SkillProposalsProjectInput,
  type SkillTarget,
} from "@t3tools/contracts/fork";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as MilestoneHub from "../../milestones/MilestoneHub.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as BackgroundModels from "../backgroundModels/BackgroundModels.ts";
import * as TextGenerators from "../../textGeneration/TextGenerators.ts";
import { Decisions, watchedProjects } from "../decisions/Decisions.ts";
import { IDLE } from "../lessons/Lessons.ts";
import * as MemoryAccess from "../memory/MemoryAccess.ts";
import { MemoryStore } from "../memory/MemoryStore.ts";
import { ineligibility, isToolItem, TOOL_ITEM_TYPES, toolTexts, usesSkill } from "./eligibility.ts";
import {
  buildSkillPrompt,
  isSkillName,
  sessionInput,
  SkillReply,
  skillCandidate,
} from "./prompt.ts";

/** A skill CMDeck wrote that no run has used for this long moves to the archive. */
const ARCHIVE_AFTER: Duration.Input = "30 days";
const SWEEP_EVERY: Duration.Input = "1 day";
const MODEL_TIMEOUT: Duration.Input = "2 minutes";

// The runner reports this name in errors; skill proposals are not one of upstream's text operations.
const SKILLS_OPERATION = "skillProposals" as TextGenerationOperations.Operation;

interface Row {
  readonly id: string;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly name: string;
  readonly description: string;
  readonly content: string;
  readonly status: SkillProposal["status"];
  readonly createdAt: string;
  readonly target: SkillTarget | null;
  readonly path: string | null;
  readonly archivePath: string | null;
  readonly lastUsedAt: string | null;
}

const toProposal = ({ archivePath: _, ...row }: Row): SkillProposal => row;

/**
 * Skill proposals (WI-3.05): an opted-in project's busy sessions are read by the decision model,
 * which may propose a reusable skill. Nothing reaches a harness's skill folder until a person
 * approves it; skills CMDeck wrote and nobody used for 30 days move to CMDeck's archive and can
 * be restored. Nothing is ever deleted.
 */
export class SkillProposals extends Context.Service<
  SkillProposals,
  {
    /** Opts a project in (a `skillProposals` consent) or out, and starts or stops the worker. */
    readonly setProject: (input: SkillProposalsProjectInput) => Effect.Effect<void, DecisionsError>;
    /** One pass over an eligible thread; how many skills it proposed (0 or 1). Never fails. */
    readonly propose: (threadId: ThreadId) => Effect.Effect<number>;
    readonly list: Effect.Effect<SkillProposalsList, SkillProposalsError>;
    /** Writes a pending skill into the target harness's user skill folder. */
    readonly approve: (
      input: SkillProposalApproveInput,
    ) => Effect.Effect<SkillProposal, SkillProposalsError>;
    readonly reject: (id: string) => Effect.Effect<SkillProposal, SkillProposalsError>;
    /** Puts a rejected proposal back with the pending ones. */
    readonly reopen: (id: string) => Effect.Effect<SkillProposal, SkillProposalsError>;
    /** Moves an installed skill's folder to CMDeck's archive. */
    readonly archive: (id: string) => Effect.Effect<SkillProposal, SkillProposalsError>;
    /** Moves an archived skill's folder back where it was installed. */
    readonly restore: (id: string) => Effect.Effect<SkillProposal, SkillProposalsError>;
    /** Archives installed skills unused for `ARCHIVE_AFTER`; how many. Never fails. */
    readonly sweep: Effect.Effect<number>;
  }
>()("t3/fork/skillProposals/SkillProposals") {}

const isSkillProposalsError = Schema.is(SkillProposalsError);

const failure =
  (detail: string, extra: { readonly exists?: boolean } = {}) =>
  (cause?: unknown) =>
    new SkillProposalsError({ detail, ...extra, ...(cause === undefined ? {} : { cause }) });

/** @public Tests build it over their own projection store. */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const decisions = yield* Decisions;
  const memory = yield* MemoryStore;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const textGenerators = yield* TextGenerators.TextGenerators;
  const backgroundModels = yield* Effect.serviceOption(BackgroundModels.BackgroundModels);
  const hub = yield* MilestoneHub.MilestoneHub;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const home = yield* HostProcess.HomeDirectory;
  const environment = yield* HostProcess.Environment;
  const archiveRoot = path.join(stateDir, "skill-archive");
  // Every change to a proposal and its folder runs alone, so a check and its write are one step.
  const changes = yield* Semaphore.make(1);
  // One pass at a time: a pass is a model call.
  const gate = yield* Semaphore.make(1);
  const transitions = yield* Semaphore.make(1);
  const active = yield* FiberHandle.make<void, never>();

  const configDir = (variable: string, fallback: string) => {
    const value = environment[variable]?.trim();
    return value ? path.resolve(value) : path.join(home, fallback);
  };
  /** Each harness's user skill folder; harnesses without one are not offered. */
  const folders: Record<SkillTarget, string> = {
    claude: path.join(configDir("CLAUDE_CONFIG_DIR", ".claude"), "skills"),
    codex: path.join(configDir("CODEX_HOME", ".codex"), "skills"),
    cursor: path.join(home, ".cursor", "skills"),
  };

  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  /** Keeps the service's own failures and names every other one, platform or SQL. */
  const failsAs =
    (detail: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.mapError(effect, (error) =>
        isSkillProposalsError(error) ? error : failure(detail)(error),
      );
  const select = sql.literal(`SELECT id, project_id AS "projectId", thread_id AS "threadId", name,
    description, content, status, created_at AS "createdAt", target, path,
    archive_path AS "archivePath", last_used_at AS "lastUsedAt" FROM skill_proposals`);

  const load = (id: string) =>
    sql<Row>`${select} WHERE id = ${id}`.pipe(
      Effect.mapError(failure("Could not read the skill proposal.")),
      Effect.flatMap((rows) =>
        rows[0] === undefined
          ? Effect.fail(failure("There is no skill proposal with that id.")())
          : Effect.succeed(rows[0]),
      ),
    );
  const requireStatus = (row: Row, status: Row["status"], verb: string) =>
    row.status === status
      ? Effect.succeed(row)
      : Effect.fail(
          failure(`Only a skill that is ${status} can be ${verb}; this one is ${row.status}.`)(),
        );
  const installedCount = sql<{ readonly count: number }>`SELECT COUNT(*) AS count
    FROM skill_proposals WHERE status = 'installed'`.pipe(
    Effect.map((rows) => rows[0]?.count ?? 0),
  );

  /** Exists without following a link; a link is refused, never followed or moved. */
  const entryKind = (target: string) =>
    fs.lstat(target).pipe(
      Effect.map((info) => (info.type === "SymbolicLink" ? ("link" as const) : ("entry" as const))),
      Effect.catchTags({
        PlatformError: (error) =>
          error.reason._tag === "NotFound" ? Effect.succeed("none" as const) : Effect.fail(error),
      }),
    );

  /** The skill's folder inside `root`, or a failure when the name could leave it. */
  const skillDir = (root: string, name: string) => {
    const dir = path.resolve(root, name);
    const relative = path.relative(root, dir);
    return isSkillName(name) && relative === name
      ? Effect.succeed(dir)
      : Effect.fail(failure("The skill name is not a safe folder name.")());
  };

  const moveFolder = Effect.fn("SkillProposals.moveFolder")(function* (from: string, to: string) {
    if ((yield* entryKind(from)) !== "entry") {
      return yield* failure(`The skill folder ${from} is missing or is a link.`)();
    }
    if ((yield* entryKind(to)) !== "none") {
      return yield* failure(`Something already exists at ${to}.`, { exists: true })();
    }
    yield* fs.makeDirectory(path.dirname(to), { recursive: true });
    // shortcut: rename fails across drives; the archive lives in CMDeck's data folder, usually
    // on the same drive as home. Copy-then-remove if users report it.
    yield* fs.rename(from, to);
  });

  const archiveDirFor = (row: Row) =>
    now.pipe(
      Effect.map((at) =>
        path.join(archiveRoot, `${row.name}-${at.replaceAll(/[:.]/gu, "-")}-${row.id.slice(0, 8)}`),
      ),
    );

  const list: SkillProposals["Service"]["list"] = sql<Row>`${select}
    ORDER BY created_at DESC`.pipe(
    Effect.map((rows) => ({
      proposals: rows.map(toProposal),
      targets: (Object.keys(folders) as Array<SkillTarget>).map((target) => ({
        target,
        path: folders[target],
      })),
    })),
    Effect.mapError(failure("Could not list skill proposals.")),
  );

  const approve: SkillProposals["Service"]["approve"] = (input) =>
    changes.withPermits(1)(
      Effect.gen(function* () {
        const row = yield* load(input.id).pipe(
          Effect.flatMap((found) => requireStatus(found, "pending", "approved")),
        );
        const root = folders[input.target];
        const dir = yield* skillDir(root, row.name);
        yield* fs.makeDirectory(root, { recursive: true });
        if ((yield* entryKind(root)) === "link") {
          return yield* failure(`${root} is a link; CMDeck does not write through links.`)();
        }
        const existing = yield* entryKind(dir);
        if (existing === "link") {
          return yield* failure(`${dir} is a link; CMDeck does not replace links.`)();
        }
        if (existing === "entry") {
          if (input.replace !== true) {
            return yield* failure(`A skill named ${row.name} already exists in ${root}.`, {
              exists: true,
            })();
          }
          // Never deleted: the skill it replaces moves to the archive, with a row so it can be
          // restored. Its SKILL.md is not read: it is not CMDeck's and may be a link.
          const archived = path.join(yield* archiveDirFor(row), "replaced", row.name);
          yield* moveFolder(dir, archived);
          // A skill CMDeck installed there keeps its row, now archived, so no two rows own the folder.
          const tracked = yield* sql<{ readonly id: string }>`UPDATE skill_proposals
            SET status = 'archived', archive_path = ${archived}
            WHERE status = 'installed' AND path = ${dir} RETURNING id`;
          if (tracked.length === 0) {
            yield* sql`INSERT INTO skill_proposals (id, project_id, thread_id, name, description,
              content, status, created_at, target, path, archive_path, replaced)
              VALUES (${yield* random.uuidV4()}, ${row.projectId}, ${row.threadId}, ${row.name},
                ${"The skill that was in this folder before a proposal replaced it."}, '',
                'archived', ${yield* now}, ${input.target}, ${dir}, ${archived}, 1)`;
          }
        }
        yield* fs.makeDirectory(dir);
        // `wx` creates the file or fails; it never writes through something already there.
        yield* fs.writeFileString(path.join(dir, "SKILL.md"), row.content, { flag: "wx" });
        const at = yield* now;
        yield* sql`UPDATE skill_proposals SET status = 'installed', target = ${input.target},
          path = ${dir}, last_used_at = ${at} WHERE id = ${row.id}`;
        return toProposal(yield* load(row.id));
      }).pipe(
        failsAs("Could not write the skill."),
        Effect.tap(() => sync),
      ),
    );

  const reject: SkillProposals["Service"]["reject"] = (id) =>
    changes.withPermits(1)(
      Effect.gen(function* () {
        const row = yield* load(id).pipe(
          Effect.flatMap((found) => requireStatus(found, "pending", "rejected")),
        );
        yield* sql`UPDATE skill_proposals SET status = 'rejected' WHERE id = ${row.id}`;
        return toProposal(yield* load(row.id));
      }).pipe(failsAs("Could not save the skill.")),
    );

  const reopen: SkillProposals["Service"]["reopen"] = (id) =>
    changes.withPermits(1)(
      Effect.gen(function* () {
        const row = yield* load(id).pipe(
          Effect.flatMap((found) => requireStatus(found, "rejected", "reopened")),
        );
        yield* sql`UPDATE skill_proposals SET status = 'pending' WHERE id = ${row.id}`;
        return toProposal(yield* load(row.id));
      }).pipe(failsAs("Could not save the skill.")),
    );

  const archiveRow = Effect.fn("SkillProposals.archiveRow")(function* (row: Row) {
    if (row.path === null) return yield* failure("The skill has no folder.")();
    const to = path.join(yield* archiveDirFor(row), row.name);
    yield* moveFolder(row.path, to);
    yield* sql`UPDATE skill_proposals SET status = 'archived', archive_path = ${to}
        WHERE id = ${row.id}`;
  }, failsAs("Could not move the skill to the archive."));

  const archive: SkillProposals["Service"]["archive"] = (id) =>
    changes
      .withPermits(1)(
        Effect.gen(function* () {
          const row = yield* load(id).pipe(
            Effect.flatMap((found) => requireStatus(found, "installed", "archived")),
          );
          yield* archiveRow(row);
          return toProposal(yield* load(row.id));
        }),
      )
      .pipe(Effect.tap(() => sync));

  const restore: SkillProposals["Service"]["restore"] = (id) =>
    changes
      .withPermits(1)(
        Effect.gen(function* () {
          const row = yield* load(id).pipe(
            Effect.flatMap((found) => requireStatus(found, "archived", "restored")),
          );
          if (row.path === null || row.archivePath === null || row.target === null) {
            return yield* failure("The archived skill has no recorded folder.")();
          }
          // The folder goes back only where it came from: a skill folder CMDeck knows.
          const dir = yield* skillDir(folders[row.target], row.name);
          if (dir !== row.path) {
            return yield* failure("The skill's harness folder has moved since it was archived.")();
          }
          yield* moveFolder(row.archivePath, dir);
          const at = yield* now;
          yield* sql`UPDATE skill_proposals SET status = 'installed', archive_path = NULL,
            last_used_at = ${at} WHERE id = ${row.id}`;
          return toProposal(yield* load(row.id));
        }).pipe(failsAs("Could not restore the skill.")),
      )
      .pipe(Effect.tap(() => sync));

  const sweep: SkillProposals["Service"]["sweep"] = Effect.gen(function* () {
    const cutoff = DateTime.formatIso(
      DateTime.subtractDuration(yield* DateTime.now, Duration.fromInputUnsafe(ARCHIVE_AFTER)),
    );
    const stale = yield* sql<Row>`${select}
      WHERE status = 'installed' AND replaced = 0 AND last_used_at < ${cutoff}`;
    let archived = 0;
    for (const { id, name } of stale) {
      const moved = yield* changes
        .withPermits(1)(
          Effect.gen(function* () {
            // A run may have used it, or someone moved it, since the list above was read.
            const row = yield* load(id);
            const unused = row.lastUsedAt !== null && row.lastUsedAt < cutoff;
            if (row.status !== "installed" || !unused) return false;
            yield* archiveRow(row);
            return true;
          }),
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(`Could not archive the unused skill ${name}.`, cause).pipe(
              Effect.as(false),
            ),
          ),
        );
      if (moved) archived += 1;
    }
    return archived;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("The unused-skill sweep failed; it runs again tomorrow.", cause).pipe(
        Effect.as(0),
      ),
    ),
  );

  const toolCountAt = (threadId: ThreadId) =>
    sql<{ readonly toolCount: number }>`SELECT tool_count AS "toolCount"
      FROM skill_proposal_threads WHERE thread_id = ${threadId}`.pipe(
      Effect.map((rows) => rows[0]?.toolCount),
    );

  /** Whether the thread may still teach a skill now: memory on, consent, not private. */
  const allowed = Effect.fn("SkillProposals.allowed")(function* (thread: {
    readonly id: ThreadId;
    readonly projectId: ProjectId;
  }) {
    if (!(yield* memory.enabled)) return undefined;
    const choice = yield* decisions.modelFor("skillProposals", thread.projectId);
    if (choice.source === "rules") return undefined;
    const context = yield* memory.threadContext(thread);
    return { choice, writes: MemoryAccess.allows(context, "write", `project:${thread.projectId}`) };
  });

  const pass = Effect.fn("SkillProposals.pass")(function* (threadId: ThreadId) {
    const thread = yield* projections.findThread(threadId);
    if (thread === null) return 0;
    const before = yield* allowed(thread);
    if (before === undefined) return 0;
    const { messages, turnItems } = yield* projections.getThreadRecords(
      threadId,
      ["messages", "turnItems"],
      { messageRoles: ["user", "assistant"], turnItemTypes: TOOL_ITEM_TYPES },
    );
    const toolItems = turnItems.filter(isToolItem);
    if (ineligibility({ thread, writes: before.writes, toolItems }) !== null) return 0;
    if ((yield* toolCountAt(threadId)) === toolItems.length) return 0;
    const model = before.choice.model;
    const runner = yield* BackgroundModels.textGeneratorRunner(
      backgroundModels,
      textGenerators,
      model.instanceId,
    );
    if (runner === undefined) return 0;
    const reply = yield* runner({
      operation: SKILLS_OPERATION,
      cwd: "",
      prompt: buildSkillPrompt(sessionInput(messages, toolItems)),
      outputSchema: SkillReply,
      modelSelection: { instanceId: model.instanceId, model: model.model },
    }).pipe(Effect.timeout(MODEL_TIMEOUT));
    // Memory may have been turned off, consent withdrawn, or the thread made private or archived
    // during the model call: check again right before writing.
    const after = yield* allowed(thread);
    const current = yield* projections.findThread(threadId);
    if (after === undefined || current === null) return 0;
    if (ineligibility({ thread: current, writes: after.writes, toolItems }) !== null) return 0;
    const at = yield* now;
    yield* sql`INSERT INTO skill_proposal_threads (thread_id, tool_count, proposed_at)
      VALUES (${threadId}, ${toolItems.length}, ${at})
      ON CONFLICT (thread_id) DO UPDATE SET tool_count = excluded.tool_count,
        proposed_at = excluded.proposed_at`;
    const candidate = skillCandidate(reply);
    if (candidate === null) return 0;
    const id = yield* random.uuidV4();
    // One proposal per name, except that a rejection only holds the name for `ARCHIVE_AFTER`.
    // shortcut: counted from when it was proposed, not rejected; add a rejected_at if that matters.
    const rejectedBefore = DateTime.formatIso(
      DateTime.subtractDuration(yield* DateTime.now, Duration.fromInputUnsafe(ARCHIVE_AFTER)),
    );
    const inserted = yield* sql.withTransaction(
      Effect.gen(function* () {
        // Checked again inside the write, ancestors too: a forget since the check above wins.
        if ((yield* memory.learningBlock(threadId)) !== null) return [];
        return yield* sql<{ readonly id: string }>`INSERT INTO skill_proposals
          (id, project_id, thread_id, name, description, content, status, created_at)
          SELECT ${id}, ${thread.projectId}, ${threadId}, ${candidate.name}, ${candidate.description},
            ${candidate.content}, 'pending', ${at}
          WHERE NOT EXISTS (SELECT 1 FROM skill_proposals WHERE name = ${candidate.name}
            AND NOT (status = 'rejected' AND created_at < ${rejectedBefore}))
          RETURNING id`;
      }),
    );
    return inserted.length;
  });

  const propose: SkillProposals["Service"]["propose"] = (threadId) =>
    gate
      .withPermits(1)(pass(threadId))
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A skill proposal pass failed; it runs again on the next trigger.",
            cause,
          ).pipe(Effect.as(0)),
        ),
      );

  /** Marks installed skills a settled run used, so they are not archived as unused. */
  const markUsed = Effect.fn("SkillProposals.markUsed")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const installed = yield* sql<Row>`${select} WHERE status = 'installed'`;
    if (installed.length === 0) return;
    const { messages, turnItems } = yield* projections.getThreadRecords(
      threadId,
      ["messages", "turnItems"],
      {
        messageRoles: ["user"],
        messageRunIds: [runId],
        turnItemRunId: runId,
        turnItemTypes: TOOL_ITEM_TYPES,
      },
    );
    const texts = [
      ...messages.map((message) => message.text),
      ...turnItems.filter(isToolItem).flatMap(toolTexts),
    ];
    const used = installed.filter((skill) => usesSkill(texts, skill.name));
    if (used.length === 0) return;
    // Under the sweep's lock, so a skill is never archived on a use it has not seen.
    yield* changes.withPermits(1)(
      Effect.gen(function* () {
        const at = yield* now;
        for (const skill of used) {
          yield* sql`UPDATE skill_proposals SET last_used_at = ${at}
            WHERE id = ${skill.id} AND status = 'installed'`;
        }
      }),
    );
  });

  const optedIn = decisions.status.pipe(
    Effect.map((status) => watchedProjects(status, "skillProposals")),
  );

  /** Proposes after a settled thread rests, marks skill use, and sweeps unused skills daily. */
  const worker = Effect.fn("SkillProposals.worker")(function* (
    projectIds: ReadonlyArray<ProjectId> | undefined,
  ) {
    const idle = yield* FiberMap.make<ThreadId>();
    yield* Effect.forkScoped(sweep.pipe(Effect.repeat(Schedule.spaced(SWEEP_EVERY))));
    const settled = yield* hub.subscribe({ types: ["thread.run_settled"] });
    yield* settled.pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          if (event.type !== "thread.run_settled" || event.threadId === null) return;
          const threadId = event.threadId;
          // A failed or interrupted run still used the skill.
          yield* markUsed(threadId, event.runId);
          if (event.outcome !== "completed") return;
          if (event.projectId === null) return;
          if (projectIds !== undefined && !projectIds.includes(event.projectId)) return;
          yield* FiberMap.run(
            idle,
            threadId,
            Effect.sleep(IDLE).pipe(Effect.andThen(propose(threadId))),
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Skill proposals could not read a settled turn.", cause),
          ),
        ),
      ),
    );
  }, Effect.scoped);

  // The projects the running worker serves; null while it is stopped.
  let running: string | null = null;
  /** Runs the worker while a project is opted in or a skill CMDeck wrote is installed; inert otherwise. */
  const sync = transitions
    .withPermits(1)(
      Effect.gen(function* () {
        const projectIds = yield* optedIn;
        const wanted =
          projectIds === undefined
            ? "*"
            : projectIds.length === 0 && (yield* installedCount) === 0
              ? null
              : projectIds.toSorted().join(",");
        // A restart would drop the threads waiting out their idle time.
        if (wanted === running) return;
        running = wanted;
        if (wanted === null) yield* FiberHandle.clear(active);
        else yield* FiberHandle.run(active, worker(projectIds));
      }),
    )
    .pipe(
      Effect.catchCause((cause) => Effect.logWarning("Skill proposals could not start.", cause)),
    );

  const setProject: SkillProposals["Service"]["setProject"] = Effect.fn(
    "SkillProposals.setProject",
  )(function* (input) {
    // Off is stored, so it outlasts the default a local decision model turns on.
    yield* decisions.setConsent({
      point: "skillProposals",
      projectId: input.projectId,
      source: input.source ?? "off",
    });
    yield* sync;
  });

  yield* sync;
  // Picking or clearing a local decision model turns the default on or off for every project.
  yield* settingsService.streamChanges.pipe(
    Stream.runForEach(() => sync),
    Effect.forkScoped,
  );
  return SkillProposals.of({
    setProject,
    propose,
    list,
    approve,
    reject,
    reopen,
    archive,
    restore,
    sweep,
  });
});

export const layer = Layer.effect(SkillProposals, make).pipe(Layer.provide(ProjectionStore.layer));
