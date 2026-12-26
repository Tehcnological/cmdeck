import { ClaudeProjectTrustError } from "@t3tools/contracts/workspaceFolders";
import { expect, it } from "vite-plus/test";

import { trustFailureMessage } from "./claudeProjectTrust.logic";

it("shows the server's reason a trust was refused, and nothing for an empty one", () => {
  const refused = new ClaudeProjectTrustError({
    detail: "The settings changed since you reviewed them. Review them again to trust them.",
  });
  expect(trustFailureMessage(refused)).toBe(
    "The settings changed since you reviewed them. Review them again to trust them.",
  );
  expect(trustFailureMessage(new Error(" "))).toBeNull();
  expect(trustFailureMessage({ detail: "not an error" })).toBeNull();
});
