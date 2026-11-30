import { describe, expect, it } from "vite-plus/test";

import { blocksLocalSend, localModelsSendBlockReason } from "./localModels.logic";

describe("blocksLocalSend", () => {
  it("blocks only a local chat model, and only while local models are off", () => {
    expect(blocksLocalSend(true, { inference: "local" })).toBe(true);
    expect(blocksLocalSend(true, { inference: "cloud" })).toBe(false);
    expect(blocksLocalSend(true, {})).toBe(false);
    expect(blocksLocalSend(true, null)).toBe(false);
    expect(blocksLocalSend(false, { inference: "local" })).toBe(false);
  });

  it("gives the composer a reason to show instead of a failed send", () => {
    const off = { cmdeck: { localModelsOff: true } };
    expect(localModelsSendBlockReason(off, { inference: "local" })).toBe(
      "Local models are off. Turn them on to send.",
    );
    expect(localModelsSendBlockReason(off, { inference: "cloud" })).toBeNull();
  });
});
