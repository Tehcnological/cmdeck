// Cases ported from m3code@6a8f1b0741 apps/server/src/inference/LocalEngineAdapters.test.ts (MIT).
import { describe, expect, it } from "@effect/vitest";
import { LocalEngineLaunchConfig, LocalEngineModelInput } from "@t3tools/contracts/fork";
import * as Schema from "effect/Schema";

import {
  ADAPTERS,
  adapterFor,
  engineBaseUrl,
  parseExtraArgs,
  parseLmStudioModels,
  parseOllamaModels,
  parseStudioModels,
  parseVersionOutput,
  secretArgValues,
} from "./adapters.ts";

describe("local engine adapters", () => {
  it("manages only LM Studio, Ollama, llama.cpp, MLX and Unsloth Studio, MLX on Apple silicon alone", () => {
    expect(ADAPTERS.map((adapter) => adapter.kind)).toEqual([
      "lm-studio",
      "ollama",
      "llama-cpp",
      "mlx",
      "unsloth-studio",
    ]);
    const mlx = adapterFor("mlx");
    expect(mlx.supported("darwin", "arm64")).toBe(true);
    expect(mlx.supported("darwin", "x64")).toBe(false);
    expect(mlx.supported("win32", "x64")).toBe(false);
    expect(adapterFor("lm-studio").supported("win32", "x64")).toBe(true);
  });

  it("starts Unsloth Studio with its CLI and looks for it where its installers put it", () => {
    const studio = adapterFor("unsloth-studio");
    // A LAN bind is never passed: headless, Studio would skip its admin-password prompt.
    expect(studio.buildStart({ host: "0.0.0.0", port: 8890, extraArgs: "--silent" }).args).toEqual([
      "studio",
      "--host",
      "127.0.0.1",
      "--port",
      "8890",
      "--silent",
    ]);
    expect(studio.installDirs("C:/Users/u", {}, "win32")).toEqual([
      "C:/Users/u/.unsloth/studio/bin",
      "C:/Users/u/.unsloth/studio/unsloth_studio/Scripts",
    ]);
    expect(studio.installDirs("/home/u", {}, "linux")).toEqual([
      "/home/u/.local/bin",
      "/home/u/.unsloth/studio/unsloth_studio/bin",
    ]);
    expect(studio.installDirs("/home/u", { UNSLOTH_HOME: "/data/unsloth" }, "darwin")).toEqual([
      "/home/u/.local/bin",
      "/data/unsloth/studio/unsloth_studio/bin",
    ]);
  });

  it("splits extra arguments without a shell and keeps Windows paths", () => {
    expect(parseExtraArgs(undefined)).toEqual([]);
    expect(parseExtraArgs("   ")).toEqual([]);
    expect(parseExtraArgs("--cache-reuse 256 --chat-template \"chatml v2\" -k 'a b'")).toEqual([
      "--cache-reuse",
      "256",
      "--chat-template",
      "chatml v2",
      "-k",
      "a b",
    ]);
    expect(parseExtraArgs('--lora C:\\models\\a.gguf --x "" a\\ b')).toEqual([
      "--lora",
      "C:\\models\\a.gguf",
      "--x",
      "",
      "a b",
    ]);
    // Shell syntax is just text: it reaches the engine as arguments, never a shell.
    expect(parseExtraArgs("; rm -rf ~ && $(whoami)")).toEqual([
      ";",
      "rm",
      "-rf",
      "~",
      "&&",
      "$(whoami)",
    ]);
  });

  it("finds credential values in launch arguments, separate or after =", () => {
    expect(
      secretArgValues([
        "--api-key",
        "abc123",
        "--port",
        "80",
        "--hf-token=xyz",
        "--api-key-file",
        "/k",
      ]),
    ).toEqual(["abc123", "xyz", "/k"]);
    expect(secretArgValues(["--jinja", "-m", "model.gguf"])).toEqual([]);
  });

  it("reads versions from banners, build tags and LM Studio's JSON", () => {
    expect(parseVersionOutput("ollama version is 0.6.2\n")).toBe("0.6.2");
    expect(
      parseVersionOutput(
        "Warning: could not connect to a running Ollama instance\nWarning: client version is 0.9.1",
      ),
    ).toBe("0.9.1");
    expect(parseVersionOutput("version: 5123 (abc1234)\nbuilt with clang")).toBe("5123");
    // `lms version --json` names the CLI's commit, not LM Studio's version: shown as none.
    expect(parseVersionOutput('{"version":"138dcff"}')).toBeUndefined();
    expect(parseVersionOutput('{"version":"0.3.15"}')).toBe("0.3.15");
    expect(parseVersionOutput("\u001b[38;5;166m 1.2.3\u001b[0m")).toBe("1.2.3");
    expect(parseVersionOutput("   \n")).toBeUndefined();
  });

  it("builds llama.cpp arguments for a Hugging Face repo and a local GGUF file", () => {
    const llama = adapterFor("llama-cpp");
    expect(
      llama.buildStart({
        host: "127.0.0.1",
        port: 8088,
        model: "bartowski/Qwen3-32B-GGUF",
        contextLength: 65536,
        gpuLayers: 999,
        kvCacheQuant: "q8_0",
        parallelSlots: 4,
        flashAttention: true,
        extraArgs: "--jinja",
      }).args,
    ).toEqual([
      "--host",
      "127.0.0.1",
      "--port",
      "8088",
      "-hf",
      "bartowski/Qwen3-32B-GGUF",
      "-c",
      "65536",
      "-ngl",
      "999",
      "--parallel",
      "4",
      "-fa",
      "on",
      "-ctk",
      "q8_0",
      "-ctv",
      "q8_0",
      "--jinja",
    ]);
    expect(llama.buildStart({ model: "C:\\models\\qwen3.gguf" }).args).toEqual([
      "--host",
      "127.0.0.1",
      "--port",
      "8080",
      "-m",
      "C:\\models\\qwen3.gguf",
    ]);
  });

  it("builds Ollama's environment, MLX flags and LM Studio's server command", () => {
    const ollama = adapterFor("ollama");
    const spec = ollama.buildStart({
      host: "0.0.0.0",
      port: 11435,
      contextLength: 32768,
      parallelSlots: 2,
      flashAttention: true,
      kvCacheQuant: "q8_0",
    });
    expect(spec.args).toEqual(["serve"]);
    expect(spec.env).toEqual({
      OLLAMA_HOST: "0.0.0.0:11435",
      OLLAMA_CONTEXT_LENGTH: "32768",
      OLLAMA_NUM_PARALLEL: "2",
      OLLAMA_FLASH_ATTENTION: "1",
      OLLAMA_KV_CACHE_TYPE: "q8_0",
    });
    // A wildcard bind is still probed and registered on loopback.
    expect(engineBaseUrl(ollama, { host: "0.0.0.0", port: 11435 })).toBe(
      "http://127.0.0.1:11435/v1",
    );
    expect(
      adapterFor("mlx").buildStart({
        model: "mlx-community/Qwen3-32B-4bit",
        kvCacheQuant: "q4_0",
      }).args,
    ).toEqual([
      "--host",
      "127.0.0.1",
      "--port",
      "8081",
      "--model",
      "mlx-community/Qwen3-32B-4bit",
      "--kv-bits",
      "4",
    ]);
    expect(adapterFor("lm-studio").buildStart({ port: 4321, extraArgs: "--cors" }).args).toEqual([
      "server",
      "start",
      "--port",
      "4321",
      "--bind",
      "127.0.0.1",
      "--cors",
    ]);
  });

  it("reads Ollama's and LM Studio's model lists", () => {
    const tags = JSON.stringify({
      models: [
        { name: "qwen3:32b", size: 19_800_000_000, details: { quantization_level: "Q4_K_M" } },
        { name: "nomic-embed-text:latest", size: 274_000_000 },
      ],
    });
    const ps = JSON.stringify({ models: [{ name: "qwen3:32b" }] });
    expect(parseOllamaModels(tags, ps)).toEqual([
      { id: "qwen3:32b", sizeBytes: 19_800_000_000, quantization: "Q4_K_M", loaded: true },
      { id: "nomic-embed-text:latest", sizeBytes: 274_000_000, loaded: false },
    ]);
    expect(parseOllamaModels("not json", undefined)).toEqual([]);

    const lmStudio = JSON.stringify({
      object: "list",
      data: [
        { id: "qwen/qwen3-8b", type: "llm", quantization: "Q4_K_M", state: "loaded" },
        { id: "google/gemma-3-4b", type: "vlm", state: "not-loaded" },
        { id: "text-embedding-nomic", type: "embeddings", state: "not-loaded" },
      ],
    });
    expect(parseLmStudioModels(lmStudio)).toEqual([
      { id: "qwen/qwen3-8b", quantization: "Q4_K_M", loaded: true },
      { id: "google/gemma-3-4b", loaded: false },
    ]);
    expect(parseLmStudioModels("{}")).toBeUndefined();
  });

  it("reads Unsloth Studio's chat models with their load state, leaving out task models", () => {
    // Row shapes from studio/backend/routes/inference.py `GET /v1/models`.
    const catalog = JSON.stringify({
      object: "list",
      data: [
        { id: "unsloth/gemma-3-27b-it-GGUF", quant: "Q4_K_M", loaded: true, task: null },
        { id: "unsloth/Qwen3-8B-GGUF", loaded: false },
        { id: "unsloth/orpheus-3b-0.1-ft-GGUF", task: "text-to-speech", loaded: false },
      ],
    });
    expect(parseStudioModels(catalog)).toEqual([
      { id: "unsloth/gemma-3-27b-it-GGUF", quantization: "Q4_K_M", loaded: true },
      { id: "unsloth/Qwen3-8B-GGUF", loaded: false },
    ]);
    expect(parseStudioModels("{}")).toBeUndefined();
  });

  it("refuses model names that a CLI would read as an option, and remote binds", () => {
    const decode = Schema.decodeUnknownOption(LocalEngineModelInput);
    const model = (name: string) => decode({ kind: "ollama", action: "pull", model: name });
    expect(model("qwen3:32b")._tag).toBe("Some");
    expect(model("qwen/qwen3.5-9b@q8_0")._tag).toBe("Some");
    expect(model("--insecure")._tag).toBe("None");
    expect(model(" qwen3")._tag).toBe("None");
    expect(model("qwen3\nrm")._tag).toBe("None");
    expect(model("")._tag).toBe("None");
    const config = Schema.decodeUnknownOption(LocalEngineLaunchConfig);
    expect(config({ host: "10.0.0.5" })._tag).toBe("None");
    expect(config({ port: 70000 })._tag).toBe("None");
  });
});
