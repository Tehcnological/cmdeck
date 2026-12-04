import { describe, expect, it } from "vite-plus/test";

import {
  invalidCommandPatterns,
  parseRuleLines,
  sameRuleLines,
  withRuleList,
} from "./approvalPolicy.logic";

describe("approval policy rule editing", () => {
  it("reads one trimmed rule per line, without blanks or repeats", () => {
    expect(parseRuleLines("  ~/.ssh \r\n\n.env\n~/.ssh\n")).toEqual(["~/.ssh", ".env"]);
    expect(parseRuleLines("   \n")).toEqual([]);
  });

  it("names the command patterns the server could not compile", () => {
    expect(invalidCommandPatterns(["\\bcurl\\b.*\\|\\s*(ba)?sh\\b", "rm -rf (", "[a-"])).toEqual([
      "rm -rf (",
      "[a-",
    ]);
    // The `u` flag the server uses refuses escapes a plain RegExp allows.
    expect(invalidCommandPatterns(["\\p{Nope}"])).toEqual(["\\p{Nope}"]);
    expect(invalidCommandPatterns(["\\p{L}+"])).toEqual([]);
  });

  it("keeps the other lists when one list changes", () => {
    const rules = {
      protectedPaths: ["~/.aws"],
      denyCommands: ["sudo"],
      denyTools: ["WebFetch"],
      denyWritesOutsideWorkspace: true,
    };
    expect(withRuleList(rules, "denyTools", [])).toEqual({ ...rules, denyTools: [] });
    expect(sameRuleLines(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameRuleLines(["a", "b"], ["b", "a"])).toBe(false);
  });
});
