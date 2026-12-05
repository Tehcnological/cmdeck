// Ported from m3code@6a8f1b0741 apps/server/src/inference/LocalEngineAdapters.ts (MIT). Changes:
// five engines (Unsloth Studio added), no install or update commands, LM Studio binds its host, Windows paths in extra
// arguments keep their backslashes, and model lists come from each engine's local HTTP API.
import type {
  LocalEngineCapabilities,
  LocalEngineKind,
  LocalEngineLaunchConfig,
  LocalEngineModel,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { isUnslothStudioHealth } from "../../inference/InferenceServerRegistry.ts";

export interface LaunchSpec {
  readonly args: ReadonlyArray<string>;
  readonly env?: Readonly<Record<string, string>>;
}

export interface EngineAdapter {
  readonly kind: LocalEngineKind;
  readonly displayName: string;
  readonly defaultPort: number;
  readonly binary: string;
  /** Install folders searched after PATH, which a server started before the install lacks. */
  readonly installDirs: (
    home: string,
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform,
  ) => string[];
  /** Absent where printing a version is slow (MLX starts Python). */
  readonly versionArgs?: ReadonlyArray<string>;
  readonly capabilities: LocalEngineCapabilities;
  /**
   * A GET only this engine answers this way, so another engine on its port is not taken for it.
   * MLX has none; it is whatever none of the others claims.
   */
  readonly identity?: {
    readonly path: string;
    readonly matches: (body: string) => boolean;
    /** Answers without a key, so it is asked first and a keyless 401 is still known as this engine. */
    readonly anonymous?: boolean;
  };
  readonly supported: (platform: NodeJS.Platform, arch: string) => boolean;
  /**
   * `server`: the command is the long-lived server this process holds. `cli`: the command asks a
   * daemon the engine runs itself to serve, and returns (LM Studio).
   */
  readonly start: "server" | "cli";
  readonly buildStart: (config: LocalEngineLaunchConfig) => LaunchSpec;
  /** Its API needs a key the user creates in the engine's own app, so CMDeck never registers it itself. */
  readonly keyed?: boolean;
  /** Run before CMDeck kills a server it holds, so the engine stops the processes it started too. */
  readonly stopArgs?: ReadonlyArray<string>;
}

/**
 * Splits `extraArgs` into arguments without a shell. Quotes group words; a backslash escapes only a
 * quote, a backslash or a space, so `C:\models\a.gguf` stays a path.
 */
export function parseExtraArgs(raw: string | undefined): ReadonlyArray<string> {
  if (!raw || raw.trim().length === 0) return [];
  const args: string[] = [];
  let current = "";
  let started = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (ch === "\\" && quote !== "'" && next !== undefined && /["'\\\s]/.test(next)) {
      current += next;
      started = true;
      i++;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started) args.push(current);
      current = "";
      started = false;
      continue;
    }
    current += ch;
    started = true;
  }
  if (started) args.push(current);
  return args;
}

/** Values of credential options (`--api-key x`, `--token=x`), which logs must not show. */
export function secretArgValues(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const secret = /^--?[\w-]*(?:key|token|secret|password)[\w-]*$/i;
  return args.flatMap((arg, i) => {
    const [name, inline] = arg.split(/=(.*)/s, 2);
    if (inline !== undefined && secret.test(name!)) return inline.length > 0 ? [inline] : [];
    const next = args[i + 1];
    return secret.test(arg) && next !== undefined ? [next] : [];
  });
}

const engineHost = (config: LocalEngineLaunchConfig) => config.host ?? "127.0.0.1";

export const enginePort = (
  adapter: Pick<EngineAdapter, "defaultPort">,
  config: LocalEngineLaunchConfig,
) => config.port ?? adapter.defaultPort;

/** Always loopback: a wildcard bind is reached locally at 127.0.0.1, and nothing else is probed. */
export const engineBaseUrl = (
  adapter: Pick<EngineAdapter, "defaultPort">,
  config: LocalEngineLaunchConfig,
) => `http://127.0.0.1:${enginePort(adapter, config)}/v1`;

const stripAnsi = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, "");
const decodeVersionJson = Schema.decodeOption(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);

/** A version from `--version` style output: JSON `{version}`, a semver, or `version: <build>`. */
export function parseVersionOutput(output: string): string | undefined {
  const text = stripAnsi(output).trim();
  if (text.length === 0) return undefined;
  const json = decodeVersionJson(text);
  // `lms version --json` reports the CLI's commit hash, which is no version a person can use.
  if (Option.isSome(json)) {
    const version = json.value.version.trim();
    return /^[0-9a-f]{7,40}$/i.test(version) ? undefined : version.slice(0, 64);
  }
  const semver = text.match(/\bv?(\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9._-]+)?)\b/);
  if (semver?.[1]) return semver[1];
  const build = text.match(/version:\s*([^\s(]+)/i);
  return build?.[1];
}

const decodeOllamaModels = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      models: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          size: Schema.optional(Schema.Number),
          details: Schema.optional(
            Schema.Struct({ quantization_level: Schema.optional(Schema.String) }),
          ),
        }),
      ),
    }),
  ),
);

/** Ollama's `/api/tags` (downloaded) and `/api/ps` (loaded) bodies. */
export function parseOllamaModels(
  tags: string | undefined,
  ps: string | undefined,
): ReadonlyArray<LocalEngineModel> {
  const decode = (body: string | undefined) =>
    body === undefined
      ? []
      : Option.match(decodeOllamaModels(body), {
          onNone: () => [],
          onSome: (value) => value.models,
        });
  const loaded = new Set(decode(ps).map((model) => model.name));
  return decode(tags).map((model) => ({
    id: model.name,
    ...(model.size !== undefined && model.size >= 0 ? { sizeBytes: Math.round(model.size) } : {}),
    ...(model.details?.quantization_level
      ? { quantization: model.details.quantization_level }
      : {}),
    loaded: loaded.has(model.name),
  }));
}

const decodeLmStudioModels = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          type: Schema.optional(Schema.String),
          quantization: Schema.optional(Schema.String),
          state: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
);

/** LM Studio's `/api/v0/models`: every downloaded model with its load state; embeddings left out. */
export function parseLmStudioModels(body: string): ReadonlyArray<LocalEngineModel> | undefined {
  return Option.getOrUndefined(
    Option.map(decodeLmStudioModels(body), (value) =>
      value.data
        .filter((model) => model.type !== "embeddings")
        .map((model) => ({
          id: model.id,
          ...(model.quantization ? { quantization: model.quantization } : {}),
          loaded: model.state === "loaded",
        })),
    ),
  );
}

const decodeStudioModels = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          task: Schema.optional(Schema.NullOr(Schema.String)),
          quant: Schema.optional(Schema.NullOr(Schema.String)),
          loaded: Schema.optional(Schema.NullOr(Schema.Boolean)),
        }),
      ),
    }),
  ),
);

/** Unsloth Studio's `/v1/models`: every downloaded model with `loaded`; speech and image ones carry a `task`. */
export function parseStudioModels(body: string): ReadonlyArray<LocalEngineModel> | undefined {
  return Option.getOrUndefined(
    Option.map(decodeStudioModels(body), (value) =>
      value.data
        .filter((model) => model.task == null)
        .map((model) => ({
          id: model.id,
          ...(model.quant ? { quantization: model.quant } : {}),
          loaded: model.loaded === true,
        })),
    ),
  );
}

/** Where Studio's installers put it: UNSLOTH_STUDIO_HOME, STUDIO_HOME, UNSLOTH_HOME/studio, ~/.unsloth/studio. */
const studioHome = (home: string, env: NodeJS.ProcessEnv) =>
  env.UNSLOTH_STUDIO_HOME?.trim() ||
  env.STUDIO_HOME?.trim() ||
  (env.UNSLOTH_HOME?.trim() ? `${env.UNSLOTH_HOME.trim()}/studio` : `${home}/.unsloth/studio`);

const decodeLlamaCppProps = Schema.decodeOption(
  Schema.fromJsonString(Schema.Struct({ default_generation_settings: Schema.Struct({}) })),
);

const everywhere = () => true;
const noModelActions = { pull: false, remove: false, loadUnload: false };

export const ADAPTERS: ReadonlyArray<EngineAdapter> = [
  {
    kind: "lm-studio",
    displayName: "LM Studio",
    defaultPort: 1234,
    binary: "lms",
    installDirs: (home) => [`${home}/.lmstudio/bin`],
    versionArgs: ["version", "--json"],
    capabilities: { pull: true, remove: false, loadUnload: true },
    identity: {
      path: "/api/v0/models",
      matches: (body) => parseLmStudioModels(body) !== undefined,
    },
    supported: everywhere,
    start: "cli",
    buildStart: (config) => ({
      args: [
        "server",
        "start",
        "--port",
        String(enginePort({ defaultPort: 1234 }, config)),
        "--bind",
        engineHost(config),
        ...parseExtraArgs(config.extraArgs),
      ],
    }),
  },
  {
    kind: "ollama",
    displayName: "Ollama",
    defaultPort: 11434,
    binary: "ollama",
    installDirs: (home, env, platform) =>
      platform === "win32"
        ? [`${env.LOCALAPPDATA ?? `${home}/AppData/Local`}/Programs/Ollama`]
        : ["/Applications/Ollama.app/Contents/Resources", "/opt/homebrew/bin", "/usr/local/bin"],
    versionArgs: ["--version"],
    capabilities: { pull: true, remove: true, loadUnload: true },
    identity: { path: "/api/version", matches: (body) => Option.isSome(decodeVersionJson(body)) },
    supported: everywhere,
    start: "server",
    buildStart: (config) => {
      const env: Record<string, string> = {
        OLLAMA_HOST: `${engineHost(config)}:${enginePort({ defaultPort: 11434 }, config)}`,
      };
      if (config.contextLength) env.OLLAMA_CONTEXT_LENGTH = String(config.contextLength);
      if (config.parallelSlots) env.OLLAMA_NUM_PARALLEL = String(config.parallelSlots);
      if (config.flashAttention !== undefined) {
        env.OLLAMA_FLASH_ATTENTION = config.flashAttention ? "1" : "0";
      }
      if (config.kvCacheQuant) env.OLLAMA_KV_CACHE_TYPE = config.kvCacheQuant;
      return { args: ["serve", ...parseExtraArgs(config.extraArgs)], env };
    },
  },
  {
    kind: "llama-cpp",
    displayName: "llama.cpp",
    defaultPort: 8080,
    binary: "llama-server",
    installDirs: () => ["/opt/homebrew/bin", "/usr/local/bin"],
    versionArgs: ["--version"],
    capabilities: noModelActions,
    // Router mode answers /props with these settings too.
    identity: { path: "/props", matches: (body) => Option.isSome(decodeLlamaCppProps(body)) },
    supported: everywhere,
    start: "server",
    buildStart: (config) => {
      const args = [
        "--host",
        engineHost(config),
        "--port",
        String(enginePort({ defaultPort: 8080 }, config)),
      ];
      if (config.model) {
        // `owner/repo` downloads from Hugging Face (-hf); anything else is a local GGUF file.
        const m = config.model;
        const repo = /^[\w.-]+\/[\w.-]+(?::[\w.-]+)?$/.test(m) && !m.endsWith(".gguf");
        args.push(repo ? "-hf" : "-m", m);
      }
      if (config.contextLength) args.push("-c", String(config.contextLength));
      if (config.gpuLayers !== undefined) args.push("-ngl", String(config.gpuLayers));
      if (config.parallelSlots) args.push("--parallel", String(config.parallelSlots));
      if (config.flashAttention) args.push("-fa", "on");
      if (config.kvCacheQuant) args.push("-ctk", config.kvCacheQuant, "-ctv", config.kvCacheQuant);
      return { args: [...args, ...parseExtraArgs(config.extraArgs)] };
    },
  },
  {
    kind: "mlx",
    displayName: "MLX",
    defaultPort: 8081,
    binary: "mlx_lm.server",
    installDirs: (home) => [`${home}/.local/bin`, "/opt/homebrew/bin", "/usr/local/bin"],
    capabilities: noModelActions,
    supported: (platform, arch) => platform === "darwin" && arch === "arm64",
    start: "server",
    buildStart: (config) => {
      const args = [
        "--host",
        engineHost(config),
        "--port",
        String(enginePort({ defaultPort: 8081 }, config)),
      ];
      if (config.model) args.push("--model", config.model);
      if (config.kvCacheQuant === "q8_0") args.push("--kv-bits", "8");
      if (config.kvCacheQuant === "q4_0") args.push("--kv-bits", "4");
      return { args: [...args, ...parseExtraArgs(config.extraArgs)] };
    },
  },
  {
    // `unsloth studio -H <host> -p <port>` serves in the foreground; `unsloth studio stop` stops it
    // and its llama-server (unslothai/unsloth unsloth_cli/commands/studio.py).
    kind: "unsloth-studio",
    displayName: "Unsloth Studio",
    defaultPort: 8888,
    binary: "unsloth",
    installDirs: (home, env, platform) => {
      const studio = studioHome(home, env);
      return platform === "win32"
        ? [`${studio}/bin`, `${studio}/unsloth_studio/Scripts`]
        : [`${home}/.local/bin`, `${studio}/unsloth_studio/bin`];
    },
    capabilities: { pull: false, remove: false, loadUnload: true },
    identity: { path: "/api/health", matches: isUnslothStudioHealth, anonymous: true },
    supported: everywhere,
    start: "server",
    keyed: true,
    stopArgs: ["studio", "stop"],
    buildStart: (config) => ({
      args: [
        "studio",
        "--host",
        engineHost(config),
        "--port",
        String(enginePort({ defaultPort: 8888 }, config)),
        ...parseExtraArgs(config.extraArgs),
      ],
    }),
  },
];

export const adapterFor = (kind: LocalEngineKind) =>
  ADAPTERS.find((adapter) => adapter.kind === kind)!;
