import { describe, expect, it } from "vite-plus/test";

import { resolveDecisionConsent } from "./decisions.ts";

describe("resolveDecisionConsent", () => {
  it.each(["lessons", "skillProposals"] as const)(
    "%s: no project choice is Local model only with a local model, off with a remote one",
    (point) => {
      expect(resolveDecisionConsent(point, undefined, true)).toBe("local");
      expect(resolveDecisionConsent(point, undefined, false)).toBeUndefined();
    },
  );

  it.each([true, false])("an explicit choice wins (model local: %s)", (modelLocal) => {
    expect(resolveDecisionConsent("lessons", "off", modelLocal)).toBeUndefined();
    expect(resolveDecisionConsent("lessons", "local", modelLocal)).toBe("local");
    expect(resolveDecisionConsent("skillProposals", "remote", modelLocal)).toBe("remote");
  });

  it("keeps every other point off until it is consented", () => {
    expect(resolveDecisionConsent("modelRouting", undefined, true)).toBeUndefined();
    expect(resolveDecisionConsent("memoryNarrowing", undefined, true)).toBeUndefined();
    expect(resolveDecisionConsent("modelRouting", "local", true)).toBe("local");
  });
});
