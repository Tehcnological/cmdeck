import { describe, expect, it } from "@effect/vitest";
import { APP_CLI_NAME } from "@t3tools/shared/appIdentity";
import * as Effect from "effect/Effect";
import type * as Command from "effect/cli/Command";

import { makeCli } from "../binCli.ts";
import { resolveFeedbackSubject } from "./FeedbackReport.ts";

const listedPaths = (command: Command.Command.Any, prefix: string): ReadonlyArray<string> => {
  const path = prefix === "" ? command.name : `${prefix} ${command.name}`;
  return [
    path,
    ...command.subcommands.flatMap((group) =>
      group.commands
        .filter((child) => !child.unlisted)
        .flatMap((child) => listedPaths(child, path)),
    ),
  ];
};

describe("resolveFeedbackSubject", () => {
  it.effect("keeps every listed t3 command as the subject", () =>
    Effect.gen(function* () {
      const paths = listedPaths(yield* makeCli({ cloudEnabled: true }), "");
      expect(paths).toContain(`${APP_CLI_NAME} thread send`);
      expect(resolveFeedbackSubject("t3 thread send", [])).toBe("t3 thread send");
      // Stored subjects keep upstream's `t3` form whichever CLI name the agent used.
      const t3Path = (path: string) => path.replace(APP_CLI_NAME, "t3");
      expect(paths.filter((path) => resolveFeedbackSubject(path, []) !== t3Path(path))).toEqual([]);
    }),
  );

  it("resolves an unlisted T3 tool under single- or double-underscore prefixes", () => {
    const tools = ["t3_feedback", "tool_search", "tool_call"];
    for (const [name, subject] of [
      ["mcp_t3-code_tool_search", "tool_search"],
      ["t3-code_t3_feedback", "t3_feedback"],
      ["t3-code-direct.tool_call", "tool_call"],
      ["mcp_t3-code_not_a_tool", "general"],
      ["t3-code-thread_1_not_a_tool", "general"],
    ] as const) {
      expect(resolveFeedbackSubject(name, tools), name).toBe(subject);
    }
  });
});
