import { WORKFLOW_NEEDS_APPROVAL } from "@t3tools/contracts/fork";
import { describe, expect, it } from "vite-plus/test";

import { awaitingApproval } from "./WorkflowApprovals.logic";

const held = { problems: [{ message: WORKFLOW_NEEDS_APPROVAL }] };
const fine = { problems: [] };

describe("awaitingApproval", () => {
  it("counts a refused draft's helper when no workflow file on disk is held", () => {
    expect(awaitingApproval([fine], ["lib/x.ts"])).toBe(1);
  });

  it("counts what Review lists, helpers included", () => {
    expect(awaitingApproval([held], ["lib/x.ts", "ct-helper.ts"])).toBe(2);
  });

  it("falls back to the held workflow files when the list cannot be read", () => {
    expect(awaitingApproval([held, fine], null)).toBe(1);
  });
});
