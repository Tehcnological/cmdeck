// Ported from m3code@6a8f1b0741 packages/contracts/src/localEngines.ts (MIT): engine kinds cut to
// four, no installer or update action, launch settings saved only through `saveConfig`.
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, PositiveInt } from "../baseSchemas.ts";

/** LM Studio, Ollama, llama.cpp and Unsloth Studio on every OS; MLX on Apple silicon only. */
export const LocalEngineKind = Schema.Literals([
  "lm-studio",
  "ollama",
  "llama-cpp",
  "mlx",
  "unsloth-studio",
]);
export type LocalEngineKind = typeof LocalEngineKind.Type;

/** This computer only, or the local network too. Status probes always go to 127.0.0.1. */
export const LocalEngineHost = Schema.Literals(["127.0.0.1", "0.0.0.0"]);
export type LocalEngineHost = typeof LocalEngineHost.Type;

export const LocalEngineKvCacheQuant = Schema.Literals(["f16", "q8_0", "q4_0"]);
export type LocalEngineKvCacheQuant = typeof LocalEngineKvCacheQuant.Type;

/** A model tag, key, repo id or file path; it becomes one CLI argument, so never an option. */
export const LocalEngineModelName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
  Schema.isPattern(/^(?![\s-])[^\p{Cc}]+(?<!\s)$/u),
);

export const LocalEngineLaunchConfig = Schema.Struct({
  port: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))),
  host: Schema.optional(LocalEngineHost),
  /** The model to serve (llama.cpp, MLX) or to load (LM Studio). */
  model: Schema.optional(LocalEngineModelName),
  contextLength: Schema.optional(PositiveInt),
  gpuLayers: Schema.optional(NonNegativeInt),
  kvCacheQuant: Schema.optional(LocalEngineKvCacheQuant),
  parallelSlots: Schema.optional(PositiveInt),
  flashAttention: Schema.optional(Schema.Boolean),
  /** Appended to the launch command as separate arguments, never through a shell. */
  extraArgs: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
  /** Registers the engine as an inference server when it starts; on unless false. */
  autoRegister: Schema.optional(Schema.Boolean),
});
export type LocalEngineLaunchConfig = typeof LocalEngineLaunchConfig.Type;

export const LocalEngineModel = Schema.Struct({
  id: Schema.String,
  sizeBytes: Schema.optional(NonNegativeInt),
  quantization: Schema.optional(Schema.String),
  loaded: Schema.Boolean,
});
export type LocalEngineModel = typeof LocalEngineModel.Type;

export const LocalEngineCapabilities = Schema.Struct({
  pull: Schema.Boolean,
  remove: Schema.Boolean,
  loadUnload: Schema.Boolean,
});
export type LocalEngineCapabilities = typeof LocalEngineCapabilities.Type;

export const LocalEngineStatus = Schema.Struct({
  kind: LocalEngineKind,
  /** False where the engine cannot run, such as MLX off Apple silicon. */
  supported: Schema.Boolean,
  installed: Schema.Boolean,
  binaryPath: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  /** Its OpenAI-compatible API answers on the configured port. */
  running: Schema.Boolean,
  /** A process this server started and still holds. */
  managed: Schema.Boolean,
  pid: Schema.optional(NonNegativeInt),
  baseUrl: Schema.String,
  launchConfig: LocalEngineLaunchConfig,
  capabilities: LocalEngineCapabilities,
  models: Schema.Array(LocalEngineModel),
  /** Models a pull started here is still downloading. */
  pulling: Schema.Array(Schema.String),
  registeredServerId: Schema.optional(Schema.String),
  logs: Schema.Array(Schema.String),
  lastError: Schema.optional(Schema.String),
  /** The port answers, but rejected the registered server's API key or is not a model engine. */
  portIssue: Schema.optional(Schema.Literals(["unauthorized", "otherService"])),
});
export type LocalEngineStatus = typeof LocalEngineStatus.Type;

export const LocalEnginesListInput = Schema.Struct({});
export const LocalEnginesList = Schema.Struct({
  engines: Schema.Array(LocalEngineStatus),
  checkedAt: IsoDateTime,
});
export type LocalEnginesList = typeof LocalEnginesList.Type;

export const LocalEngineControlInput = Schema.Struct({
  kind: LocalEngineKind,
  action: Schema.Literals(["start", "stop", "restart"]),
});
export type LocalEngineControlInput = typeof LocalEngineControlInput.Type;

export const LocalEngineModelInput = Schema.Struct({
  kind: LocalEngineKind,
  action: Schema.Literals(["pull", "remove", "load", "unload"]),
  model: LocalEngineModelName,
});
export type LocalEngineModelInput = typeof LocalEngineModelInput.Type;

export const LocalEngineActionResult = Schema.Struct({
  engine: LocalEngineStatus,
  message: Schema.String,
});
export type LocalEngineActionResult = typeof LocalEngineActionResult.Type;

export const LocalEngineSaveConfigInput = Schema.Struct({
  kind: LocalEngineKind,
  launchConfig: LocalEngineLaunchConfig,
});
export type LocalEngineSaveConfigInput = typeof LocalEngineSaveConfigInput.Type;

export class LocalEngineError extends Schema.TaggedError<LocalEngineError>()("LocalEngineError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
