import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { blocksLocalSend, isLocalModelsOff, localModelsSendBlockReason } from "./localModels.logic";

const local = ProviderInstanceId.make("ollama");
const cloud = ProviderInstanceId.make("codex");
const providers = [
  { instanceId: local, inference: "local" as const },
  { instanceId: cloud, inference: "cloud" as const },
];
const REASON = "Local models are off. Turn them on to send.";

describe("blocksLocalSend", () => {
  it("blocks only a local chat model, and only while local models are off", () => {
    expect(blocksLocalSend(true, { inference: "local" })).toBe(true);
    expect(blocksLocalSend(true, { inference: "cloud" })).toBe(false);
    expect(blocksLocalSend(true, {})).toBe(false);
    expect(blocksLocalSend(true, null)).toBe(false);
    expect(blocksLocalSend(false, { inference: "local" })).toBe(false);
  });

  it("reads settings without a cmdeck block as on", () => {
    expect(isLocalModelsOff({})).toBe(false);
    expect(isLocalModelsOff({ cmdeck: {} })).toBe(false);
    expect(localModelsSendBlockReason({}, { inference: "local" }, null, [])).toBeNull();
  });

  it("gives the composer a reason to show instead of a failed send", () => {
    const off = { cmdeck: { localModelsOff: true } };
    expect(localModelsSendBlockReason(off, { inference: "local" }, null, [])).toBe(REASON);
    expect(localModelsSendBlockReason(off, { inference: "cloud" }, null, [])).toBeNull();
  });

  it("blocks a multi-model send when any selected model is local", () => {
    const off = { cmdeck: { localModelsOff: true } };
    const both = [{ instanceId: cloud }, { instanceId: local }];
    expect(localModelsSendBlockReason(off, undefined, both, providers)).toBe(REASON);
    expect(localModelsSendBlockReason(off, undefined, [{ instanceId: cloud }], providers)).toBe(
      null,
    );
    expect(
      localModelsSendBlockReason({ cmdeck: { localModelsOff: false } }, undefined, both, providers),
    ).toBeNull();
  });
});
