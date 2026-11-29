import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../../persistence/Sqlite.ts";
import type { WorkflowDefinitions } from "../../workflows/WorkflowRuntime.ts";
import type { WorkflowTrust } from "../workflowTrust/WorkflowTrust.ts";
import { makeWorkflowPresets } from "./install.ts";
import type { WorkflowPreset } from "./manifest.ts";
import { ensureWorkflowPresetsSchema } from "./schema.ts";

/** Presets over `definitions` with their own in-memory record, for as long as the calling scope. */
export const make = Effect.fn("WorkflowPresetsTestkit.make")(function* (
  trust: WorkflowTrust["Service"],
  definitions: WorkflowDefinitions["Service"],
  presets?: ReadonlyArray<WorkflowPreset>,
) {
  const sql = Context.get(yield* Layer.build(Sqlite.layerMemory), SqlClient.SqlClient);
  yield* ensureWorkflowPresetsSchema().pipe(Effect.provideService(SqlClient.SqlClient, sql));
  const deps = {
    trust,
    definitions,
    sql,
    fileSystem: yield* FileSystem.FileSystem,
    path: yield* Path.Path,
  };
  return { sql, presets: makeWorkflowPresets(deps, presets) };
});
