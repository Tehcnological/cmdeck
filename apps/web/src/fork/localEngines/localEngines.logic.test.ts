import type { LocalEngineStatus } from "@t3tools/contracts/fork";
import { describe, expect, it } from "vite-plus/test";

import {
  configFromForm,
  engineState,
  formatBytes,
  formFromConfig,
  offerAddWithKey,
  offerLmStudioStart,
  offerRegister,
  refreshIntervalMs,
} from "./localEngines.logic";

const engine: LocalEngineStatus = {
  kind: "ollama",
  supported: true,
  installed: true,
  running: false,
  managed: false,
  baseUrl: "http://127.0.0.1:11434/v1",
  launchConfig: {},
  capabilities: { pull: true, remove: true, loadUnload: true },
  models: [],
  pulling: [],
  logs: [],
};

describe("local engine launch form", () => {
  it("round-trips a saved config and drops empty fields", () => {
    const config = {
      port: 1235,
      host: "0.0.0.0" as const,
      model: "qwen/qwen3-8b",
      contextLength: 8192,
      kvCacheQuant: "q8_0" as const,
      flashAttention: true,
      extraArgs: "--jinja",
      autoRegister: false,
    };
    expect(configFromForm(formFromConfig(config))).toEqual({ config });
    expect(configFromForm(formFromConfig({}))).toEqual({ config: { host: "127.0.0.1" } });
  });

  it("names the first number that is not whole or in range", () => {
    const form = formFromConfig({});
    expect(configFromForm({ ...form, port: "70000" })).toEqual({ invalid: "port" });
    expect(configFromForm({ ...form, contextLength: "8k" })).toEqual({ invalid: "contextLength" });
    expect(configFromForm({ ...form, gpuLayers: "0" })).toEqual({
      config: { host: "127.0.0.1", gpuLayers: 0 },
    });
    expect(configFromForm({ ...form, parallelSlots: "0" })).toEqual({ invalid: "parallelSlots" });
  });
});

describe("local engine state", () => {
  it("prefers unavailable, then running, then installed", () => {
    expect(engineState({ ...engine, supported: false, running: true })).toBe("unavailable");
    expect(engineState({ ...engine, running: true, installed: false })).toBe("running");
    expect(engineState({ ...engine, managed: true, running: true })).toBe("running");
    // A held process whose API does not answer yet is still starting, not running.
    expect(engineState({ ...engine, managed: true })).toBe("starting");
    expect(engineState(engine)).toBe("stopped");
    expect(engineState({ ...engine, installed: false })).toBe("notInstalled");
  });

  it("refreshes while an engine starts or downloads, and watches held processes", () => {
    expect(refreshIntervalMs([engine])).toBeNull();
    expect(refreshIntervalMs([engine, { ...engine, pulling: ["qwen3:8b"] }])).toBe(3000);
    expect(refreshIntervalMs([{ ...engine, managed: true }])).toBe(3000);
    expect(refreshIntervalMs([{ ...engine, managed: true, running: true }])).toBe(15_000);
  });

  it("formats model sizes in decimal units", () => {
    expect(formatBytes(undefined)).toBeNull();
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(4_700_000_000)).toBe("4.7 GB");
    expect(formatBytes(19_800_000_000)).toBe("20 GB");
  });
});

// cmdeck#242: an installed LM Studio whose server is off gets a start button in local model setup.
describe("offerLmStudioStart", () => {
  const lmStudio = { ...engine, kind: "lm-studio" as const, baseUrl: "http://127.0.0.1:1234/v1" };

  it("offers a start only for an installed LM Studio whose port does not answer", () => {
    expect(offerLmStudioStart([engine, lmStudio])).toBe(true);
    expect(offerLmStudioStart([{ ...lmStudio, running: true }])).toBe(false);
    expect(offerLmStudioStart([{ ...lmStudio, installed: false }])).toBe(false);
    expect(offerLmStudioStart([{ ...lmStudio, supported: false }])).toBe(false);
    // Another service holds the port, so starting would fail.
    expect(offerLmStudioStart([{ ...lmStudio, portIssue: "otherService" }])).toBe(false);
    // An installed Ollama that is off is not offered.
    expect(offerLmStudioStart([engine])).toBe(false);
    expect(offerLmStudioStart(undefined)).toBe(false);
  });
});

// cmdeck#269: an Ollama started outside CMDeck runs but was never added to Inference servers.
describe("offerRegister", () => {
  const running = { ...engine, running: true };

  it("offers to add a running engine that has no inference server", () => {
    expect(offerRegister(running)).toBe(true);
    expect(offerRegister({ ...running, registeredServerId: "local-ollama" })).toBe(false);
    expect(offerRegister(engine)).toBe(false);
    // Control needs the binary, and a rejected key or another service would fail the add.
    expect(offerRegister({ ...running, installed: false })).toBe(false);
    expect(offerRegister({ ...running, portIssue: "unauthorized" })).toBe(false);
    // The user turned auto-register off, so start would not add it.
    expect(offerRegister({ ...running, launchConfig: { autoRegister: false } })).toBe(false);
  });
});

describe("Unsloth Studio card", () => {
  const studio: LocalEngineStatus = {
    ...engine,
    kind: "unsloth-studio",
    installed: false,
    baseUrl: "http://127.0.0.1:8888/v1",
    capabilities: { pull: false, remove: false, loadUnload: true },
  };

  it("is Not installed, Stopped, Running without a key, then Ready once added with its key", () => {
    expect(engineState(studio)).toBe("notInstalled");
    expect(engineState({ ...studio, installed: true })).toBe("stopped");

    // Started from Studio's own app: its model list answers 401 until the key is set.
    const waiting = {
      ...studio,
      installed: true,
      running: true,
      portIssue: "unauthorized" as const,
    };
    expect(engineState(waiting)).toBe("running");
    expect(offerAddWithKey(waiting)).toBe(true);
    expect(offerRegister(waiting)).toBe(false);
    expect(offerRegister({ ...waiting, portIssue: undefined })).toBe(false);

    const ready = {
      ...waiting,
      portIssue: undefined,
      registeredServerId: "unsloth-studio",
      models: [{ id: "unsloth/Qwen3-8B-GGUF", loaded: true }],
    };
    expect(engineState(ready)).toBe("running");
    expect(offerAddWithKey(ready)).toBe(false);
  });

  it("offers the key only for Studio", () => {
    expect(offerAddWithKey({ ...engine, running: true })).toBe(false);
  });
});
