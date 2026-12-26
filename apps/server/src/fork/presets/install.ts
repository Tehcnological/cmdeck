// oxlint-disable effecttsgo/node-builtin-import -- a plain synchronous sha256 of text; no Digest service here.
import * as NodeCrypto from "node:crypto";

import {
  type WorkflowPresetReview,
  type WorkflowPresetState,
  type WorkflowPresetStatus,
  WorkflowTrustError,
} from "@t3tools/contracts/fork";
import { createTwoFilesPatch } from "diff";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as SqlClient from "effect/sql/SqlClient";

import type { WorkflowDefinitions } from "../../workflows/WorkflowRuntime.ts";
import type { WorkflowTrust } from "../workflowTrust/WorkflowTrust.ts";
import { PRESETS, type WorkflowPreset } from "./manifest.ts";

/** Where replaced preset files are copied, inside the workflows folder. Not a definition file, so it never loads. */
export const BACKUP_FOLDER = "preset-backups";

export const sha256 = (source: string) =>
  NodeCrypto.createHash("sha256").update(source).digest("hex");

/** How the installed text `source` relates to `bundled`, given the hash CMDeck last wrote there. */
export const presetState = (
  source: string | undefined,
  bundled: string,
  installed: string | null | undefined,
): WorkflowPresetState =>
  source === undefined
    ? "missing"
    : source === bundled
      ? "current"
      : installed == null
        ? "unknown"
        : sha256(source) === installed
          ? "outdated"
          : "modified";

const fail = (reason: string) => Effect.fail(new WorkflowTrustError({ reason }));

export interface WorkflowPresetsDeps {
  readonly trust: WorkflowTrust["Service"];
  readonly definitions: WorkflowDefinitions["Service"];
  readonly sql: SqlClient.SqlClient;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}

/**
 * Installing bundled presets and updating installed ones. An update only ever follows a person's
 * review of its diff: none of this is an agent tool.
 */
export const makeWorkflowPresets = (
  { trust, definitions, sql, fileSystem, path }: WorkflowPresetsDeps,
  presets: ReadonlyArray<WorkflowPreset> = PRESETS,
) => {
  const find = (id: string) => {
    const preset = presets.find((candidate) => candidate.id === id);
    return preset === undefined ? fail(`There is no preset named ${id}.`) : Effect.succeed(preset);
  };

  const folderOf = Effect.gen(function* () {
    const folder = yield* definitions.read;
    if (folder.single) {
      return yield* fail(
        "This server reads its workflows from one file, so a preset cannot be added.",
      );
    }
    return folder;
  });

  const recordOf = (file: string) =>
    sql<{
      readonly installed_sha256: string | null;
      readonly kept_sha256: string | null;
    }>`SELECT installed_sha256, kept_sha256 FROM workflow_presets WHERE path = ${file}`.pipe(
      Effect.map((rows) => rows[0]),
      Effect.orDie,
    );

  /** Records that CMDeck wrote `source` at `file`, which also forgets an earlier "Keep mine". */
  const recordInstalled = (file: string, source: string) =>
    sql`INSERT INTO workflow_presets (path, installed_sha256, kept_sha256)
      VALUES (${file}, ${sha256(source)}, NULL)
      ON CONFLICT (path) DO UPDATE SET installed_sha256 = excluded.installed_sha256,
        kept_sha256 = NULL`.pipe(Effect.asVoid, Effect.orDie);

  /** The installed file for `preset`, when it is there and not already this version. */
  const installedFile = Effect.fn("WorkflowPresets.installedFile")(function* (
    preset: WorkflowPreset,
  ) {
    const folder = yield* folderOf;
    const existing = folder.files.find((file) => file.name === preset.name);
    if (existing === undefined) return yield* fail(`${preset.name} is not installed.`);
    if (existing.source === preset.source) {
      return yield* fail(`${preset.name} is already this version.`);
    }
    return {
      directory: folder.directory,
      file: path.join(folder.directory, preset.name),
      source: existing.source,
    };
  });

  /** Copies a preset into the workflows folder with its bytes approved, through the editor's save. */
  const install = Effect.fn("WorkflowPresets.install")(function* (id: string) {
    const preset = yield* find(id);
    const folder = yield* folderOf;
    const existing = folder.files.find((file) => file.name === preset.name);
    if (existing !== undefined && existing.source !== preset.source) {
      return yield* fail(
        `${preset.name} already exists and differs from this version. Review the update in Workflows, or rename it first.`,
      );
    }
    // Approved before it is written, so the reload that follows the write loads it.
    yield* trust.record(folder.directory, preset.name, preset.source, "preset");
    const result =
      existing !== undefined
        ? { changed: false, problems: [] }
        : yield* definitions.save(preset.name, preset.source);
    if (existing !== undefined || result.changed) {
      yield* recordInstalled(path.join(folder.directory, preset.name), preset.source);
    }
    return result;
  });

  /** The diff from the installed file to the bundled one, and the installed bytes' hash to update from. */
  const review = Effect.fn("WorkflowPresets.review")(function* (id: string) {
    const preset = yield* find(id);
    const installed = yield* installedFile(preset);
    const entry: WorkflowPresetReview = {
      id: preset.id,
      name: preset.name,
      sha256: sha256(installed.source),
      patch: createTwoFilesPatch(
        `installed/${preset.name}`,
        `bundled/${preset.name}`,
        installed.source,
        preset.source,
      ),
    };
    return entry;
  });

  /**
   * Each bundled preset against the workflows folder (none when presets cannot be added), and the
   * diff for the preset named `reviewing`.
   */
  const status = Effect.fn("WorkflowPresets.status")(function* (reviewing?: string) {
    const folder = yield* definitions.read;
    const list = folder.single
      ? []
      : yield* Effect.forEach(
          presets,
          Effect.fnUntraced(function* (preset) {
            const file = path.join(folder.directory, preset.name);
            const source = folder.files.find((entry) => entry.name === preset.name)?.source;
            const record = source === undefined ? undefined : yield* recordOf(file);
            const state = presetState(source, preset.source, record?.installed_sha256);
            // A file that matches this version is CMDeck's, so a later version can tell it was not edited.
            if (state === "current" && record?.installed_sha256 !== sha256(preset.source)) {
              yield* recordInstalled(file, preset.source);
            }
            const entry: WorkflowPresetStatus = {
              id: preset.id,
              name: preset.name,
              title: preset.title,
              state,
              kept: record?.kept_sha256 === sha256(preset.source),
            };
            return entry;
          }),
        );
    if (reviewing === undefined) return { presets: list };
    return { presets: list, review: yield* review(reviewing) };
  });

  /**
   * Acts on the installed file only while it still hashes to `expected`, what the person reviewed.
   * "update" copies it to the backup folder, then writes the bundled version. "keep" stops offering
   * this bundled version until it changes again.
   */
  const update = Effect.fn("WorkflowPresets.update")(function* (
    id: string,
    expected: string,
    choice: "update" | "keep",
  ) {
    const preset = yield* find(id);
    const installed = yield* installedFile(preset);
    if (sha256(installed.source) !== expected) {
      return yield* fail(`${preset.name} changed after it was shown. Review it again.`);
    }
    if (choice === "keep") {
      yield* sql`INSERT INTO workflow_presets (path, installed_sha256, kept_sha256)
        VALUES (${installed.file}, NULL, ${sha256(preset.source)})
        ON CONFLICT (path) DO UPDATE SET kept_sha256 = excluded.kept_sha256`.pipe(Effect.orDie);
      return { problems: [] };
    }
    const folder = path.join(installed.directory, BACKUP_FOLDER);
    const stamp = DateTime.formatIso(yield* DateTime.now).replace(/[:.]/g, "-");
    const extension = path.extname(preset.name);
    const backup = path.join(
      folder,
      `${path.basename(preset.name, extension)}.${stamp}${extension}`,
    );
    yield* fileSystem.makeDirectory(folder, { recursive: true }).pipe(
      Effect.andThen(fileSystem.writeFileString(backup, installed.source)),
      Effect.catchTags({
        PlatformError: (error) =>
          fail(`Could not back up ${preset.name}, so it was not replaced: ${error.message}`),
      }),
    );
    // Not approved ahead as an install is: a refused save would leave the old bytes unapproved.
    // The save approves what it writes, and only over the reviewed text it was backed up from.
    const result = yield* definitions.save(preset.name, preset.source, installed.source);
    if (!result.changed) {
      yield* Effect.ignore(fileSystem.remove(backup));
      return yield* fail(
        [`${preset.name} was not updated.`, ...result.problems.map((p) => p.message)].join(" "),
      );
    }
    yield* recordInstalled(installed.file, preset.source);
    return { backup, problems: result.problems };
  });

  return { install, status, update };
};
