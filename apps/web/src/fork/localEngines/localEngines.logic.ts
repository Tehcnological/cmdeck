import type {
  LocalEngineHost,
  LocalEngineKind,
  LocalEngineKvCacheQuant,
  LocalEngineLaunchConfig,
  LocalEngineStatus,
} from "@t3tools/contracts/fork";

/** Launch settings as the form edits them: numbers stay text until saved. */
export interface LaunchForm {
  readonly port: string;
  readonly host: LocalEngineHost;
  readonly model: string;
  readonly contextLength: string;
  readonly gpuLayers: string;
  readonly kvCacheQuant: LocalEngineKvCacheQuant | "";
  readonly parallelSlots: string;
  readonly flashAttention: boolean;
  readonly extraArgs: string;
  readonly autoRegister: boolean;
}

/** Which launch fields an engine reads; the others would be ignored, so the form hides them. */
export const LAUNCH_FIELDS: Record<
  LocalEngineKind,
  ReadonlySet<
    "model" | "contextLength" | "gpuLayers" | "kvCacheQuant" | "parallelSlots" | "flashAttention"
  >
> = {
  "lm-studio": new Set(["model", "contextLength"]),
  ollama: new Set(["contextLength", "kvCacheQuant", "parallelSlots", "flashAttention"]),
  "llama-cpp": new Set([
    "model",
    "contextLength",
    "gpuLayers",
    "kvCacheQuant",
    "parallelSlots",
    "flashAttention",
  ]),
  mlx: new Set(["model", "kvCacheQuant"]),
  "unsloth-studio": new Set(),
};

const text = (value: number | undefined) => (value === undefined ? "" : String(value));

export function formFromConfig(config: LocalEngineLaunchConfig): LaunchForm {
  return {
    port: text(config.port),
    host: config.host ?? "127.0.0.1",
    model: config.model ?? "",
    contextLength: text(config.contextLength),
    gpuLayers: text(config.gpuLayers),
    kvCacheQuant: config.kvCacheQuant ?? "",
    parallelSlots: text(config.parallelSlots),
    flashAttention: config.flashAttention ?? false,
    extraArgs: config.extraArgs ?? "",
    autoRegister: config.autoRegister ?? true,
  };
}

/** The field whose text is not a whole number in range, or the config to save. */
export function configFromForm(
  form: LaunchForm,
):
  | { readonly config: LocalEngineLaunchConfig }
  | { readonly invalid: "port" | "contextLength" | "gpuLayers" | "parallelSlots" } {
  const config: { -readonly [K in keyof LocalEngineLaunchConfig]: LocalEngineLaunchConfig[K] } = {
    host: form.host,
  };
  const numbers = [
    ["port", 1, 65535],
    ["contextLength", 1, Number.MAX_SAFE_INTEGER],
    ["gpuLayers", 0, Number.MAX_SAFE_INTEGER],
    ["parallelSlots", 1, Number.MAX_SAFE_INTEGER],
  ] as const;
  for (const [key, min, max] of numbers) {
    const raw = form[key].trim();
    if (raw === "") continue;
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || value < min || value > max) return { invalid: key };
    config[key] = value;
  }
  const model = form.model.trim();
  if (model !== "") config.model = model;
  if (form.kvCacheQuant !== "") config.kvCacheQuant = form.kvCacheQuant;
  if (form.flashAttention) config.flashAttention = true;
  const extraArgs = form.extraArgs.trim();
  if (extraArgs !== "") config.extraArgs = extraArgs;
  if (!form.autoRegister) config.autoRegister = false;
  return { config };
}

export type EngineState = "unavailable" | "notInstalled" | "starting" | "running" | "stopped";

export function engineState(engine: LocalEngineStatus): EngineState {
  if (!engine.supported) return "unavailable";
  if (engine.running) return "running";
  // CMDeck holds the process but its API does not answer yet, e.g. while it loads a model.
  if (engine.managed) return "starting";
  return engine.installed ? "stopped" : "notInstalled";
}

/**
 * How often the open panel re-reads the engines: fast while a download or startup runs, slower
 * while CMDeck holds a process that may exit on its own, and not at all otherwise.
 */
export function refreshIntervalMs(engines: ReadonlyArray<LocalEngineStatus>): number | null {
  if (engines.some((engine) => engine.pulling.length > 0 || engineState(engine) === "starting")) {
    return 3000;
  }
  return engines.some((engine) => engine.managed) ? 15_000 : null;
}

/** Product names stay English in every language. */
export const ENGINE_NAMES: Record<LocalEngineKind, string> = {
  "lm-studio": "LM Studio",
  ollama: "Ollama",
  "llama-cpp": "llama.cpp",
  mlx: "MLX",
  "unsloth-studio": "Unsloth Studio",
};

export const INSTALL_LINKS: Record<LocalEngineKind, string> = {
  "lm-studio": "https://lmstudio.ai/docs/cli",
  ollama: "https://ollama.com/download",
  "llama-cpp": "https://github.com/ggml-org/llama.cpp",
  mlx: "https://github.com/ml-explore/mlx-lm",
  "unsloth-studio": "https://github.com/unslothai/unsloth#unsloth-studio-web-ui",
};

export function formatBytes(bytes: number | undefined): string | null {
  if (bytes === undefined) return null;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/**
 * Whether the card offers to add a running engine as an inference server, e.g. an Ollama started
 * outside CMDeck. `start` on a running engine only registers it, and it skips that when the user
 * turned auto-register off.
 */
export function offerRegister(engine: LocalEngineStatus): boolean {
  return (
    engine.running &&
    engine.installed &&
    engine.registeredServerId === undefined &&
    engine.portIssue === undefined &&
    engine.launchConfig.autoRegister !== false &&
    engine.kind !== "unsloth-studio"
  );
}

/**
 * Whether the card's one action is "Add with its key": Unsloth Studio answers, but its models need
 * a key the user creates in Studio, so CMDeck cannot register it on its own.
 */
export function offerAddWithKey(engine: LocalEngineStatus): boolean {
  return (
    engine.kind === "unsloth-studio" && engine.running && engine.registeredServerId === undefined
  );
}

/**
 * Whether "Use a local model" offers to start LM Studio: its `lms` CLI is here and its port does
 * not answer. Other engines are left out: Ollama runs as its own app or service, and llama.cpp
 * and MLX need a model chosen first.
 */
export function offerLmStudioStart(engines: ReadonlyArray<LocalEngineStatus> | undefined): boolean {
  const lmStudio = engines?.find((engine) => engine.kind === "lm-studio");
  return (
    lmStudio !== undefined &&
    lmStudio.supported &&
    lmStudio.installed &&
    !lmStudio.running &&
    lmStudio.portIssue === undefined
  );
}
