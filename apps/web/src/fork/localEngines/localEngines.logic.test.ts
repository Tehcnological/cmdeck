import type { LocalEngineStatus } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  configFromForm,
  engineState,
  formatBytes,
  formFromConfig,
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
